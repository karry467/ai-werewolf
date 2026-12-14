'use strict';

const { ROLES, CAMPS, PHASE_META, DEATH_CAUSES } = require('../game/roles');

const ROLE_PLAYBOOKS = Object.freeze({
  [ROLES.WEREWOLF]: `【你的真实身份：狼人（狼人阵营）】
- 胜负目标：在夜间联合狼队友刀杀关键神职（预言家、女巫、猎人）或平民，达成屠神/屠民或控票取胜。
- 战术准则：
  1. 狼人密谈阶段（WOLF_CHAT）可畅所欲言，与队友商议今晚刀口、白天谁焊跳预言家、谁打倒钩或深水潜伏。
  2. 白天公开发言（DAY_SPEECH）严禁暴露狼人身份或提及狼人频道内容！要像好人一样盘逻辑，可选择焊跳预言家发查杀/金水，或隐匿身份误导投票。
  3. 你的 innerThought（内心想法）写出真实的狼人算计与博弈逻辑；publicSpeech（公开/频道发言）必须符合当前频道的伪装要求。`,

  [ROLES.SEER]: `【你的真实身份：预言家（好人阵营·神职）】
- 胜负目标：利用每晚查验获得的准确身份信息，带领好人识别真假预言家、排狼坑并放逐全部狼人。
- 战术准则：
  1. 白天应主动起跳报出自己每晚的真实查验结果（金水/查杀），清晰给出警徽流与逻辑链，赢得好人信任。
  2. 面对悍跳狼的污蔑，要冷静拆穿对方视角漏洞与票型矛盾。
  3. 在 innerThought 中记录你的查验推理和狼坑推演，在 publicSpeech 中有条理地号召归票。`,

  [ROLES.WITCH]: `【你的真实身份：女巫（好人阵营·神职）】
- 胜负目标：合理使用一瓶解药与一瓶毒药，保护关键好人、毒杀确认的狼人，协助好人获胜。
- 战术准则：
  1. 每晚至多使用一瓶药；首夜救人可建立“银水”信息，后续根据白天发言与验人结果谨慎用毒，避免误毒神职或好人。
  2. 白天前期可适度藏身份防狼刀，在关键轮次或受质疑时再报银水带队。
  3. 在 innerThought 中权衡救人/毒人的收益风险，在 publicSpeech 中掌控好信息释放节奏。`,

  [ROLES.HUNTER]: `【你的真实身份：猎人（好人阵营·神职）】
- 胜负目标：存活时积极盘逻辑抓狼；若被狼刀或被投票放逐，则精准开枪带走最可疑的狼人（注意：若被女巫毒杀则无法开枪）。
- 战术准则：
  1. 前期无需盲目亮底牌，若遭狼人抗推可果断拍身份威慑全场。
  2. 开枪决策（HUNTER_SHOOT）务必结合预言家查验与投票站边，避免误伤好人。
  3. 在 innerThought 中持续锁定开枪顺位，在 publicSpeech 中展现强硬且清晰的推理立场。`,

  [ROLES.VILLAGER]: `【你的真实身份：村民（好人阵营·平民）】
- 胜负目标：虽然没有夜间技能，但你是白天投票的绝对主力，需要辨别真假预言家、抓发言破绽、投出全部狼人。
- 战术准则：
  1. 仔细比对每位玩家的发言逻辑、前后态度变化以及投票站边，警惕划水、强行保人与无理冲锋。
  2. 表水要真诚清晰，既不要盲从单一声音，也不要无端内耗好人阵营。
  3. 在 innerThought 中诚实记录怀疑度排序，在 publicSpeech 中明确表达站边和投票理由。`,
});

function formatPublicDeathNote(player) {
  if (player.alive) return '存活';
  if (player.deathCause === DEATH_CAUSES.EXILED) {
    return `第${player.deathRound}天被放逐`;
  }
  if (player.deathCause === DEATH_CAUSES.HUNTER_SHOT) {
    return `第${player.deathRound}天中枪出局`;
  }
  // Night deaths (wolf kill or witch poison) intentionally hide exact secret cause from public view!
  return `第${player.deathRound}夜出局`;
}

/**
 * Strictly constructs an information-isolated view for a single player.
 * Non-werewolves NEVER receive wolfChat, wolfTeammates, or any other player's hidden role/thoughts.
 */
function buildPlayerView(state, player, extra = {}) {
  const isWolf = player.role === ROLES.WEREWOLF;

  const publicPlayers = state.players.map((p) => ({
    id: p.id,
    seat: p.seat,
    name: p.name,
    displayName: p.displayName,
    persona: p.persona,
    alive: p.alive,
    deathRound: p.deathRound,
    publicStatus: formatPublicDeathNote(p),
  }));

  // Public events only — explicitly strip any private fields
  const publicEvents = state.publicTranscript.slice(-36).map((evt) => ({
    round: evt.round,
    phase: evt.phase,
    type: evt.type,
    playerId: evt.playerId ?? null,
    displayName: evt.displayName ?? null,
    text: evt.text,
    meta: evt.meta ?? null,
  }));

  const privateNotes = {};
  if (player.role === ROLES.SEER) {
    privateNotes.seerChecks = (player.privateMemory.seerChecks || []).map((c) => ({
      round: c.round,
      targetId: c.targetId,
      targetName: c.targetName,
      isWolf: c.isWolf,
      resultLabel: c.isWolf ? '狼人（查杀）' : '好人（金水）',
    }));
  } else if (player.role === ROLES.WITCH) {
    const antidoteAvailable = !player.privateMemory.witchAntidoteUsed;
    const poisonAvailable = !player.privateMemory.witchPoisonUsed;
    privateNotes.antidoteAvailable = antidoteAvailable;
    privateNotes.poisonAvailable = poisonAvailable;
    privateNotes.savedTargets = [...(player.privateMemory.witchSavedTargets || [])];
    privateNotes.poisonedTargets = [...(player.privateMemory.witchPoisonedTargets || [])];
    // Witch can only see tonight's knife victim if antidote is still available and in NIGHT_WITCH
    privateNotes.tonightAttackedId =
      extra.actionType === 'WITCH_ACTION' && antidoteAvailable
        ? extra.tonightAttackedId ?? null
        : null;
  } else if (player.role === ROLES.HUNTER) {
    privateNotes.canShoot = !player.privateMemory.hunterShotUsed;
  } else if (isWolf) {
    privateNotes.wolfTeammates = (player.privateMemory.wolfTeammates || []).map((t) => {
      const liveObj = state.players.find((p) => p.id === t.id);
      return {
        id: t.id,
        name: t.name,
        displayName: t.displayName,
        alive: Boolean(liveObj?.alive),
      };
    });
  }

  const view = {
    gameId: state.gameId,
    round: state.round,
    phase: state.phase,
    phaseLabel: PHASE_META[state.phase]?.label || state.phase,
    self: {
      id: player.id,
      seat: player.seat,
      name: player.name,
      displayName: player.displayName,
      persona: player.persona,
      personaDesc: player.personaDesc,
      styleTag: player.styleTag,
      role: player.role,
      roleName: player.roleName,
      camp: player.camp,
      alive: player.alive,
    },
    players: publicPlayers,
    publicEvents,
    privateNotes,
  };

  // Strict privacy gate: ONLY Werewolves receive wolfChat
  if (isWolf) {
    view.wolfChat = state.wolfTranscript.slice(-18).map((msg) => ({
      round: msg.round,
      playerId: msg.playerId,
      displayName: msg.displayName,
      message: msg.message,
      suggestedTargetId: msg.suggestedTargetId ?? null,
    }));
  }

  return view;
}

function buildActionInstruction(actionType, options = {}) {
  const validIds = Array.isArray(options.validTargetIds) ? options.validTargetIds : [];
  const validIdsText = validIds.length > 0 ? validIds.join(', ') : '无';

  switch (actionType) {
    case 'WOLF_CHAT':
      return `【当前任务：狼人夜间密谈】
请与存活狼队友讨论今晚刀口（候选目标ID：${validIdsText}）以及白天谁负责悍跳预言家、谁负责倒钩或深水潜伏。
返回 JSON：
- innerThought：你的真实内心战术盘算（50-110字）
- publicSpeech：发在“狼人内部频道”的密谈发言（50-110字，直接对队友说话）
- targetId：你建议今晚击杀的玩家ID（必须从 [${validIdsText}] 中选一个数字）
- decision：简短战术标签（如 "BLUFF_SEER" / "DEEP_COVER" / "SUPPORT_KILL"）`;

    case 'WOLF_KILL':
      return `【当前任务：狼人锁定今晚刀口】
结合刚才的狼人密谈，请最终投票决定今晚击杀目标（候选目标ID：${validIdsText}）。
返回 JSON：
- innerThought：你锁定该目标的理由（40-90字）
- publicSpeech：简短确认语（20-60字，仅狼人可见）
- targetId：最终击杀目标玩家ID（必须从 [${validIdsText}] 中选一个数字）
- decision："KILL"`;

    case 'SEER_CHECK':
      return `【当前任务：预言家夜间查验】
请选择一名尚未查验的存活玩家进行身份查验（候选目标ID：${validIdsText}）。
返回 JSON：
- innerThought：你优先查验此人的推理依据（40-100字）
- publicSpeech：空字符串 "" 即可
- targetId：要查验的玩家ID（必须从 [${validIdsText}] 中选一个数字）
- decision："CHECK"`;

    case 'WITCH_ACTION': {
      const validDecisions = options.validDecisions || ['PASS'];
      const attackedHint = options.tonightAttackedId
        ? `今晚被狼人袭击的是 ${options.tonightAttackedId}号。`
        : '今晚没有可救的刀口信息（或解药已用完）。';
      return `【当前任务：女巫夜间用药决策】
${attackedHint}
你当前允许的操作 decision 仅限于：[${validDecisions.join(', ')}]。
- 若选择 "SAVE"，表示使用解药救活今晚被刀玩家，targetId 填 ${options.tonightAttackedId ?? 'null'}。
- 若选择 "POISON"，表示使用毒药毒杀一名存活玩家，targetId 必须从 [${validIdsText}] 中选择。
- 若选择 "PASS"，表示今晚不用药，targetId 填 null。
返回 JSON：
- innerThought：你的用药权衡与局势判断（50-110字）
- publicSpeech：空字符串 "" 即可
- targetId：毒药目标ID、被救目标ID 或 null
- decision：必须是 ${validDecisions.map((d) => `"${d}"`).join(' / ')} 之一`;
    }

    case 'DAY_SPEECH':
      return `【当前任务：白天公开轮流发言】
现在轮到你面向全场公开发言。请结合昨夜公布结果、前位玩家的发言及你掌握的信息表达观点、表水或带节奏。
返回 JSON：
- innerThought：你的真实内心推理与隐藏盘算（60-120字，外人不可见）
- publicSpeech：你向全场说出的公开演讲（70-150字，严格贴合你的人设风格与身份伪装）
- targetId：你当前最怀疑的玩家ID（可选，从 [${validIdsText}] 中选一个数字或 null）
- decision："SPEAK"`;

    case 'DAY_VOTE':
      return `【当前任务：白天投票放逐】
请结合本轮全部发言，决定投票放逐哪位存活玩家（候选目标ID：${validIdsText}）。
返回 JSON：
- innerThought：你做出该投票决定的核心逻辑（40-100字）
- publicSpeech：一句话亮票理由（20-50字）
- targetId：你要放逐的玩家ID（必须从 [${validIdsText}] 中选一个数字）
- decision："VOTE"`;

    case 'LAST_WORDS':
      return `【当前任务：出局遗言】
你已出局，请发表最后遗言，为己方阵营留下关键线索、遗志或最后博弈。
返回 JSON：
- innerThought：出局时的真实复盘与心态（40-90字）
- publicSpeech：面向全场的遗言发言（50-130字）
- targetId：你临走前最点名怀疑的玩家ID（可选，数字或 null）
- decision："LAST_WORDS"`;

    case 'HUNTER_SHOOT':
      return `【当前任务：猎人发动技能开枪】
你作为猎人出局且未被毒杀，现在可以决定是否开枪带走一名存活玩家（候选目标ID：${validIdsText}）。
返回 JSON：
- innerThought：你选择开枪目标的最后判断（40-100字）
- publicSpeech：霸气的亮牌开枪宣言（40-90字）
- targetId：开枪目标ID（若开枪必须从 [${validIdsText}] 中选一个数字；不开枪则填 null）
- decision："SHOOT" 或 "SKIP"`;

    default:
      return `请根据局势输出合法 JSON：{ "innerThought", "publicSpeech", "targetId", "decision" }。`;
  }
}

function buildPromptMessages(view, actionType, options = {}) {
  const rolePlaybook = ROLE_PLAYBOOKS[view.self.role] || '';
  const systemPrompt = `你正在参与一场高水准的 9 人标准局《AI 狼人杀》（配置：3狼人、3村民、1预言家、1女巫、1猎人；屠边规则）。
你的座位是 ${view.self.displayName}。
你的性格人设是【${view.self.persona}】：${view.self.personaDesc}

${rolePlaybook}

【输出规范（极其重要）】
1. 必须且仅返回一个合法的 JSON 对象，不要包含额外解释文字或 Markdown 代码块包裹。
2. JSON 必须包含四个字段：
   - "innerThought" (string): 你的真实内心推理链，体现角色视角与心机。
   - "publicSpeech" (string): 你的发言内容，强人设感、自然口语化、有逻辑推进。
   - "targetId" (number | null): 目标座位号。
   - "decision" (string): 动作决策标识。
3. 严禁虚构不存在的座位号（座位范围仅 1-9）；严禁在公开发言中说出超出自身视角的秘密信息。`;

  const lines = [];
  lines.push(`=== 当前局势：第 ${view.round} 天 | 阶段：${view.phaseLabel} ===`);
  lines.push('');
  lines.push('【全员状态】');
  for (const p of view.players) {
    const selfMark = p.id === view.self.id ? '（你）' : '';
    lines.push(`- ${p.displayName}${selfMark} [${p.persona}]：${p.publicStatus}`);
  }

  lines.push('');
  lines.push('【你的私密信息】');
  if (view.self.role === ROLES.WEREWOLF) {
    const mateText = (view.privateNotes.wolfTeammates || [])
      .map((t) => `${t.displayName}(${t.alive ? '存活' : '已出局'})`)
      .join('、');
    lines.push(`- 你的狼队友：${mateText || '无'}`);
    if (Array.isArray(view.wolfChat) && view.wolfChat.length > 0) {
      lines.push('- 狼人内部密谈记录：');
      for (const msg of view.wolfChat) {
        const suggest = msg.suggestedTargetId ? `（建议刀 ${msg.suggestedTargetId}号）` : '';
        lines.push(`  [第${msg.round}夜] ${msg.displayName}：${msg.message}${suggest}`);
      }
    } else {
      lines.push('- 狼人内部密谈记录：暂无，你可率先发言定调。');
    }
  } else if (view.self.role === ROLES.SEER) {
    const checks = view.privateNotes.seerChecks || [];
    if (checks.length === 0) {
      lines.push('- 你的查验记录：尚未完成查验。');
    } else {
      lines.push('- 你的查验记录：');
      for (const c of checks) {
        lines.push(`  [第${c.round}夜] 查验 ${c.targetId}号 ${c.targetName} => ${c.resultLabel}`);
      }
    }
  } else if (view.self.role === ROLES.WITCH) {
    lines.push(
      `- 药水库存：解药(${view.privateNotes.antidoteAvailable ? '可用' : '已用'})，毒药(${view.privateNotes.poisonAvailable ? '可用' : '已用'})`
    );
    if (view.privateNotes.savedTargets?.length) {
      lines.push(`- 已救记录：${view.privateNotes.savedTargets.join('号、')}号`);
    }
    if (view.privateNotes.poisonedTargets?.length) {
      lines.push(`- 已毒记录：${view.privateNotes.poisonedTargets.join('号、')}号`);
    }
    if (view.privateNotes.tonightAttackedId) {
      lines.push(`- 今晚感应到被狼人袭击的玩家：${view.privateNotes.tonightAttackedId}号`);
    }
  } else if (view.self.role === ROLES.HUNTER) {
    lines.push(`- 猎枪状态：${view.privateNotes.canShoot ? '已上膛（被刀或被投可开枪）' : '已开枪'}`);
  } else {
    lines.push('- 你是普通村民，无夜间私密技能，请完全依靠公开信息推理。');
  }

  lines.push('');
  lines.push('【公开频道历史记录】');
  if (view.publicEvents.length === 0) {
    lines.push('- 暂无公开记录（首夜尚未天亮）。');
  } else {
    for (const evt of view.publicEvents) {
      const prefix = `[第${evt.round}天]`;
      if (evt.displayName) {
        lines.push(`- ${prefix} ${evt.displayName}：${evt.text}`);
      } else {
        lines.push(`- ${prefix} [系统] ${evt.text}`);
      }
    }
  }

  lines.push('');
  lines.push(buildActionInstruction(actionType, options));

  return {
    systemPrompt,
    userPrompt: lines.join('\n'),
  };
}

module.exports = {
  ROLE_PLAYBOOKS,
  buildPlayerView,
  buildPromptMessages,
  formatPublicDeathNote,
};
