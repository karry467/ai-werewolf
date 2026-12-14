'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { CAMPS, ROLES, DEATH_CAUSE_LABELS } = require('./roles');

const SAFE_GAME_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

class GameLogger {
  constructor({ gameId, logsDir, mode = 'mock', model = 'mock-brain' }) {
    this.gameId = gameId;
    this.logsDir = logsDir;
    this.mode = mode;
    this.model = model;
    this.startedAt = new Date().toISOString();
    this.startedMs = Date.now();
    this.seq = 0;
    this.events = [];
    this.deathLog = [];
    this.voteHistory = [];
    this.keyMoments = [];
    this.metrics = {
      publicSpeeches: 0,
      wolfChats: 0,
      innerThoughts: 0,
      liveApiCalls: 0,
      mockCalls: 0,
      fallbackCalls: 0,
      perPlayer: {},
    };
  }

  _ensurePlayerStat(playerId) {
    if (!this.metrics.perPlayer[playerId]) {
      this.metrics.perPlayer[playerId] = {
        speeches: 0,
        wolfChats: 0,
        innerThoughts: 0,
        votesCast: 0,
        accurateVotes: 0,
        seerChecksWolf: 0,
        witchSavedGood: 0,
        witchPoisonedWolf: 0,
        witchPoisonedGood: 0,
        hunterShotWolf: 0,
        hunterShotGood: 0,
      };
    }
    return this.metrics.perPlayer[playerId];
  }

  record(type, payload, meta = {}) {
    this.seq += 1;
    const entry = {
      seq: this.seq,
      timestamp: new Date().toISOString(),
      round: meta.round ?? payload?.round ?? 0,
      phase: meta.phase ?? payload?.phase ?? '',
      type,
      payload,
    };
    this.events.push(entry);

    if (type === 'PUBLIC_SPEECH') {
      this.metrics.publicSpeeches += 1;
      if (payload?.playerId) {
        this._ensurePlayerStat(payload.playerId).speeches += 1;
      }
    } else if (type === 'WOLF_CHAT' && payload?.playerId) {
      this.metrics.wolfChats += 1;
      this._ensurePlayerStat(payload.playerId).wolfChats += 1;
    } else if (type === 'INNER_THOUGHT' && payload?.playerId) {
      this.metrics.innerThoughts += 1;
      this._ensurePlayerStat(payload.playerId).innerThoughts += 1;
    }

    if (payload?.source === 'dashscope') {
      this.metrics.liveApiCalls += 1;
    } else if (payload?.source === 'mock') {
      this.metrics.mockCalls += 1;
    } else if (payload?.source === 'fallback') {
      this.metrics.fallbackCalls += 1;
    }

    return entry;
  }

  recordDeath({ round, phase, player, cause, actorId = null }) {
    const item = {
      round,
      phase,
      playerId: player.id,
      displayName: player.displayName,
      role: player.role,
      roleName: player.roleName,
      camp: player.camp,
      cause,
      causeLabel: DEATH_CAUSE_LABELS[cause] || cause,
      actorId,
    };
    this.deathLog.push(item);
    return item;
  }

  recordVoteRound({ round, isRevote = false, votes, tally, eliminatedId, isTie, playersById }) {
    for (const v of votes) {
      const voterStat = this._ensurePlayerStat(v.voterId);
      voterStat.votesCast += 1;
      const voter = playersById.get(v.voterId);
      const target = playersById.get(v.targetId);
      if (voter && target) {
        if (voter.camp === CAMPS.GOOD && target.camp === CAMPS.WOLF) {
          voterStat.accurateVotes += 1;
        } else if (voter.camp === CAMPS.WOLF && target.camp === CAMPS.GOOD) {
          voterStat.accurateVotes += 1;
        }
      }
    }

    const record = {
      round,
      isRevote,
      votes,
      tally,
      eliminatedId,
      isTie,
    };
    this.voteHistory.push(record);
    return record;
  }

  recordActionOutcome(playerId, statKey) {
    const stat = this._ensurePlayerStat(playerId);
    if (statKey in stat) {
      stat[statKey] += 1;
    }
  }

  addKeyMoment({ round, phase, tag, title, detail }) {
    this.keyMoments.push({
      round,
      phase,
      tag,
      title,
      detail,
    });
  }

  _pickMvp(players, winner) {
    let best = null;
    let bestScore = -Infinity;

    for (const p of players) {
      const st = this._ensurePlayerStat(p.id);
      let score = 0;
      const highlights = [];

      if (p.camp === winner) {
        score += 30;
      }
      if (p.alive) {
        score += 12;
        highlights.push('存活至终局');
      }
      if (st.accurateVotes > 0) {
        score += st.accurateVotes * 8;
        highlights.push(`精准投票 ${st.accurateVotes} 次`);
      }
      if (st.seerChecksWolf > 0) {
        score += st.seerChecksWolf * 22;
        highlights.push(`查出 ${st.seerChecksWolf} 匹狼人`);
      }
      if (st.witchSavedGood > 0) {
        score += st.witchSavedGood * 18;
        highlights.push('解药精准保人');
      }
      if (st.witchPoisonedWolf > 0) {
        score += st.witchPoisonedWolf * 26;
        highlights.push('毒药精准带走狼人');
      }
      if (st.witchPoisonedGood > 0) {
        score -= st.witchPoisonedGood * 14;
      }
      if (st.hunterShotWolf > 0) {
        score += st.hunterShotWolf * 25;
        highlights.push('猎人绝杀带走狼人');
      }
      if (st.hunterShotGood > 0) {
        score -= st.hunterShotGood * 12;
      }
      if (p.role === ROLES.WEREWOLF && winner === CAMPS.WOLF && p.alive) {
        score += 16;
        highlights.push('全程伪装潜伏至胜利');
      }

      if (score > bestScore) {
        bestScore = score;
        best = {
          playerId: p.id,
          displayName: p.displayName,
          persona: p.persona,
          role: p.role,
          roleName: p.roleName,
          roleBadge: p.roleBadge,
          camp: p.camp,
          score,
          reason:
            highlights.length > 0
              ? highlights.join('，')
              : p.camp === winner
                ? '稳定发挥助力阵营取胜'
                : '逆风局中展现出色推理与表水能力',
        };
      }
    }

    return best;
  }

  _buildRoleReviews(players, winner) {
    const wolves = players.filter((p) => p.role === ROLES.WEREWOLF);
    const seer = players.find((p) => p.role === ROLES.SEER);
    const witch = players.find((p) => p.role === ROLES.WITCH);
    const hunter = players.find((p) => p.role === ROLES.HUNTER);

    const reviews = [];

    if (seer) {
      const checks = seer.privateMemory.seerChecks || [];
      const wolfHits = checks.filter((c) => c.isWolf).length;
      reviews.push({
        role: ROLES.SEER,
        title: `🔮 预言家（${seer.displayName}）`,
        comment:
          checks.length > 0
            ? `共完成 ${checks.length} 次夜间查验，验出 ${wolfHits} 名狼人，${seer.alive ? '坚持到终局为好人锚定视野。' : `在第 ${seer.deathRound} 天${DEATH_CAUSE_LABELS[seer.deathCause] || '出局'}。`}`
            : '开局即陷入高压对抗，未能积累多次验人信息。',
      });
    }

    if (witch) {
      const saved = witch.privateMemory.witchSavedTargets?.length || 0;
      const poisoned = witch.privateMemory.witchPoisonedTargets?.length || 0;
      reviews.push({
        role: ROLES.WITCH,
        title: `🧪 女巫（${witch.displayName}）`,
        comment: `解药使用 ${saved} 次、毒药使用 ${poisoned} 次，${witch.alive ? '稳健控场至结束。' : `在第 ${witch.deathRound} 天${DEATH_CAUSE_LABELS[witch.deathCause] || '出局'}。`}`,
      });
    }

    if (hunter) {
      reviews.push({
        role: ROLES.HUNTER,
        title: `🔫 猎人（${hunter.displayName}）`,
        comment: hunter.privateMemory.hunterShotUsed
          ? '出局时刻果断亮枪开火，直接改写票型格局。'
          : hunter.alive
            ? '手握双枪威慑狼队，安稳守至终局。'
            : `在第 ${hunter.deathRound} 天${DEATH_CAUSE_LABELS[hunter.deathCause] || '出局'}，未触发开枪。`,
      });
    }

    const aliveWolves = wolves.filter((w) => w.alive).length;
    reviews.push({
      role: ROLES.WEREWOLF,
      title: `🐺 狼人团队（${wolves.map((w) => `${w.id}号`).join('、')}）`,
      comment:
        winner === CAMPS.WOLF
          ? `夜间密谈战术执行到位，最终存活 ${aliveWolves} 人并成功拿下对局。`
          : `虽通过焊跳与混淆视野制造压力，但最终被好人识破并全数清除。`,
    });

    return reviews;
  }

  generateSummary({ players, round, victory }) {
    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - this.startedMs;
    const mvp = this._pickMvp(players, victory.winner);
    const roleReviews = this._buildRoleReviews(players, victory.winner);

    const playerTable = players.map((p) => {
      const st = this._ensurePlayerStat(p.id);
      return {
        id: p.id,
        seat: p.seat,
        name: p.name,
        displayName: p.displayName,
        persona: p.persona,
        avatarColor: p.avatarColor,
        role: p.role,
        roleName: p.roleName,
        roleBadge: p.roleBadge,
        camp: p.camp,
        alive: p.alive,
        deathRound: p.deathRound,
        deathCause: p.deathCause,
        deathCauseLabel: p.deathCause ? DEATH_CAUSE_LABELS[p.deathCause] || p.deathCause : '存活',
        speeches: st.speeches,
        accurateVotes: st.accurateVotes,
      };
    });

    return {
      gameId: this.gameId,
      startedAt: this.startedAt,
      finishedAt,
      durationMs,
      mode: this.mode,
      model: this.model,
      totalRounds: round,
      winner: victory.winner,
      winnerLabel: victory.winnerLabel,
      winReason: victory.reason,
      mvp,
      players: playerTable,
      timeline: this.keyMoments,
      deathLog: this.deathLog,
      voteMatrix: this.voteHistory,
      roleReviews,
      stats: {
        totalEvents: this.events.length,
        publicSpeeches: this.metrics.publicSpeeches,
        wolfChats: this.metrics.wolfChats,
        innerThoughts: this.metrics.innerThoughts,
        liveApiCalls: this.metrics.liveApiCalls,
        mockCalls: this.metrics.mockCalls,
        fallbackCalls: this.metrics.fallbackCalls,
      },
    };
  }

  save(summary) {
    if (!this.logsDir) {
      return null;
    }
    fs.mkdirSync(this.logsDir, { recursive: true });
    const filePath = path.join(this.logsDir, `game-${this.gameId}.json`);
    const payload = {
      version: 1,
      gameId: this.gameId,
      summary,
      events: this.events,
    };
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    return filePath;
  }

  static listReplays(logsDir) {
    if (!logsDir || !fs.existsSync(logsDir)) {
      return [];
    }
    const files = fs
      .readdirSync(logsDir)
      .filter((name) => name.startsWith('game-') && name.endsWith('.json'));

    const items = [];
    for (const file of files) {
      const fullPath = path.join(logsDir, file);
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        const parsed = JSON.parse(raw);
        const s = parsed.summary || {};
        items.push({
          gameId: parsed.gameId || file.replace(/^game-|\.json$/g, ''),
          startedAt: s.startedAt || '',
          finishedAt: s.finishedAt || '',
          totalRounds: s.totalRounds || 0,
          winner: s.winner || '',
          winnerLabel: s.winnerLabel || '',
          mode: s.mode || 'mock',
          model: s.model || '',
          mvpName: s.mvp?.displayName || '',
        });
      } catch {
        // Skip malformed replay file without failing listing
      }
    }

    items.sort((a, b) => String(b.finishedAt || b.startedAt).localeCompare(String(a.finishedAt || a.startedAt)));
    return items.slice(0, 30);
  }

  static loadReplay(logsDir, gameId) {
    if (!logsDir || !SAFE_GAME_ID_RE.test(String(gameId || ''))) {
      return null;
    }
    const filePath = path.join(logsDir, `game-${gameId}.json`);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  }
}

module.exports = {
  GameLogger,
  SAFE_GAME_ID_RE,
};
