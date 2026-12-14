'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');

/**
 * Lightweight zero-dependency .env loader.
 * Existing process.env values take precedence over .env file entries.
 */
function loadDotEnv(envPath = path.join(PROJECT_ROOT, '.env')) {
  if (!fs.existsSync(envPath)) {
    return;
  }
  const content = fs.readFileSync(envPath, 'utf8');
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function isPlaceholderKey(key) {
  if (!key) return true;
  const normalized = key.trim().toLowerCase();
  return (
    normalized.length === 0 ||
    normalized === 'your_dashscope_api_key_here' ||
    normalized === 'sk-xxx' ||
    normalized === 'changeme'
  );
}

function loadConfig(overrides = {}) {
  loadDotEnv(overrides.envPath);

  const cliForceMock = process.argv.includes('--mock');
  const dashscopeApiKey =
    overrides.dashscopeApiKey !== undefined
      ? String(overrides.dashscopeApiKey)
      : String(process.env.DASHSCOPE_API_KEY || '');

  const requestedMode = (
    overrides.appMode ||
    (cliForceMock ? 'mock' : process.env.APP_MODE || '')
  )
    .trim()
    .toLowerCase();

  const hasUsableKey = !isPlaceholderKey(dashscopeApiKey);
  const appMode =
    requestedMode === 'mock' || !hasUsableKey
      ? 'mock'
      : requestedMode === 'live' || hasUsableKey
        ? 'live'
        : 'mock';

  const port =
    overrides.port !== undefined
      ? Number(overrides.port)
      : Number(process.env.PORT || 3000);

  return {
    projectRoot: PROJECT_ROOT,
    publicDir: path.join(PROJECT_ROOT, 'public'),
    logsDir: overrides.logsDir || path.join(PROJECT_ROOT, 'logs'),
    host: overrides.host || process.env.HOST || '127.0.0.1',
    port: Number.isFinite(port) ? port : 3000,
    appMode,
    hasUsableKey,
    dashscopeApiKey,
    dashscopeBaseUrl: (
      overrides.dashscopeBaseUrl ||
      process.env.DASHSCOPE_BASE_URL ||
      'https://dashscope.aliyuncs.com/compatible-mode/v1'
    ).replace(/\/+$/, ''),
    dashscopeModel:
      overrides.dashscopeModel || process.env.DASHSCOPE_MODEL || 'qwen-plus',
    baseDelayMs:
      overrides.baseDelayMs !== undefined
        ? Number(overrides.baseDelayMs)
        : Number(process.env.GAME_STEP_DELAY_MS || 1100),
    aiTimeoutMs:
      overrides.aiTimeoutMs !== undefined
        ? Number(overrides.aiTimeoutMs)
        : Number(process.env.AI_TIMEOUT_MS || 25000),
    aiMaxRetries:
      overrides.aiMaxRetries !== undefined
        ? Number(overrides.aiMaxRetries)
        : Number(process.env.AI_MAX_RETRIES || 2),
    maxRounds:
      overrides.maxRounds !== undefined
        ? Number(overrides.maxRounds)
        : Number(process.env.MAX_ROUNDS || 10),
  };
}

module.exports = {
  loadConfig,
  loadDotEnv,
  isPlaceholderKey,
};
