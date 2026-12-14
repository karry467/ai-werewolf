'use strict';

const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const {
  CAMPS,
  ROLES,
  PHASES,
  PHASE_META,
  DEATH_CAUSES,
  DEATH_CAUSE_LABELS,
  createPlayers,
  checkVictory,
} = require('./roles');
const { GameLogger } = require('./logger');
const { buildPlayerView } = require('../ai/prompts');

function generateGameId() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${stamp}-${suffix}`;
}

class GameStoppedError extends Error {
  constructor() {
    super('Game stopped');
    this.name = 'GameStoppedError';
  }
}

class GameEngine extends EventEmitter {
  constructor({ config, aiClient, rng = Math.random, roleDeck = null, onPromptBuilt = null }) {
    super();
    this.config = config;
    this.aiClient = aiClient;
    this.rng = rng;
    this.roleDeck = roleDeck;
    this.onPromptBuilt = onPromptBuilt;

    this.gameId = null;
    this.status = 'IDLE'; // IDLE | RUNNING | PAUSED | FINISHED | STOPPED
    this.phase = PHASES.IDLE;
    this.round = 0;
    this.speed = 1;
    this.players = [];
    this.activeSpeakerId = null;
    this.publicTranscript = [];
    this.wolfTranscript = [];
    this.voteTally = {};
    this.victory = null;
    this.summary = null;
    this.logger = null;
    this.lastSavedPath = null;

    this._stopRequested = false;
    this._paused = false;
    this._pauseResolvers = [];
    this._sleepTimers = new Set();
    this._runningPromise = null;
  }

  get isRunning() {
    return this.status === 'RUNNING' || this.status === 'PAUSED';
  }

  setSpeed(multiplier) {
    const val = Number(multiplier);
    if (!Number.isFinite(val) || val <= 0) return;
    this.speed = Math.min(8, Math.max(0.25, val));
    this._broadcastState();
  }

  pause() {
    if (this.status !== 'RUNNING') return;
    this._paused = true;
    this.status = 'PAUSED';
    this._broadcastState();
  }

  resume() {
    if (this.status !== 'PAUSED') return;
    this._paused = false;
    this.status = 'RUNNING';
    const resolvers = this._pauseResolvers.splice(0);
    for (const resolve of resolvers) {
      resolve();
    }
    this._broadcastState();
  }

  stop() {
    this._stopRequested = true;
    this._paused = false;
    for (const resolve of this._pauseResolvers.splice(0)) {
      resolve();
    }
    for (const timer of this._sleepTimers) {
      clearTimeout(timer.id);
      timer.resolve();
    }
    this._sleepTimers.clear();
    if (this.status === 'RUNNING' || this.status === 'PAUSED') {
      this.status = 'STOPPED';
      this._broadcastState();
    }
  }

  async _waitIfPaused() {
    if (this._stopRequested) {
      throw new GameStoppedError();
    }
    if (!this._paused) return;
    await new Promise((resolve) => {
      this._pauseResolvers.push(resolve);
    });
    if (this._stopRequested) {
      throw new GameStoppedError();
    }
  }

  async _delay(weight = 1) {
    await this._waitIfPaused();
    const baseMs = Number(this.config.baseDelayMs || 0);
    if (baseMs <= 0) return;
    const ms = Math.max(15, Math.round((baseMs * weight) / this.speed));
    await new Promise((resolve) => {
      const token = { id: null, resolve };
      token.id = setTimeout(() => {
        this._sleepTimers.delete(token);
        resolve();
      }, ms);
      this._sleepTimers.add(token);
    });
    await this._waitIfPaused();
  }

  getSnapshot() {
    const witch = this.players.find((p) => p.role === ROLES.WITCH);
    return {
      gameId: this.gameId,
      status: this.status,
      round: this.round,
      phase: this.phase,
      phaseLabel: PHASE_META[this.phase]?.label || this.phase,
      phaseIcon: PHASE_META[this.phase]?.icon || '🎲',
      isNight: Boolean(PHASE_META[this.phase]?.isNight),
      speed: this.speed,
      paused: this._paused,
      mode: this.aiClient.isLiveMode ? 'live' : 'mock',
      model: this.aiClient.activeModelLabel,
      activeSpeakerId: this.activeSpeakerId,
      voteTally: { ...this.voteTally },
      victory: this.victory,
      witchPotions: witch
        ? {
            antidoteAvailable: !witch.privateMemory.witchAntidoteUsed,
            poisonAvailable: !witch.privateMemory.witchPoisonUsed,
          }
        : null,
      players: this.players.map((p) => ({
        id: p.id,
        seat: p.seat,
        name: p.name,
        displayName: p.displayName,
        persona: p.persona,
        personaDesc: p.personaDesc,
        avatarColor: p.avatarColor,
        role: p.role,
        roleName: p.roleName,
        roleBadge: p.roleBadge,
        camp: p.camp,
        alive: p.alive,
        deathRound: p.deathRound,
        deathCause: p.deathCause,
        deathCauseLabel: p.deathCause ? DEATH_CAUSE_LABELS[p.deathCause] || p.deathCause : null,
      })),
    };
  }

  _emitEvent(type, payload, { record = true } = {}) {
    const envelope = {
      type,
      round: this.round,
      phase: this.phase,
      timestamp: new Date().toISOString(),
      payload,
    };
    if (record && this.logger) {
      this.logger.record(type, payload, { round: this.round, phase: this.phase });
    }
    this.emit(type, envelope);
    this.emit('event', envelope);
    return envelope;
  }

  _broadcastState() {
    this._emitEvent('GAME_STATE', this.getSnapshot(), { record: false });
  }

  _setPhase(phase, note = '') {
    this.phase = phase;
    const meta = PHASE_META[phase] || { label: phase, icon: '🎲', isNight: false };
    this._emitEvent('PHASE_CHANGE', {
      round: this.round,
      phase,
      phaseLabel: meta.label,
      phaseIcon: meta.icon,
      isNight: meta.isNight,
      note,
    });
    this._broadcastState();
  }

  _getPlayer(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  _getAlivePlayers() {
    return this.players.filter((p) => p.alive);
  }

  _getAliveWolves() {
    return this.players.filter((p) => p.alive && p.role === ROLES.WEREWOLF);
  }

  async _askPlayer(player, actionType, options = {}) {
    await this._waitIfPaused();
    const view = buildPlayerView(
      {
        gameId: this.gameId,
        round: this.round,
        phase: this.phase,
        players: this.players,
        publicTranscript: this.publicTranscript,
        wolfTranscript: this.wolfTranscript,
      },
      player,
      {
        actionType,
        tonightAttackedId: options.tonightAttackedId ?? null,
      }
    );

    const decision = await this.aiClient.decide(view, actionType, {
      ...options,
      onPromptBuilt: this.onPromptBuilt || options.onPromptBuilt,
    });

    await this._waitIfPaused();
    return { view, decision };
  }

  _emitInnerThought(player, actionType, result) {
    this._emitEvent('INNER_THOUGHT', {
      round: this.round,
      phase: this.phase,
      actionType,
      playerId: player.id,
      displayName: player.displayName,
      persona: player.persona,
      role: player.role,
      roleName: player.roleName,
      roleBadge: player.roleBadge,
      camp: player.camp,
      thought: result.innerThought,
      targetId: result.targetId,
      decision: result.decision,
      source: result.source,
      model: result.model,
    });
  }

  _appendPublicMessage({ type = 'PUBLIC_SPEECH', player = null, text, tag = 'SPEECH', meta = null, source = null, model = null }) {
    const record = {
      round: this.round,
      phase: this.phase,
      type,
      playerId: player ? player.id : null,
      displayName: player ? player.displayName : null,
      text,
      meta,
    };
    this.publicTranscript.push(record);

    if (type === 'PUBLIC_SPEECH') {
      this._emitEvent('PUBLIC_SPEECH', {
        round: this.round,
        phase: this.phase,
        tag,
        isSystem: !player,
        playerId: player ? player.id : null,
        displayName: player ? player.displayName : '法官系统',
        persona: player ? player.persona : '主持人',
        role: player ? player.role : null,
        roleName: player ? player.roleName : null,
        roleBadge: player ? player.roleBadge : null,
        message: text,
        source,
        model,
      });
    }
  }

  _eliminatePlayer(player, cause, { actorId = null, publicMessage = null } = {}) {
    if (!player || !player.alive) return;
    player.alive = false;
    player.deathCause = cause;
    player.deathRound = this.round;
    player.deathPhase = this.phase;

    this.logger.recordDeath({
      round: this.round,
      phase: this.phase,
      player,
      cause,
      actorId,
    });

    const msg =
      publicMessage ||
      (cause === DEATH_CAUSES.EXILED
        ? `${player.displayName} 被全员投票放逐出局。`
        : cause === DEATH_CAUSES.HUNTER_SHOT
          ? `${player.displayName} 中枪倒地出局！`
          : `昨夜 ${player.displayName} 出局。`);

    this.publicTranscript.push({
      round: this.round,
      phase: this.phase,
      type: 'DEATH_EVENT',
      playerId: player.id,
      displayName: player.displayName,
      text: msg,
      meta: { round: this.round },
    });

    this._emitEvent('DEATH_EVENT', {
      round: this.round,
      phase: this.phase,
      playerId: player.id,
      displayName: player.displayName,
      persona: player.persona,
      role: player.role,
      roleName: player.roleName,
      roleBadge: player.roleBadge,
      camp: player.camp,
      publicMessage: msg,
      secretCause: cause,
      secretCauseLabel: DEATH_CAUSE_LABELS[cause] || cause,
      actorId,
    });
    this._broadcastState();
  }

  async _runLastWords(player) {
    const aliveIds = this._getAlivePlayers().map((p) => p.id);
    this.activeSpeakerId = player.id;
    this._broadcastState();

    const { decision } = await this._askPlayer(player, 'LAST_WORDS', {
      validTargetIds: aliveIds,
    });
    this._emitInnerThought(player, 'LAST_WORDS', decision);
    this._appendPublicMessage({
      player,
      text: decision.publicSpeech,
      tag: 'LAST_WORDS',
      source: decision.source,
      model: decision.model,
    });
    this.activeSpeakerId = null;
    this._broadcastState();
    await this._delay(0.85);
  }

  async _triggerHunterShoot(hunter, triggerCause) {
    if (!hunter || hunter.role !== ROLES.HUNTER || hunter.privateMemory.hunterShotUsed) {
      return;
    }
    const aliveTargets = this._getAlivePlayers().filter((p) => p.id !== hunter.id);
    if (aliveTargets.length === 0) return;

    this.activeSpeakerId = hunter.id;
    this._broadcastState();

    const { decision } = await this._askPlayer(hunter, 'HUNTER_SHOOT', {
      validTargetIds: aliveTargets.map((p) => p.id),
      validDecisions: ['SHOOT', 'SKIP'],
    });
    hunter.privateMemory.hunterShotUsed = true;

    this._emitInnerThought(hunter, 'HUNTER_SHOOT', decision);
    this._appendPublicMessage({
      player: hunter,
      text: decision.publicSpeech,
      tag: 'HUNTER_SHOT',
      source: decision.source,
      model: decision.model,
    });

    this.activeSpeakerId = null;
    this._broadcastState();
    await this._delay(0.9);

    if (decision.decision === 'SHOOT' && decision.targetId) {
      const target = this._getPlayer(decision.targetId);
      if (target && target.alive) {
        this._eliminatePlayer(target, DEATH_CAUSES.HUNTER_SHOT, {
          actorId: hunter.id,
          publicMessage: `🔫 猎人 ${hunter.displayName} 发动技能开枪带走了 ${target.displayName}！`,
        });
        this.logger.recordActionOutcome(
          hunter.id,
          target.camp === CAMPS.WOLF ? 'hunterShotWolf' : 'hunterShotGood'
        );
        this.logger.addKeyMoment({
          round: this.round,
          phase: this.phase,
          tag: 'HUNTER_SHOT',
          title: `猎人绝杀带走 ${target.displayName}`,
          detail: `${hunter.displayName}（${DEATH_CAUSE_LABELS[triggerCause]}）临终开枪带走 ${target.displayName}（${target.roleName}）。`,
        });
        await this._delay(0.8);
      }
    }
  }

  async _runNightWolfChat() {
    this._setPhase(PHASES.NIGHT_WOLF_CHAT, `第 ${this.round} 夜，狼人进入私密频道商议刀口与伪装战术`);
    const aliveWolves = this._getAliveWolves();
    const aliveNonWolves = this._getAlivePlayers().filter((p) => p.role !== ROLES.WEREWOLF);
    const validTargetIds = (aliveNonWolves.length > 0 ? aliveNonWolves : this._getAlivePlayers()).map(
      (p) => p.id
    );

    const suggestedTargets = [];

    for (const wolf of aliveWolves) {
      this.activeSpeakerId = wolf.id;
      this._broadcastState();

      const { decision } = await this._askPlayer(wolf, 'WOLF_CHAT', {
        validTargetIds,
      });

      this._emitInnerThought(wolf, 'WOLF_CHAT', decision);

      const chatRecord = {
        round: this.round,
        playerId: wolf.id,
        displayName: wolf.displayName,
        persona: wolf.persona,
        message: decision.publicSpeech,
        suggestedTargetId: decision.targetId,
        tactic: decision.decision,
        source: decision.source,
        model: decision.model,
      };
      this.wolfTranscript.push(chatRecord);
      if (decision.targetId) {
        suggestedTargets.push(decision.targetId);
      }

      this._emitEvent('WOLF_CHAT', chatRecord);
      await this._delay(0.85);
    }

    this.activeSpeakerId = null;
    this._broadcastState();
    return { validTargetIds, suggestedTargets };
  }

  async _runNightWolfKill(validTargetIds) {
    this._setPhase(PHASES.NIGHT_WOLF_KILL, `第 ${this.round} 夜，狼人阵营统一锁定今晚击杀目标`);
    const aliveWolves = this._getAliveWolves();
    if (aliveWolves.length === 0 || validTargetIds.length === 0) {
      return null;
    }

    const voteCounts = new Map();
    let leadPick = validTargetIds[0];

    for (let i = 0; i < aliveWolves.length; i += 1) {
      const wolf = aliveWolves[i];
      const { decision } = await this._askPlayer(wolf, 'WOLF_KILL', {
        validTargetIds,
      });
      this._emitInnerThought(wolf, 'WOLF_KILL', decision);
      const targetId = validTargetIds.includes(decision.targetId)
        ? decision.targetId
        : validTargetIds[0];
      if (i === 0) leadPick = targetId;
      voteCounts.set(targetId, (voteCounts.get(targetId) || 0) + 1);
    }

    let chosenId = leadPick;
    let maxVotes = -1;
    for (const [tid, count] of voteCounts.entries()) {
      if (count > maxVotes) {
        maxVotes = count;
        chosenId = tid;
      }
    }

    const target = this._getPlayer(chosenId);
    const lockMsg = `🗡️ 狼人阵营最终锁定第 ${this.round} 夜刀口：${target ? target.displayName : `${chosenId}号`}。`;
    this.wolfTranscript.push({
      round: this.round,
      playerId: null,
      displayName: '狼队频道',
      message: lockMsg,
      suggestedTargetId: chosenId,
    });
    this._emitEvent('WOLF_CHAT', {
      round: this.round,
      isSystem: true,
      playerId: null,
      displayName: '狼队指令',
      message: lockMsg,
      suggestedTargetId: chosenId,
    });
    await this._delay(0.6);
    return chosenId;
  }

  async _runNightSeer() {
    const seer = this.players.find((p) => p.role === ROLES.SEER);
    if (!seer || !seer.alive) return;

    this._setPhase(PHASES.NIGHT_SEER, `第 ${this.round} 夜，预言家睁眼选择查验目标`);

    const checkedIds = new Set(seer.privateMemory.seerChecks.map((c) => c.targetId));
    let candidates = this._getAlivePlayers()
      .filter((p) => p.id !== seer.id && !checkedIds.has(p.id))
      .map((p) => p.id);

    if (candidates.length === 0) {
      candidates = this._getAlivePlayers()
        .filter((p) => p.id !== seer.id)
        .map((p) => p.id);
    }
    if (candidates.length === 0) return;

    this.activeSpeakerId = seer.id;
    this._broadcastState();

    const { decision } = await this._askPlayer(seer, 'SEER_CHECK', {
      validTargetIds: candidates,
    });
    const target = this._getPlayer(decision.targetId) || this._getPlayer(candidates[0]);
    const isWolf = target.camp === CAMPS.WOLF;

    seer.privateMemory.seerChecks.push({
      round: this.round,
      targetId: target.id,
      targetName: target.name,
      isWolf,
    });

    if (isWolf) {
      this.logger.recordActionOutcome(seer.id, 'seerChecksWolf');
      this.logger.addKeyMoment({
        round: this.round,
        phase: PHASES.NIGHT_SEER,
        tag: 'SEER_CHECK',
        title: `预言家验出查杀 ${target.displayName}`,
        detail: `${seer.displayName} 第 ${this.round} 夜精准查验 ${target.displayName} 为狼人！`,
      });
    }

    const enrichedResult = {
      ...decision,
      targetId: target.id,
      innerThought: `${decision.innerThought}【查验结果：${target.displayName} 是${isWolf ? '狼人（查杀）' : '好人（金水）'}】`,
    };
    this._emitInnerThought(seer, 'SEER_CHECK', enrichedResult);

    this.activeSpeakerId = null;
    this._broadcastState();
    await this._delay(0.75);
  }

  async _runNightWitch(wolfTargetId) {
    const witch = this.players.find((p) => p.role === ROLES.WITCH);
    if (!witch || !witch.alive) {
      return { savedByWitch: false, poisonTargetId: null };
    }

    const antidoteAvailable = !witch.privateMemory.witchAntidoteUsed;
    const poisonAvailable = !witch.privateMemory.witchPoisonUsed;
    if (!antidoteAvailable && !poisonAvailable) {
      return { savedByWitch: false, poisonTargetId: null };
    }

    this._setPhase(PHASES.NIGHT_WITCH, `第 ${this.round} 夜，女巫睁眼决定是否使用解药或毒药`);

    const validDecisions = ['PASS'];
    const canSave =
      antidoteAvailable &&
      Boolean(wolfTargetId) &&
      (this.round === 1 || wolfTargetId !== witch.id);
    if (canSave) {
      validDecisions.push('SAVE');
    }

    const poisonCandidates = this._getAlivePlayers()
      .filter((p) => p.id !== witch.id)
      .map((p) => p.id);
    if (poisonAvailable && poisonCandidates.length > 0) {
      validDecisions.push('POISON');
    }

    this.activeSpeakerId = witch.id;
    this._broadcastState();

    const { decision } = await this._askPlayer(witch, 'WITCH_ACTION', {
      validTargetIds: poisonCandidates,
      validDecisions,
      tonightAttackedId: antidoteAvailable ? wolfTargetId : null,
    });

    let savedByWitch = false;
    let poisonTargetId = null;
    let actionNote = '选择按兵不动';

    if (decision.decision === 'SAVE' && canSave && wolfTargetId) {
      savedByWitch = true;
      witch.privateMemory.witchAntidoteUsed = true;
      witch.privateMemory.witchSavedTargets.push(wolfTargetId);
      const savedPlayer = this._getPlayer(wolfTargetId);
      actionNote = `使用解药救活 ${savedPlayer ? savedPlayer.displayName : `${wolfTargetId}号`}`;
      if (savedPlayer && savedPlayer.camp === CAMPS.GOOD) {
        this.logger.recordActionOutcome(witch.id, 'witchSavedGood');
      }
      this.logger.addKeyMoment({
        round: this.round,
        phase: PHASES.NIGHT_WITCH,
        tag: 'WITCH_SAVE',
        title: `女巫开解药救下 ${savedPlayer?.displayName || `${wolfTargetId}号`}`,
        detail: `${witch.displayName} 第 ${this.round} 夜用解药保住 ${savedPlayer?.displayName}（${savedPlayer?.roleName}）。`,
      });
    } else if (
      decision.decision === 'POISON' &&
      poisonAvailable &&
      decision.targetId &&
      poisonCandidates.includes(decision.targetId)
    ) {
      poisonTargetId = decision.targetId;
      witch.privateMemory.witchPoisonUsed = true;
      witch.privateMemory.witchPoisonedTargets.push(poisonTargetId);
      const poisonedPlayer = this._getPlayer(poisonTargetId);
      actionNote = `使用毒药毒杀 ${poisonedPlayer ? poisonedPlayer.displayName : `${poisonTargetId}号`}`;
      if (poisonedPlayer) {
        this.logger.recordActionOutcome(
          witch.id,
          poisonedPlayer.camp === CAMPS.WOLF ? 'witchPoisonedWolf' : 'witchPoisonedGood'
        );
      }
      this.logger.addKeyMoment({
        round: this.round,
        phase: PHASES.NIGHT_WITCH,
        tag: 'WITCH_POISON',
        title: `女巫洒毒带走 ${poisonedPlayer?.displayName || `${poisonTargetId}号`}`,
        detail: `${witch.displayName} 第 ${this.round} 夜毒杀 ${poisonedPlayer?.displayName}（${poisonedPlayer?.roleName}）。`,
      });
    }

    this._emitInnerThought(witch, 'WITCH_ACTION', {
      ...decision,
      innerThought: `${decision.innerThought}【执行结果：${actionNote}】`,
    });

    this.activeSpeakerId = null;
    this._broadcastState();
    await this._delay(0.75);

    return { savedByWitch, poisonTargetId };
  }

  async _runDayAnnounce({ wolfTargetId, savedByWitch, poisonTargetId }) {
    this._setPhase(PHASES.DAY_ANNOUNCE, `第 ${this.round} 天天亮，公布昨夜出局信息`);

    // Resolve casualties; if same target is both wolf-killed and poisoned, treat as WITCH_POISON (silences Hunter)
    const casualties = new Map();
    if (wolfTargetId && !savedByWitch) {
      casualties.set(wolfTargetId, DEATH_CAUSES.WOLF_KILL);
    }
    if (poisonTargetId) {
      casualties.set(poisonTargetId, DEATH_CAUSES.WITCH_POISON);
    }

    if (casualties.size === 0) {
      this._appendPublicMessage({
        text: `🌅 天亮了！第 ${this.round} 夜是个平安夜，无人出局。`,
        tag: 'DAWN',
      });
      this.logger.addKeyMoment({
        round: this.round,
        phase: PHASES.DAY_ANNOUNCE,
        tag: 'PEACEFUL_NIGHT',
        title: `第 ${this.round} 夜平安夜`,
        detail: '昨夜无人倒牌，天亮进入全员讨论。',
      });
      await this._delay(0.7);
      return;
    }

    const deadList = [];
    for (const [pid, cause] of casualties.entries()) {
      const player = this._getPlayer(pid);
      if (player && player.alive) {
        deadList.push({ player, cause });
      }
    }

    const names = deadList.map((d) => d.player.displayName).join('、');
    this._appendPublicMessage({
      text: `🌅 天亮了！昨夜 ${names} 不幸出局。`,
      tag: 'DAWN',
    });

    for (const { player, cause } of deadList) {
      this._eliminatePlayer(player, cause, {
        publicMessage: `昨夜 ${player.displayName} 出局。`,
      });
      await this._delay(0.5);
    }

    // Classic rule: Night 1 dead players have last words
    if (this.round === 1) {
      for (const { player } of deadList) {
        await this._runLastWords(player);
      }
    }

    // Check Hunter trigger (only if killed by WOLF_KILL; WITCH_POISON suppresses Hunter!)
    for (const { player, cause } of deadList) {
      if (player.role === ROLES.HUNTER) {
        if (cause === DEATH_CAUSES.WOLF_KILL) {
          await this._triggerHunterShoot(player, cause);
        } else if (cause === DEATH_CAUSES.WITCH_POISON) {
          this.logger.addKeyMoment({
            round: this.round,
            phase: PHASES.DAY_ANNOUNCE,
            tag: 'HUNTER_SILENCED',
            title: `猎人 ${player.displayName} 被毒无法开枪`,
            detail: `${player.displayName} 死于女巫毒药，猎枪技能被封印。`,
          });
        }
      }
    }
  }

  async _runDayDiscuss() {
    this._setPhase(PHASES.DAY_DISCUSS, `第 ${this.round} 天白天公开讨论，存活玩家依次发表观点`);
    const alive = this._getAlivePlayers();
    if (alive.length === 0) return;

    // Rotate starting speaker seat each round so discussion dynamics shift naturally
    const startIdx = (this.round - 1) % alive.length;
    const order = [...alive.slice(startIdx), ...alive.slice(0, startIdx)];

    for (const speaker of order) {
      const validTargetIds = alive.filter((p) => p.id !== speaker.id).map((p) => p.id);
      this.activeSpeakerId = speaker.id;
      this._broadcastState();

      const { decision } = await this._askPlayer(speaker, 'DAY_SPEECH', {
        validTargetIds,
      });

      this._emitInnerThought(speaker, 'DAY_SPEECH', decision);
      this._appendPublicMessage({
        player: speaker,
        text: decision.publicSpeech,
        tag: 'SPEECH',
        source: decision.source,
        model: decision.model,
      });
      await this._delay(1.0);
    }

    this.activeSpeakerId = null;
    this._broadcastState();
  }

  async _executeVotePass(candidateIds, isRevote = false) {
    const alive = this._getAlivePlayers();
    const playersById = new Map(this.players.map((p) => [p.id, p]));
    const votes = [];
    const tally = {};
    this.voteTally = {};

    for (const voter of alive) {
      const validTargets = candidateIds.filter((id) => id !== voter.id);
      if (validTargets.length === 0) continue;

      this.activeSpeakerId = voter.id;
      this._broadcastState();

      const { decision } = await this._askPlayer(voter, 'DAY_VOTE', {
        validTargetIds: validTargets,
      });
      const targetId = validTargets.includes(decision.targetId)
        ? decision.targetId
        : validTargets[0];
      const target = playersById.get(targetId);

      this._emitInnerThought(voter, 'DAY_VOTE', { ...decision, targetId });

      votes.push({
        voterId: voter.id,
        voterName: voter.displayName,
        targetId,
        targetName: target ? target.displayName : `${targetId}号`,
        reason: decision.publicSpeech,
      });
      tally[targetId] = (tally[targetId] || 0) + 1;
      this.voteTally = { ...tally };
      this._broadcastState();
      await this._delay(0.45);
    }

    this.activeSpeakerId = null;

    let maxVotes = 0;
    for (const count of Object.values(tally)) {
      if (count > maxVotes) maxVotes = count;
    }
    const topIds = Object.entries(tally)
      .filter(([, count]) => count === maxVotes && count > 0)
      .map(([id]) => Number(id));

    const isTie = topIds.length !== 1;
    const eliminatedId = isTie ? null : topIds[0];

    const summaryLines = Object.entries(tally)
      .sort((a, b) => b[1] - a[1])
      .map(([id, cnt]) => `${playersById.get(Number(id))?.displayName || `${id}号`}(${cnt}票)`)
      .join('、');

    const resultText = isTie
      ? `${isRevote ? '复投仍出现平票' : '本轮投票平票'}（${summaryLines}）！`
      : `投票结果：${summaryLines}。${playersById.get(eliminatedId)?.displayName} 票数最高被放逐！`;

    this.publicTranscript.push({
      round: this.round,
      phase: this.phase,
      type: 'VOTE_RESULT',
      playerId: null,
      displayName: '投票统计',
      text: resultText,
      meta: { tally, isRevote, eliminatedId, isTie },
    });

    this.logger.recordVoteRound({
      round: this.round,
      isRevote,
      votes,
      tally,
      eliminatedId,
      isTie,
      playersById,
    });

    this._emitEvent('VOTE_RESULT', {
      round: this.round,
      isRevote,
      votes,
      tally,
      topIds,
      eliminatedId,
      eliminatedName: eliminatedId ? playersById.get(eliminatedId)?.displayName : null,
      isTie,
      summaryText: resultText,
    });

    this._broadcastState();
    await this._delay(0.8);

    return { topIds, eliminatedId, isTie };
  }

  async _runDayVote() {
    this._setPhase(PHASES.DAY_VOTE, `第 ${this.round} 天放逐投票开始`);
    const aliveIds = this._getAlivePlayers().map((p) => p.id);
    if (aliveIds.length <= 1) return;

    let outcome = await this._executeVotePass(aliveIds, false);

    // Classic tie-breaker: 1 revote among tied candidates; if still tied, no exile today
    if (outcome.isTie && outcome.topIds.length >= 2) {
      this._appendPublicMessage({
        text: `⚖️ 出现平票（${outcome.topIds.map((id) => `${id}号`).join('、')}），进入平票复投环节！`,
        tag: 'VOTE_TIE',
      });
      outcome = await this._executeVotePass(outcome.topIds, true);
    }

    this.voteTally = {};
    this._broadcastState();

    if (!outcome.eliminatedId) {
      this._appendPublicMessage({
        text: `⚖️ 复投仍未决出胜负，第 ${this.round} 天无人被放逐，直接入夜。`,
        tag: 'VOTE_TIE',
      });
      this.logger.addKeyMoment({
        round: this.round,
        phase: PHASES.DAY_VOTE,
        tag: 'TIE_NO_EXILE',
        title: `第 ${this.round} 天平票无人出局`,
        detail: '双方票型僵持，跳过今日放逐直接进入黑夜。',
      });
      return;
    }

    const exiled = this._getPlayer(outcome.eliminatedId);
    if (!exiled || !exiled.alive) return;

    this._eliminatePlayer(exiled, DEATH_CAUSES.EXILED, {
      publicMessage: `⚖️ ${exiled.displayName} 被投票放逐出局！`,
    });

    this.logger.addKeyMoment({
      round: this.round,
      phase: PHASES.DAY_VOTE,
      tag: 'EXILED',
      title: `第 ${this.round} 天放逐 ${exiled.displayName}（${exiled.roleName}）`,
      detail: `白天公投将 ${exiled.displayName}（${exiled.roleName}）放逐出局。`,
    });

    await this._runLastWords(exiled);

    if (exiled.role === ROLES.HUNTER) {
      await this._triggerHunterShoot(exiled, DEATH_CAUSES.EXILED);
    }
  }

  _finishWithVictory(victory) {
    this.victory = victory;
    this.status = 'FINISHED';
    this.activeSpeakerId = null;
    this.voteTally = {};
    this._setPhase(PHASES.GAME_OVER, `${victory.winnerLabel}：${victory.reason}`);

    this.summary = this.logger.generateSummary({
      players: this.players,
      round: this.round,
      victory,
    });
    this.lastSavedPath = this.logger.save(this.summary);

    this._emitEvent('GAME_SUMMARY', this.summary, { record: false });
    this._broadcastState();
    return this.summary;
  }

  async start() {
    if (this.isRunning) {
      this.stop();
      if (this._runningPromise) {
        await this._runningPromise.catch(() => {});
      }
    }

    this._stopRequested = false;
    this._paused = false;
    this.gameId = generateGameId();
    this.status = 'RUNNING';
    this.phase = PHASES.IDLE;
    this.round = 0;
    this.activeSpeakerId = null;
    this.publicTranscript = [];
    this.wolfTranscript = [];
    this.voteTally = {};
    this.victory = null;
    this.summary = null;
    this.lastSavedPath = null;

    this.players = createPlayers({ rng: this.rng, roleDeck: this.roleDeck });
    this.logger = new GameLogger({
      gameId: this.gameId,
      logsDir: this.config.logsDir,
      mode: this.aiClient.isLiveMode ? 'live' : 'mock',
      model: this.aiClient.activeModelLabel,
    });

    this._broadcastState();

    this._runningPromise = this._runLoop();
    return this._runningPromise;
  }

  async _runLoop() {
    try {
      const maxRounds = Math.max(1, Number(this.config.maxRounds || 10));

      while (this.round < maxRounds) {
        this.round += 1;

        // 1. Night: Werewolf private chat
        const { validTargetIds } = await this._runNightWolfChat();

        // 2. Night: Werewolf unified kill decision
        const wolfTargetId = await this._runNightWolfKill(validTargetIds);

        // 3. Night: Seer check
        await this._runNightSeer();

        // 4. Night: Witch antidote / poison
        const { savedByWitch, poisonTargetId } = await this._runNightWitch(wolfTargetId);

        // 5. Day: Dawn announcement (+ Day 1 last words + Hunter trigger if wolf-killed)
        await this._runDayAnnounce({ wolfTargetId, savedByWitch, poisonTargetId });

        let victory = checkVictory(this.players);
        if (victory) {
          return this._finishWithVictory(victory);
        }

        // 6. Day: Public speeches
        await this._runDayDiscuss();

        // 7. Day: Exile voting (+ tie revote + last words + Hunter trigger if exiled)
        await this._runDayVote();

        victory = checkVictory(this.players);
        if (victory) {
          return this._finishWithVictory(victory);
        }
      }

      // Safety fallback if maxRounds reached
      const aliveWolves = this._getAliveWolves().length;
      const aliveGoods = this._getAlivePlayers().filter((p) => p.camp === CAMPS.GOOD).length;
      const fallbackVictory =
        aliveWolves >= aliveGoods
          ? {
              winner: CAMPS.WOLF,
              winnerLabel: '狼人阵营胜利',
              reason: `达到最大回合上限（第 ${maxRounds} 天），狼人阵营凭人数优势获胜。`,
            }
          : {
              winner: CAMPS.GOOD,
              winnerLabel: '好人阵营胜利',
              reason: `达到最大回合上限（第 ${maxRounds} 天），好人阵营坚守阵线获胜。`,
            };

      return this._finishWithVictory(fallbackVictory);
    } catch (err) {
      if (err instanceof GameStoppedError) {
        return null;
      }
      this.status = 'STOPPED';
      this._emitEvent('ERROR', { message: err.message || 'Engine error' }, { record: false });
      throw err;
    }
  }
}

module.exports = {
  GameEngine,
  GameStoppedError,
};
