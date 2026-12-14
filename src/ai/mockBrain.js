'use strict';

const { ROLES } = require('../game/roles');

const STYLE_OPENERS = Object.freeze({
  logic: ['先按时间线和票型拆解一下，', '从目前的客观逻辑链来看，', '抛开情绪直接盘结构，'],
  aggressive: ['别在这打太极了，', '我直接把话挑明，', '今天这轮节奏不能放慢，'],
  theatrical: ['说实话我听完这轮真的有点寒心，', '大家先冷静听我把话说完，', '我真没想到局势会走到这一步，'],
  intuitive: ['我刚才一直盯着前几位的语气温差，', '直觉告诉我这局水很深，', '听完前面发言我浑身警铃大作，'],
  steady: ['我先把场上已有信息归个类，', '这一轮信息量很大，大家稳住心态，', '综合全局立场来看，'],
  sharp: ['我就奇怪了，前面某些人发言怎么这么飘？', '某些人的逻辑自己不觉得打架吗？', '别拿划水话术糊弄好人了，'],
  bold: ['这局我要打得主动一点，', '干脆摊开来博弈吧，', '既然没人敢扛旗，那我先把旗立起来，'],
  diplomatic: ['大家先别急着互相扣帽子，', '我觉得两边都可以听一听，但重点得抓准，', '我尽量客观地说一下我的观察，'],
  detail: ['我记了一下每一轮的站边与发言细节，', '注意前面几个关键时间点，', '翻一下刚才的发言记录就能看出破绽，'],
});

function hashPick(items, seed) {
  if (!items || items.length === 0) return null;
  const idx = Math.abs(seed) % items.length;
  return items[idx];
}

function getOpener(styleTag, seed) {
  const list = STYLE_OPENERS[styleTag] || STYLE_OPENERS.logic;
  return hashPick(list, seed) || '';
}

function formatName(view, playerId) {
  const found = view.players.find((p) => p.id === playerId);
  return found ? found.displayName : `${playerId}号`;
}

/**
 * Extracts public-only intelligence from view.publicEvents (zero hidden leakage).
 */
function analyzePublicBoard(view) {
  const seerClaimers = new Map(); // id -> { accusedWolves: Set, goldWaters: Set, rounds: [] }
  const mentions = new Map(); // id -> count of suspicion mentions
  const voteTargets = new Map(); // targetId -> count of votes received
  const silverWaters = new Set();

  for (const p of view.players) {
    mentions.set(p.id, 0);
    voteTargets.set(p.id, 0);
  }

  for (const evt of view.publicEvents || []) {
    const text = String(evt.text || '');
    const speakerId = evt.playerId;

    if (evt.type === 'PUBLIC_SPEECH' && speakerId) {
      const claimsSeer =
        text.includes('我是预言家') ||
        text.includes('起跳预言家') ||
        text.includes('验出') ||
        text.includes('查杀') ||
        text.includes('金水');

      if (claimsSeer) {
        if (!seerClaimers.has(speakerId)) {
          seerClaimers.set(speakerId, {
            accusedWolves: new Set(),
            goldWaters: new Set(),
            rounds: [],
          });
        }
        const entry = seerClaimers.get(speakerId);
        entry.rounds.push(evt.round);

        // Parse "X号" followed by wolf/check-kill keywords
        const wolfMatches = text.matchAll(/(\d)号[^。！？；，]{0,14}(?:查杀|是狼|狼人)/g);
        for (const m of wolfMatches) {
          const tid = Number(m[1]);
          if (tid >= 1 && tid <= 9 && tid !== speakerId) {
            entry.accusedWolves.add(tid);
            mentions.set(tid, (mentions.get(tid) || 0) + 3);
          }
        }
        const goldMatches = text.matchAll(/(\d)号[^。！？；，]{0,14}(?:金水|是好人|好人牌)/g);
        for (const m of goldMatches) {
          const tid = Number(m[1]);
          if (tid >= 1 && tid <= 9 && tid !== speakerId) {
            entry.goldWaters.add(tid);
          }
        }
      }

      if (text.includes('银水') || text.includes('我救了')) {
        const silverMatches = text.matchAll(/(\d)号[^。！？；，]{0,12}(?:银水|被我救|救下来)/g);
        for (const m of silverMatches) {
          const tid = Number(m[1]);
          if (tid >= 1 && tid <= 9) {
            silverWaters.add(tid);
          }
        }
      }

      const suspectMatches = text.matchAll(/(?:怀疑|归票|投|焦点放在|像狼|带走)[^。！？；，]{0,8}(\d)号/g);
      for (const m of suspectMatches) {
        const tid = Number(m[1]);
        if (tid >= 1 && tid <= 9 && tid !== speakerId) {
          mentions.set(tid, (mentions.get(tid) || 0) + 1);
        }
      }
    }

    if (evt.type === 'VOTE_RESULT' && evt.meta?.tally) {
      for (const [tidStr, count] of Object.entries(evt.meta.tally)) {
        const tid = Number(tidStr);
        voteTargets.set(tid, (voteTargets.get(tid) || 0) + Number(count || 0));
      }
    }
  }

  return {
    seerClaimers,
    mentions,
    voteTargets,
    silverWaters,
  };
}

class MockBrain {
  constructor(rng = Math.random) {
    this.rng = typeof rng === 'function' ? rng : Math.random;
  }

  _scoreSuspectsForGood(view, validTargetIds, board) {
    const scores = new Map();
    const selfId = view.self.id;
    const seerChecks = view.privateNotes?.seerChecks || [];
    const savedSet = new Set(view.privateNotes?.savedTargets || []);

    for (const id of validTargetIds) {
      if (id === selfId) continue;
      let score = 10 + (board.mentions.get(id) || 0) * 6 + (board.voteTargets.get(id) || 0) * 4;

      // Seer has ground-truth private knowledge
      if (view.self.role === ROLES.SEER) {
        const checked = seerChecks.find((c) => c.targetId === id);
        if (checked) {
          score = checked.isWolf ? 200 : -150;
        } else if (board.seerClaimers.has(id)) {
          // Anyone else claiming Seer is 100% a fake Seer wolf!
          score = 190;
        }
      } else {
        // Non-seer good players weigh public claims
        if (savedSet.has(id)) {
          score -= 45;
        }
        if (board.silverWaters.has(id)) {
          score -= 18;
        }
        // If two people claim Seer, both draw heavy scrutiny
        if (board.seerClaimers.size >= 2 && board.seerClaimers.has(id)) {
          score += 24;
        }
        // Slightly trust someone who gave a clean claim unless contradicted
        for (const [claimerId, info] of board.seerClaimers.entries()) {
          if (claimerId === id) continue;
          if (info.accusedWolves.has(id)) {
            score += 18;
          }
          if (info.goldWaters.has(id)) {
            score -= 12;
          }
        }
      }

      // Deterministic subtle seat + round tie-breaker so behavior varies organically
      const jitter = ((id * 17 + selfId * 13 + view.round * 7) % 9);
      scores.set(id, score + jitter);
    }

    return [...scores.entries()].sort((a, b) => b[1] - a[1]);
  }

  _pickWolfRolePlan(view) {
    const aliveWolves = [
      { id: view.self.id, styleTag: view.self.styleTag },
      ...(view.privateNotes.wolfTeammates || [])
        .filter((t) => t.alive)
        .map((t) => {
          const p = view.players.find((x) => x.id === t.id);
          return { id: t.id, styleTag: p?.persona || '' };
        }),
    ].sort((a, b) => a.id - b.id);

    // Choose lowest-seat alive wolf (or bold/theatrical) as fake Seer
    const bluffWolfId = aliveWolves[0]?.id ?? view.self.id;
    return {
      bluffWolfId,
      isBluffWolf: bluffWolfId === view.self.id,
      teammateIds: new Set((view.privateNotes.wolfTeammates || []).map((t) => t.id)),
    };
  }

  _chooseWolfTarget(view, validTargetIds, board) {
    const plan = this._pickWolfRolePlan(view);
    const nonWolfTargets = validTargetIds.filter(
      (id) => id !== view.self.id && !plan.teammateIds.has(id)
    );
    const pool = nonWolfTargets.length > 0 ? nonWolfTargets : validTargetIds;

    // Check if a teammate already suggested a valid target tonight
    const tonightChats = (view.wolfChat || []).filter((m) => m.round === view.round);
    const suggestionCounts = new Map();
    for (const msg of tonightChats) {
      if (msg.suggestedTargetId && pool.includes(msg.suggestedTargetId)) {
        suggestionCounts.set(
          msg.suggestedTargetId,
          (suggestionCounts.get(msg.suggestedTargetId) || 0) + 1
        );
      }
    }
    if (suggestionCounts.size > 0) {
      const top = [...suggestionCounts.entries()].sort((a, b) => b[1] - a[1])[0];
      return { targetId: top[0], followedTeammate: true };
    }

    // Prioritize suspected real Seer (a non-wolf who claimed Seer!)
    const nonWolfSeerClaimer = pool.find((id) => board.seerClaimers.has(id));
    if (nonWolfSeerClaimer) {
      return { targetId: nonWolfSeerClaimer, followedTeammate: false, reason: '疑为真预言家' };
    }

    // Otherwise target high-impact personas (logic/steady/detail/aggressive)
    const scored = pool
      .map((id) => {
        const p = view.players.find((x) => x.id === id);
        let threat = 10;
        if (p?.persona?.includes('逻辑') || p?.persona?.includes('细节') || p?.persona?.includes('分析')) {
          threat += 12;
        }
        threat += ((id * 11 + view.round * 19) % 7);
        return [id, threat];
      })
      .sort((a, b) => b[1] - a[1]);

    return {
      targetId: scored[0]?.[0] ?? pool[0],
      followedTeammate: false,
      reason: '发言威胁度高、疑似神职',
    };
  }

  decide(view, actionType, options = {}) {
    const validTargetIds = Array.isArray(options.validTargetIds) ? options.validTargetIds : [];
    const board = analyzePublicBoard(view);
    const seed = view.self.id * 31 + view.round * 17 + (view.publicEvents?.length || 0);
    const opener = getOpener(view.self.styleTag, seed);

    switch (actionType) {
      case 'WOLF_CHAT':
        return this._handleWolfChat(view, validTargetIds, board);
      case 'WOLF_KILL':
        return this._handleWolfKill(view, validTargetIds, board);
      case 'SEER_CHECK':
        return this._handleSeerCheck(view, validTargetIds, board);
      case 'WITCH_ACTION':
        return this._handleWitchAction(view, validTargetIds, options, board);
      case 'DAY_SPEECH':
        return this._handleDaySpeech(view, validTargetIds, board, opener, seed);
      case 'DAY_VOTE':
        return this._handleDayVote(view, validTargetIds, board, opener);
      case 'LAST_WORDS':
        return this._handleLastWords(view, validTargetIds, board, opener);
      case 'HUNTER_SHOOT':
        return this._handleHunterShoot(view, validTargetIds, board);
      default:
        return {
          innerThought: '稳健观察局势变化，等待下一步信息。',
          publicSpeech: '我先保留判断，听听后面的发言。',
          targetId: validTargetIds[0] ?? null,
          decision: 'PASS',
        };
    }
  }

  _handleWolfChat(view, validTargetIds, board) {
    const plan = this._pickWolfRolePlan(view);
    const pick = this._chooseWolfTarget(view, validTargetIds, board);
    const targetName = formatName(view, pick.targetId);

    if (pick.followedTeammate) {
      const roleNote = plan.isBluffWolf
        ? '白天我来起跳预言家抢话语权，你们注意别跟我绑定太死。'
        : '白天我打深水倒钩位，假装中立盘逻辑，关键时刻再把票推过去。';
      return {
        innerThought: `队友锁定 ${targetName} 很合理，统一刀口避免分歧。${roleNote}`,
        publicSpeech: `同意刀 ${targetName}！${roleNote}`,
        targetId: pick.targetId,
        decision: plan.isBluffWolf ? 'BLUFF_SEER' : 'DEEP_COVER',
      };
    }

    const tacticText = plan.isBluffWolf
      ? `我建议今晚先刀 ${targetName}（${pick.reason}）。天亮后我直接悍跳预言家发个查杀把水搅浑，队友帮我控好外置位票型。`
      : `今晚先动 ${targetName}（${pick.reason}），先把好人里的强逻辑位或神职清掉；白天我负责温和倒钩做高身份。`;

    return {
      innerThought: `第${view.round}夜我需要带节奏定刀口。${targetName}${pick.reason}，先处理掉对我们狼队最有利。`,
      publicSpeech: tacticText,
      targetId: pick.targetId,
      decision: plan.isBluffWolf ? 'BLUFF_SEER' : 'SUPPORT_KILL',
    };
  }

  _handleWolfKill(view, validTargetIds, board) {
    const pick = this._chooseWolfTarget(view, validTargetIds, board);
    const targetName = formatName(view, pick.targetId);
    return {
      innerThought: `综合狼队密谈，最终锁定刀口为 ${targetName}，执行战术击杀。`,
      publicSpeech: `确认击杀目标：${targetName}。`,
      targetId: pick.targetId,
      decision: 'KILL',
    };
  }

  _handleSeerCheck(view, validTargetIds, board) {
    // Prioritize someone who claimed Seer (fake Seer!) or vocal player not yet checked
    const fakeSeer = validTargetIds.find((id) => board.seerClaimers.has(id));
    let targetId = fakeSeer;
    let reason = '对方公然跟我对跳预言家，必须核实或压缩其生存空间';

    if (!targetId) {
      const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
      targetId = ranked[0]?.[0] ?? validTargetIds[0];
      reason =
        view.round === 1
          ? '首夜信息空白，优先查验节奏感强、容易带偏票型的核心座位'
          : '结合白天发言矛盾与站边情况，此人身份最值得优先验明';
    }

    const targetName = formatName(view, targetId);
    return {
      innerThought: `作为预言家，第${view.round}夜我决定查验 ${targetName}。理由：${reason}。`,
      publicSpeech: '',
      targetId,
      decision: 'CHECK',
    };
  }

  _handleWitchAction(view, validTargetIds, options, board) {
    const validDecisions = options.validDecisions || ['PASS'];
    const attackedId = options.tonightAttackedId;

    // Antidote logic: save on Round 1, or save credible good player on later rounds
    if (validDecisions.includes('SAVE') && attackedId) {
      const attackedName = formatName(view, attackedId);
      const isSelf = attackedId === view.self.id;
      const shouldSave =
        view.round === 1 ||
        isSelf ||
        board.seerClaimers.has(attackedId) ||
        (board.mentions.get(attackedId) || 0) <= 2;

      if (shouldSave) {
        return {
          innerThought: `今晚 ${attackedName} 倒牌。第${view.round}夜保留好人轮次至关重要，我决定使用解药救人并记下这份银水信息。`,
          publicSpeech: '',
          targetId: attackedId,
          decision: 'SAVE',
        };
      }
    }

    // Poison logic: on Round 2+, poison a high-suspicion candidate if confident
    if (validDecisions.includes('POISON') && view.round >= 2 && validTargetIds.length > 0) {
      const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
      const [topId, topScore] = ranked[0] || [];
      if (topId && (topScore >= 28 || view.round >= 3)) {
        const targetName = formatName(view, topId);
        return {
          innerThought: `综合白天发言和预言家对跳局势，${targetName} 狼面极大。与其留到白天被控票，今晚果断洒毒直接带走！`,
          publicSpeech: '',
          targetId: topId,
          decision: 'POISON',
        };
      }
    }

    return {
      innerThought: `当前信息仍需沉淀，贸然交药风险过高，今晚选择按兵不动保存药水。`,
      publicSpeech: '',
      targetId: null,
      decision: 'PASS',
    };
  }

  _handleDaySpeech(view, validTargetIds, board, opener, seed) {
    const role = view.self.role;

    if (role === ROLES.SEER) {
      const checks = view.privateNotes.seerChecks || [];
      const latest = checks[checks.length - 1];
      const wolfCheck = checks.find(
        (c) => c.isWolf && validTargetIds.includes(c.targetId)
      );
      const fakeSeerId = [...board.seerClaimers.keys()].find(
        (id) => id !== view.self.id && validTargetIds.includes(id)
      );

      const checkSummary = checks
        .map((c) => `第${c.round}夜验 ${formatName(view, c.targetId)} 是${c.isWolf ? '查杀（狼人）' : '金水（好人）'}`)
        .join('；');

      const primaryTarget = wolfCheck?.targetId ?? fakeSeerId ?? validTargetIds[0] ?? null;
      const counterText = fakeSeerId
        ? `另外 ${formatName(view, fakeSeerId)} 刚才悍跳跟我抢身份，百分百是狼人，今天优先全票出他或验出来的狼！`
        : '如果后面有人敢跟我对跳，那他就是明狼。';

      const targetLine = primaryTarget
        ? `建议今天焦点直接锁定在 ${formatName(view, primaryTarget)} 身上，别让狼人分票！`
        : '';

      return {
        innerThought: `我是真预言家，手握实打实的验人记录（${checkSummary || '首轮起跳'}）。必须把信息完整交出来，稳住好人站边。`,
        publicSpeech: `${opener}我在这里直接起跳，我是预言家！报一下我的真实查验：${checkSummary || '刚完成首夜查验'}。${counterText}${targetLine}`,
        targetId: primaryTarget,
        decision: 'SPEAK',
      };
    }

    if (role === ROLES.WEREWOLF) {
      const plan = this._pickWolfRolePlan(view);
      const nonWolfValid = validTargetIds.filter(
        (id) => id !== view.self.id && !plan.teammateIds.has(id)
      );
      const scapegoatId =
        nonWolfValid.find((id) => board.seerClaimers.has(id)) ??
        hashPick(nonWolfValid, seed) ??
        validTargetIds[0] ??
        null;
      const scapegoatName = scapegoatId ? formatName(view, scapegoatId) : '外置位玩家';

      if (plan.isBluffWolf) {
        const fakeGoldCandidate = nonWolfValid.find((id) => id !== scapegoatId) ?? scapegoatId;
        const fakeClaim =
          view.round === 1 && fakeGoldCandidate && fakeGoldCandidate !== scapegoatId
            ? `昨夜我验了 ${formatName(view, fakeGoldCandidate)} 是金水好人，但我听 ${scapegoatName} 发言极度虚浮，疑似狼人准备抗推好人`
            : `昨夜我查验了 ${scapegoatName}，结果是查杀（狼人）`;

        return {
          innerThought: `按狼队分工由我悍跳预言家搅乱真预言家视野。先把脏水泼给 ${scapegoatName}，拉拢中间好人站我这边。`,
          publicSpeech: `${opener}大家听好，我是预言家，必须第一时间站出来带队！${fakeClaim}。今天大家务必把票归在 ${scapegoatName} 身上，千万别信假预言家的带节奏！`,
          targetId: scapegoatId,
          decision: 'SPEAK',
        };
      }

      const bluffName = formatName(view, plan.bluffWolfId);
      const subtleLine =
        board.seerClaimers.has(plan.bluffWolfId) && plan.bluffWolfId !== view.self.id
          ? `对比两边的发言细节，我个人更倾向相信 ${bluffName} 的视角，反倒是 ${scapegoatName} 的立场前后摇摆，非常像狼。`
          : `我是一张纯粹的好人牌，目前看 ${scapegoatName} 的发言逻辑明显有刻意带偏的痕迹，今天我倾向把票投给 ${scapegoatName}。`;

      return {
        innerThought: `我是狼人，绝不能暴露和队友的关联。先用好人视角稳健表水，再借机把抗推位引导到 ${scapegoatName} 身上。`,
        publicSpeech: `${opener}${subtleLine}希望大家别情绪化，按票型认真排狼坑。`,
        targetId: scapegoatId,
        decision: 'SPEAK',
      };
    }

    if (role === ROLES.WITCH) {
      const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
      const suspectId = ranked[0]?.[0] ?? validTargetIds[0] ?? null;
      const suspectName = suspectId ? formatName(view, suspectId) : '可疑位';
      const saved = view.privateNotes.savedTargets || [];
      const revealSilver =
        saved.length > 0 && (view.round >= 2 || (board.mentions.get(view.self.id) || 0) >= 2);

      const silverText = revealSilver
        ? `我也不藏着了，我是女巫，之前是我用解药捞下了 ${formatName(view, saved[0])}，他是我的银水！`
        : '我先不暴露过多细节，但场上的夜间信息其实已经给了我们很清晰的突破口。';

      return {
        innerThought: `作为女巫，我要合理控制身份暴露时机，当前最可疑的是 ${suspectName}，先推动白天放逐试探其票型。`,
        publicSpeech: `${opener}${silverText}从目前发言和站边看，${suspectName} 的破绽最大，我建议今天重点盘查并归票 ${suspectName}。`,
        targetId: suspectId,
        decision: 'SPEAK',
      };
    }

    if (role === ROLES.HUNTER) {
      const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
      const suspectId = ranked[0]?.[0] ?? validTargetIds[0] ?? null;
      const suspectName = suspectId ? formatName(view, suspectId) : '可疑位';
      const underPressure = (board.mentions.get(view.self.id) || 0) >= 2;
      const pressureLine = underPressure
        ? '警告一句，我是带枪的猎人牌，狼人要是想硬推我出局，我必开枪带走最像狼的那个！'
        : '我这张牌底气很足，不怕被查验也不怕扛推。';

      return {
        innerThought: `我是猎人，随时准备好开枪顺位。目前第一顺位枪口瞄准 ${suspectName}，白天先通过发言测试他的反应。`,
        publicSpeech: `${opener}${pressureLine}这轮听下来，${suspectName} 发言漏洞百出、刻意带节奏，我的焦点放在 ${suspectName} 身上！`,
        targetId: suspectId,
        decision: 'SPEAK',
      };
    }

    // VILLAGER
    const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
    const suspectId = ranked[0]?.[0] ?? validTargetIds[0] ?? null;
    const suspectName = suspectId ? formatName(view, suspectId) : '可疑位';
    const seerList = [...board.seerClaimers.keys()];
    const seerComment =
      seerList.length >= 2
        ? `场上出现 ${seerList.map((id) => `${id}号`).join(' 和 ')} 对跳预言家，我仔细比对了两边的逻辑连贯性，`
        : seerList.length === 1
          ? `目前只有 ${formatName(view, seerList[0])} 起跳报信息，暂时可作为参考基准，`
          : '目前预言家信息还不算明朗，只能先靠发言状态抓破绽，';

    return {
      innerThought: `作为村民，我需要保持独立思考。综合目前发言与票型线索，${suspectName} 的可疑度最高，今天打算投他。`,
      publicSpeech: `${opener}我是闭眼好人村民。${seerComment}综合前后表水细节，我认为 ${suspectName} 的视角非常奇怪，像在替狼队友打掩护，这轮我准备投票给 ${suspectName}。`,
      targetId: suspectId,
      decision: 'SPEAK',
    };
  }

  _handleDayVote(view, validTargetIds, board, opener) {
    if (view.self.role === ROLES.WEREWOLF) {
      const plan = this._pickWolfRolePlan(view);
      const nonWolf = validTargetIds.filter(
        (id) => id !== view.self.id && !plan.teammateIds.has(id)
      );
      let targetId =
        nonWolf.find((id) => board.seerClaimers.has(id)) ??
        nonWolf.sort((a, b) => (board.mentions.get(b) || 0) - (board.mentions.get(a) || 0))[0] ??
        validTargetIds[0];

      // Occasional strategic bussing only if a teammate is overwhelmed by accusations
      if (!targetId) {
        targetId = validTargetIds[0];
      }
      const targetName = formatName(view, targetId);
      return {
        innerThought: `必须把白天放逐票集中到好人 ${targetName} 身上，保护狼队轮次。`,
        publicSpeech: `${opener}我把票投给 ${targetName}，他的逻辑最站不住脚。`,
        targetId,
        decision: 'VOTE',
      };
    }

    const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
    const targetId = ranked[0]?.[0] ?? validTargetIds[0];
    const targetName = formatName(view, targetId);

    return {
      innerThought: `复盘全场发言与验人信息，${targetName} 嫌疑最大，这一票必须投出去。`,
      publicSpeech: `${opener}我坚持投票放逐 ${targetName}。`,
      targetId,
      decision: 'VOTE',
    };
  }

  _handleLastWords(view, validTargetIds, board, opener) {
    const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
    let targetId = ranked[0]?.[0] ?? validTargetIds[0] ?? null;

    if (view.self.role === ROLES.WEREWOLF) {
      const plan = this._pickWolfRolePlan(view);
      const nonWolf = validTargetIds.filter((id) => !plan.teammateIds.has(id));
      targetId = nonWolf[0] ?? targetId;
      const targetName = targetId ? formatName(view, targetId) : '场上好人';
      return {
        innerThought: `虽然我出局了，但临走前再搅一次局，把怀疑引到 ${targetName} 身上帮队友争取轮次！`,
        publicSpeech: `${opener}好人这波真的投错人了！我走之前再提醒一次，重点盯着 ${targetName}，别等狼人控票了才后悔！`,
        targetId,
        decision: 'LAST_WORDS',
      };
    }

    const targetName = targetId ? formatName(view, targetId) : '可疑位';
    const roleHint =
      view.self.role === ROLES.SEER
        ? '我真的是真预言家，请好人一定沿着我的查验逻辑走下去'
        : view.self.role === ROLES.WITCH
          ? '我是女巫，该做的事我都尽力做了，剩下交给神民稳住票型'
          : '我是实打实的好人牌，今天出我确实亏了轮次';

    return {
      innerThought: `遗憾出局，必须把最有价值的狼坑推断留给存活的好人队友。`,
      publicSpeech: `${opener}${roleHint}！我临走前最怀疑的就是 ${targetName}，请大家下一轮重点围绕他查票型！`,
      targetId,
      decision: 'LAST_WORDS',
    };
  }

  _handleHunterShoot(view, validTargetIds, board) {
    const ranked = this._scoreSuspectsForGood(view, validTargetIds, board);
    const targetId = ranked[0]?.[0] ?? validTargetIds[0] ?? null;
    if (!targetId) {
      return {
        innerThought: '场上已无合适开枪目标，选择压枪不出。',
        publicSpeech: '我是猎人，但我决定不开枪，把局势留给好人判断。',
        targetId: null,
        decision: 'SKIP',
      };
    }
    const targetName = formatName(view, targetId);
    return {
      innerThought: `临死触发猎人技能！综合全场发言、验人和站边矛盾，${targetName} 最像狼人，开枪带走绝不手软！`,
      publicSpeech: `亮牌！我是猎人！临走之前，这颗子弹送给 ${targetName}，跟我一起下场吧！`,
      targetId,
      decision: 'SHOOT',
    };
  }
}

module.exports = {
  MockBrain,
  analyzePublicBoard,
};
