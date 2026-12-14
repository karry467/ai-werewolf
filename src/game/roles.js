'use strict';

const CAMPS = Object.freeze({
  GOOD: 'GOOD',
  WOLF: 'WOLF',
});

const ROLES = Object.freeze({
  WEREWOLF: 'WEREWOLF',
  VILLAGER: 'VILLAGER',
  SEER: 'SEER',
  WITCH: 'WITCH',
  HUNTER: 'HUNTER',
});

const ROLE_META = Object.freeze({
  [ROLES.WEREWOLF]: {
    id: ROLES.WEREWOLF,
    name: '狼人',
    camp: CAMPS.WOLF,
    badge: '🐺',
    color: '#f43f5e',
    summary: '夜间可与同伴密谈并联合刀人，白天需伪装或悍跳扰乱好人视听。',
  },
  [ROLES.VILLAGER]: {
    id: ROLES.VILLAGER,
    name: '村民',
    camp: CAMPS.GOOD,
    badge: '🏡',
    color: '#10b981',
    summary: '无特殊技能，依靠发言推理与票型分析找出狼人并将其放逐。',
  },
  [ROLES.SEER]: {
    id: ROLES.SEER,
    name: '预言家',
    camp: CAMPS.GOOD,
    badge: '🔮',
    color: '#f59e0b',
    summary: '每晚可查验一名存活玩家的阵营（好人/狼人），是好人阵营的核心信息源。',
  },
  [ROLES.WITCH]: {
    id: ROLES.WITCH,
    name: '女巫',
    camp: CAMPS.GOOD,
    badge: '🧪',
    color: '#a855f7',
    summary: '拥有一瓶解药（可救当夜被刀者）和一瓶毒药（可毒杀一人，被毒猎人不可开枪），每晚至多用一瓶。',
  },
  [ROLES.HUNTER]: {
    id: ROLES.HUNTER,
    name: '猎人',
    camp: CAMPS.GOOD,
    badge: '🔫',
    color: '#38bdf8',
    summary: '被狼人刀杀或白天被投票放逐时可开枪带走一名存活玩家；若被女巫毒杀则无法开枪。',
  },
});

/**
 * Classic 9-player Werewolf board ("预女猎 3民 3狼" 标准屠边局)
 * Covers all 5 roles: 3 Werewolves, 3 Villagers, 1 Seer, 1 Witch, 1 Hunter.
 */
const DEFAULT_ROLE_DECK = Object.freeze([
  ROLES.WEREWOLF,
  ROLES.WEREWOLF,
  ROLES.WEREWOLF,
  ROLES.VILLAGER,
  ROLES.VILLAGER,
  ROLES.VILLAGER,
  ROLES.SEER,
  ROLES.WITCH,
  ROLES.HUNTER,
]);

const PHASES = Object.freeze({
  IDLE: 'IDLE',
  NIGHT_WOLF_CHAT: 'NIGHT_WOLF_CHAT',
  NIGHT_WOLF_KILL: 'NIGHT_WOLF_KILL',
  NIGHT_SEER: 'NIGHT_SEER',
  NIGHT_WITCH: 'NIGHT_WITCH',
  DAY_ANNOUNCE: 'DAY_ANNOUNCE',
  DAY_DISCUSS: 'DAY_DISCUSS',
  DAY_VOTE: 'DAY_VOTE',
  GAME_OVER: 'GAME_OVER',
});

const PHASE_META = Object.freeze({
  [PHASES.IDLE]: { label: '准备开局', icon: '🎲', isNight: false },
  [PHASES.NIGHT_WOLF_CHAT]: { label: '狼人内部密谈', icon: '🐺', isNight: true },
  [PHASES.NIGHT_WOLF_KILL]: { label: '狼人锁定刀口', icon: '🗡️', isNight: true },
  [PHASES.NIGHT_SEER]: { label: '预言家查验', icon: '🔮', isNight: true },
  [PHASES.NIGHT_WITCH]: { label: '女巫用药决策', icon: '🧪', isNight: true },
  [PHASES.DAY_ANNOUNCE]: { label: '天亮公布昨夜', icon: '🌅', isNight: false },
  [PHASES.DAY_DISCUSS]: { label: '白天公开讨论', icon: '📢', isNight: false },
  [PHASES.DAY_VOTE]: { label: '全员投票放逐', icon: '⚖️', isNight: false },
  [PHASES.GAME_OVER]: { label: '对局结束复盘', icon: '🏆', isNight: false },
});

const DEATH_CAUSES = Object.freeze({
  WOLF_KILL: 'WOLF_KILL',
  WITCH_POISON: 'WITCH_POISON',
  EXILED: 'EXILED',
  HUNTER_SHOT: 'HUNTER_SHOT',
});

const DEATH_CAUSE_LABELS = Object.freeze({
  [DEATH_CAUSES.WOLF_KILL]: '遭狼人袭击',
  [DEATH_CAUSES.WITCH_POISON]: '被女巫毒杀',
  [DEATH_CAUSES.EXILED]: '被投票放逐',
  [DEATH_CAUSES.HUNTER_SHOT]: '被猎人开枪带走',
});

const PLAYER_PROFILES = Object.freeze([
  {
    seat: 1,
    name: '林深',
    persona: '冷静逻辑师',
    personaDesc: '发言条理清晰、克制严谨，喜欢拆解票型、时间线与发言前后矛盾。',
    styleTag: 'logic',
    avatarColor: '#3b82f6',
  },
  {
    seat: 2,
    name: '苏燃',
    persona: '激进带队派',
    personaDesc: '气场凌厉、敢于率先归票施压，节奏紧凑，惯用果断语气带动全场。',
    styleTag: 'aggressive',
    avatarColor: '#ef4444',
  },
  {
    seat: 3,
    name: '顾影',
    persona: '影帝伪装派',
    personaDesc: '极擅表水与情绪拿捏，真假难辨，发言富有张力且常制造视角烟雾弹。',
    styleTag: 'theatrical',
    avatarColor: '#8b5cf6',
  },
  {
    seat: 4,
    name: '陆遥',
    persona: '直觉敏锐派',
    personaDesc: '对语气温差、临时改口和微妙回避高度敏感，常凭直觉点出隐藏破绽。',
    styleTag: 'intuitive',
    avatarColor: '#06b6d4',
  },
  {
    seat: 5,
    name: '沈知',
    persona: '沉稳分析派',
    personaDesc: '稳重老练，擅长汇总多方视角、平衡站边风险并保护核心神职。',
    styleTag: 'steady',
    avatarColor: '#10b981',
  },
  {
    seat: 6,
    name: '叶璃',
    persona: '毒舌质询派',
    personaDesc: '言辞犀利、连环反问，专抓他人划水、跟风和逻辑漏洞进行高压拷问。',
    styleTag: 'sharp',
    avatarColor: '#ec4899',
  },
  {
    seat: 7,
    name: '周野',
    persona: '悍跳搅局派',
    personaDesc: '胆大心细，热爱高风险博弈、反逻辑穿衣服和在混战中抢夺话语权。',
    styleTag: 'bold',
    avatarColor: '#f97316',
  },
  {
    seat: 8,
    name: '温宁',
    persona: '温和倒钩派',
    personaDesc: '态度亲和理性，擅长拉拢中间票仓、安抚争执并借势建立高信任度。',
    styleTag: 'diplomatic',
    avatarColor: '#14b8a6',
  },
  {
    seat: 9,
    name: '程澈',
    persona: '细节记录派',
    personaDesc: '紧盯每位玩家的站边顺序、金水银水关系与投票记录，讲究实证说话。',
    styleTag: 'detail',
    avatarColor: '#eab308',
  },
]);

function shuffleArray(items, rng = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function createPlayers(options = {}) {
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const deck = Array.isArray(options.roleDeck)
    ? [...options.roleDeck]
    : shuffleArray(DEFAULT_ROLE_DECK, rng);

  if (deck.length !== PLAYER_PROFILES.length) {
    throw new Error(
      `Role deck size (${deck.length}) must match player count (${PLAYER_PROFILES.length}).`
    );
  }

  const players = PLAYER_PROFILES.map((profile, idx) => {
    const role = deck[idx];
    const meta = ROLE_META[role];
    if (!meta) {
      throw new Error(`Unknown role in deck: ${role}`);
    }
    return {
      id: profile.seat,
      seat: profile.seat,
      name: profile.name,
      displayName: `${profile.seat}号 ${profile.name}`,
      persona: profile.persona,
      personaDesc: profile.personaDesc,
      styleTag: profile.styleTag,
      avatarColor: profile.avatarColor,
      role,
      roleName: meta.name,
      roleBadge: meta.badge,
      camp: meta.camp,
      alive: true,
      deathCause: null,
      deathRound: null,
      deathPhase: null,
      privateMemory: {
        seerChecks: [],
        witchAntidoteUsed: false,
        witchPoisonUsed: false,
        witchSavedTargets: [],
        witchPoisonedTargets: [],
        hunterShotUsed: false,
        wolfTeammates: [],
      },
    };
  });

  // Only Werewolves know fellow Werewolves
  const wolves = players.filter((p) => p.role === ROLES.WEREWOLF);
  for (const wolf of wolves) {
    wolf.privateMemory.wolfTeammates = wolves
      .filter((other) => other.id !== wolf.id)
      .map((other) => ({ id: other.id, name: other.name, displayName: other.displayName }));
  }

  return players;
}

function isGodRole(role) {
  return role === ROLES.SEER || role === ROLES.WITCH || role === ROLES.HUNTER;
}

/**
 * Classic 9-player屠边 + vote-control victory evaluation:
 * - Good wins if all Werewolves are eliminated.
 * - Wolves win if all Villagers are eliminated (屠民), OR all Gods are eliminated (屠神),
 *   OR alive wolves >= alive good players.
 */
function checkVictory(players) {
  const alive = players.filter((p) => p.alive);
  const aliveWolves = alive.filter((p) => p.camp === CAMPS.WOLF);
  const aliveGoods = alive.filter((p) => p.camp === CAMPS.GOOD);
  const aliveVillagers = alive.filter((p) => p.role === ROLES.VILLAGER);
  const aliveGods = alive.filter((p) => isGodRole(p.role));

  if (aliveWolves.length === 0) {
    return {
      winner: CAMPS.GOOD,
      winnerLabel: '好人阵营胜利',
      reason: '所有狼人已被成功放逐或清除，村庄恢复安宁！',
    };
  }
  if (aliveVillagers.length === 0) {
    return {
      winner: CAMPS.WOLF,
      winnerLabel: '狼人阵营胜利',
      reason: '所有平民已被淘汰（屠民达成），狼人阵营获胜！',
    };
  }
  if (aliveGods.length === 0) {
    return {
      winner: CAMPS.WOLF,
      winnerLabel: '狼人阵营胜利',
      reason: '所有神职（预言家/女巫/猎人）已被淘汰（屠神达成），狼人阵营获胜！',
    };
  }
  if (aliveWolves.length >= aliveGoods.length) {
    return {
      winner: CAMPS.WOLF,
      winnerLabel: '狼人阵营胜利',
      reason: `存活狼人（${aliveWolves.length}人）已不少于存活好人（${aliveGoods.length}人），狼人掌控白天投票权获胜！`,
    };
  }
  return null;
}

module.exports = {
  CAMPS,
  ROLES,
  ROLE_META,
  DEFAULT_ROLE_DECK,
  PHASES,
  PHASE_META,
  DEATH_CAUSES,
  DEATH_CAUSE_LABELS,
  PLAYER_PROFILES,
  createPlayers,
  isGodRole,
  checkVictory,
  shuffleArray,
};
