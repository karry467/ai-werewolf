'use strict';

const { buildPromptMessages } = require('./prompts');
const { MockBrain } = require('./mockBrain');

/**
 * Extracts a JSON object from raw LLM text (supports plain JSON, ```json fences, or embedded JSON).
 */
function extractJsonObject(rawText) {
  if (typeof rawText !== 'string') {
    return null;
  }
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Direct parse
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // continue
  }

  // 2. Markdown fenced block
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // continue
    }
  }

  // 3. Outermost { ... } slice
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // continue
    }
  }

  return null;
}

class BailianClient {
  constructor(config, options = {}) {
    this.config = config;
    this.mockBrain = options.mockBrain || new MockBrain(options.rng);
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
  }

  get isLiveMode() {
    return (
      this.config.appMode === 'live' &&
      Boolean(this.config.dashscopeApiKey) &&
      typeof this.fetchImpl === 'function'
    );
  }

  get activeModelLabel() {
    return this.isLiveMode ? this.config.dashscopeModel : 'mock-brain-v1';
  }

  async decide(view, actionType, options = {}) {
    const { systemPrompt, userPrompt } = buildPromptMessages(view, actionType, options);

    if (typeof options.onPromptBuilt === 'function') {
      options.onPromptBuilt({ view, actionType, systemPrompt, userPrompt });
    }

    if (!this.isLiveMode) {
      const mockResult = this.mockBrain.decide(view, actionType, options);
      return this._normalizeResult(mockResult, view, actionType, options, 'mock', 'mock-brain-v1');
    }

    const maxRetries = Math.max(0, Number(this.config.aiMaxRetries ?? 2));
    let lastError = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const raw = await this._callDashScope(systemPrompt, userPrompt);
        const parsed = extractJsonObject(raw);
        if (!parsed) {
          throw new Error(`Unable to parse structured JSON from model output: ${String(raw).slice(0, 120)}`);
        }
        return this._normalizeResult(
          parsed,
          view,
          actionType,
          options,
          'dashscope',
          this.config.dashscopeModel
        );
      } catch (err) {
        lastError = err;
        if (attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
        }
      }
    }

    // Graceful automatic fallback to MockBrain so a live match never stalls mid-game
    const fallbackResult = this.mockBrain.decide(view, actionType, options);
    return {
      ...this._normalizeResult(
        fallbackResult,
        view,
        actionType,
        options,
        'fallback',
        `${this.config.dashscopeModel} (fallback)`
      ),
      fallbackError: lastError ? lastError.message : 'Unknown API error',
    };
  }

  async _callDashScope(systemPrompt, userPrompt) {
    const endpoint = `${this.config.dashscopeBaseUrl}/chat/completions`;
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(new Error(`DashScope request timeout after ${this.config.aiTimeoutMs}ms`)),
      this.config.aiTimeoutMs || 25000
    );

    try {
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.dashscopeApiKey}`,
        },
        body: JSON.stringify({
          model: this.config.dashscopeModel,
          temperature: 0.75,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        throw new Error(`DashScope HTTP ${response.status}: ${errBody.slice(0, 200)}`);
      }

      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error('DashScope returned empty message content');
      }
      return content;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  _normalizeResult(raw, view, actionType, options, source, model) {
    const fallback = this.mockBrain.decide(view, actionType, options);
    const validTargetIds = Array.isArray(options.validTargetIds) ? options.validTargetIds : [];
    const validDecisions = Array.isArray(options.validDecisions) ? options.validDecisions : null;

    const innerThought =
      typeof raw.innerThought === 'string' && raw.innerThought.trim().length > 0
        ? raw.innerThought.trim()
        : fallback.innerThought;

    const publicSpeech =
      typeof raw.publicSpeech === 'string'
        ? raw.publicSpeech.trim()
        : fallback.publicSpeech;

    let decision =
      typeof raw.decision === 'string' && raw.decision.trim().length > 0
        ? raw.decision.trim().toUpperCase()
        : fallback.decision;

    if (validDecisions && !validDecisions.includes(decision)) {
      decision = validDecisions.includes(fallback.decision)
        ? fallback.decision
        : validDecisions[0];
    }

    let targetId = raw.targetId !== undefined && raw.targetId !== null ? Number(raw.targetId) : null;
    if (Number.isNaN(targetId)) {
      targetId = null;
    }

    const requiresValidTarget =
      actionType === 'WOLF_CHAT' ||
      actionType === 'WOLF_KILL' ||
      actionType === 'SEER_CHECK' ||
      actionType === 'DAY_VOTE' ||
      (actionType === 'WITCH_ACTION' && decision === 'POISON') ||
      (actionType === 'HUNTER_SHOOT' && decision === 'SHOOT');

    if (requiresValidTarget) {
      if (validTargetIds.length > 0 && !validTargetIds.includes(targetId)) {
        targetId = validTargetIds.includes(fallback.targetId)
          ? fallback.targetId
          : validTargetIds[0];
      }
    } else if (actionType === 'WITCH_ACTION' && decision === 'SAVE') {
      targetId = options.tonightAttackedId ?? null;
    } else if (targetId !== null && validTargetIds.length > 0 && !validTargetIds.includes(targetId)) {
      targetId = null;
    }

    return {
      innerThought,
      publicSpeech:
        actionType === 'SEER_CHECK' || actionType === 'WITCH_ACTION'
          ? ''
          : publicSpeech || fallback.publicSpeech,
      targetId,
      decision,
      source,
      model,
    };
  }
}

module.exports = {
  BailianClient,
  extractJsonObject,
};
