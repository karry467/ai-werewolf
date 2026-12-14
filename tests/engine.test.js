'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const { loadConfig } = require('../src/config');
const {
  CAMPS,
  ROLES,
  DEATH_CAUSES,
  createPlayers,
  checkVictory,
} = require('../src/game/roles');
const { GameEngine } = require('../src/game/engine');
const { GameLogger } = require('../src/game/logger');
const { BailianClient, extractJsonObject } = require('../src/ai/bailianClient');
const { MockBrain } = require('../src/ai/mockBrain');
const { createWerewolfServer } = require('../src/server');

function makeTempLogsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ai-werewolf-test-'));
}

function makeSeededRng(seed = 42) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test('1. Initializes all 5 roles accurately and evaluates all victory conditions', () => {
  const players = createPlayers({ rng: makeSeededRng(7) });
  assert.equal(players.length, 9);

  const counts = players.reduce((acc, p) => {
    acc[p.role] = (acc[p.role] || 0) + 1;
    return acc;
  }, {});

  assert.equal(counts[ROLES.WEREWOLF], 3);
  assert.equal(counts[ROLES.VILLAGER], 3);
  assert.equal(counts[ROLES.SEER], 1);
  assert.equal(counts[ROLES.WITCH], 1);
  assert.equal(counts[ROLES.HUNTER], 1);

  // Only Werewolves know fellow wolves
  for (const p of players) {
    if (p.role === ROLES.WEREWOLF) {
      assert.equal(p.privateMemory.wolfTeammates.length, 2);
    } else {
      assert.equal(p.privateMemory.wolfTeammates.length, 0);
    }
  }

  // Initial state has no winner
  assert.equal(checkVictory(players), null);

  // Eliminate all wolves -> GOOD wins
  const goodWinBoard = players.map((p) => ({ ...p, alive: p.role !== ROLES.WEREWOLF }));
  assert.equal(checkVictory(goodWinBoard).winner, CAMPS.GOOD);

  // Eliminate all villagers (屠民) -> WOLF wins
  const slayVillagers = players.map((p) => ({ ...p, alive: p.role !== ROLES.VILLAGER }));
  assert.equal(checkVictory(slayVillagers).winner, CAMPS.WOLF);

  // Eliminate all gods (屠神) -> WOLF wins
  const slayGods = players.map((p) => ({
    ...p,
    alive: ![ROLES.SEER, ROLES.WITCH, ROLES.HUNTER].includes(p.role),
  }));
  assert.equal(checkVictory(slayGods).winner, CAMPS.WOLF);
});

test('2. Full end-to-end game completes with valid winner, inner thoughts, wolf chat, and persisted replay JSON', async () => {
  const logsDir = makeTempLogsDir();
  try {
    const config = loadConfig({ appMode: 'mock', baseDelayMs: 0, logsDir });
    const aiClient = new BailianClient(config, { rng: makeSeededRng(101) });
    const engine = new GameEngine({ config, aiClient, rng: makeSeededRng(101) });

    const seenTypes = new Set();
    let innerThoughtCount = 0;
    let wolfChatCount = 0;
    let publicSpeechCount = 0;

    engine.on('event', (evt) => {
      seenTypes.add(evt.type);
      if (evt.type === 'INNER_THOUGHT') {
        innerThoughtCount += 1;
        assert.ok(typeof evt.payload.thought === 'string' && evt.payload.thought.length > 0);
      }
      if (evt.type === 'WOLF_CHAT') wolfChatCount += 1;
      if (evt.type === 'PUBLIC_SPEECH') publicSpeechCount += 1;
    });

    const summary = await engine.start();
    assert.ok(summary, 'Engine should return a summary');
    assert.ok([CAMPS.GOOD, CAMPS.WOLF].includes(summary.winner));
    assert.equal(summary.players.length, 9);
    assert.ok(summary.mvp && summary.mvp.playerId >= 1);
    assert.ok(innerThoughtCount > 0, 'INNER_THOUGHT events must be emitted');
    assert.ok(wolfChatCount > 0, 'WOLF_CHAT events must be emitted');
    assert.ok(publicSpeechCount > 0, 'PUBLIC_SPEECH events must be emitted');
    assert.ok(seenTypes.has('PHASE_CHANGE'));
    assert.ok(seenTypes.has('GAME_SUMMARY'));

    // Verify replay persisted on disk and reloadable
    assert.ok(engine.lastSavedPath && fs.existsSync(engine.lastSavedPath));
    const list = GameLogger.listReplays(logsDir);
    assert.equal(list.length, 1);
    assert.equal(list[0].gameId, summary.gameId);

    const loaded = GameLogger.loadReplay(logsDir, summary.gameId);
    assert.equal(loaded.gameId, summary.gameId);
    assert.equal(loaded.summary.winner, summary.winner);
    assert.ok(Array.isArray(loaded.events) && loaded.events.length > 0);
  } finally {
    fs.rmSync(logsDir, { recursive: true, force: true });
  }
});

test('3. Role mechanics: Seer check, Witch antidote save, Hunter shoots on wolf kill, silenced on witch poison', async () => {
  // Deterministic board:
  // #1..#3 WEREWOLF, #4 SEER, #5 WITCH, #6 HUNTER, #7..#9 VILLAGER
  const fixedDeck = [
    ROLES.WEREWOLF,
    ROLES.WEREWOLF,
    ROLES.WEREWOLF,
    ROLES.SEER,
    ROLES.WITCH,
    ROLES.HUNTER,
    ROLES.VILLAGER,
    ROLES.VILLAGER,
    ROLES.VILLAGER,
  ];

  // Scenario A: Night 1 wolves attack #6 (Hunter), Witch saves #6 -> peaceful night;
  // Night 2 wolves attack #6 (Hunter) again, Witch passes -> #6 dies & shoots #1 (Wolf)!
  {
    const logsDir = makeTempLogsDir();
    try {
      const config = loadConfig({ appMode: 'mock', baseDelayMs: 0, logsDir, maxRounds: 4 });
      const fallbackBrain = new MockBrain(makeSeededRng(12));

      const scriptedAi = {
        isLiveMode: false,
        activeModelLabel: 'scripted-test',
        async decide(view, actionType, options) {
          if (actionType === 'WOLF_CHAT' || actionType === 'WOLF_KILL') {
            const t = options.validTargetIds.includes(6) ? 6 : options.validTargetIds[0];
            return {
              innerThought: '锁定6号目标',
              publicSpeech: '刀6号',
              targetId: t,
              decision: 'KILL',
              source: 'mock',
              model: 'scripted-test',
            };
          }
          if (actionType === 'SEER_CHECK') {
            const t = options.validTargetIds.includes(1) ? 1 : options.validTargetIds[0];
            return {
              innerThought: '验1号',
              publicSpeech: '',
              targetId: t,
              decision: 'CHECK',
              source: 'mock',
              model: 'scripted-test',
            };
          }
          if (actionType === 'WITCH_ACTION') {
            if (view.round === 1 && options.validDecisions.includes('SAVE')) {
              return {
                innerThought: '首夜开解药救6号',
                publicSpeech: '',
                targetId: options.tonightAttackedId,
                decision: 'SAVE',
                source: 'mock',
                model: 'scripted-test',
              };
            }
            return {
              innerThought: '保留毒药',
              publicSpeech: '',
              targetId: null,
              decision: 'PASS',
              source: 'mock',
              model: 'scripted-test',
            };
          }
          if (actionType === 'HUNTER_SHOOT') {
            const t = options.validTargetIds.includes(1) ? 1 : options.validTargetIds[0];
            return {
              innerThought: '带走1号狼人',
              publicSpeech: '我是猎人，开枪带走1号！',
              targetId: t,
              decision: 'SHOOT',
              source: 'mock',
              model: 'scripted-test',
            };
          }
          if (actionType === 'DAY_VOTE') {
            // Day 1 vote out #7 (Villager) so #6 Hunter lives to Night 2!
            const t = options.validTargetIds.includes(7) ? 7 : options.validTargetIds[0];
            return {
              innerThought: '先投7号',
              publicSpeech: '投7号',
              targetId: t,
              decision: 'VOTE',
              source: 'mock',
              model: 'scripted-test',
            };
          }
          const fb = fallbackBrain.decide(view, actionType, options);
          return { ...fb, source: 'mock', model: 'scripted-test' };
        },
      };

      const engine = new GameEngine({ config, aiClient: scriptedAi, roleDeck: fixedDeck });
      const deathEvents = [];
      engine.on('DEATH_EVENT', (evt) => deathEvents.push(evt.payload));

      const summary = await engine.start();
      assert.ok(summary);

      // Seer #4 must have recorded checking #1 as wolf
      const seer = engine.players.find((p) => p.id === 4);
      assert.ok(
        seer.privateMemory.seerChecks.some((c) => c.targetId === 1 && c.isWolf === true),
        'Seer must record #1 as wolf'
      );

      // Witch #5 must have used antidote on #6 on round 1
      const witch = engine.players.find((p) => p.id === 5);
      assert.equal(witch.privateMemory.witchAntidoteUsed, true);
      assert.deepEqual(witch.privateMemory.witchSavedTargets, [6]);

      // Hunter #6 died on round 2 to WOLF_KILL and shot #1 (HUNTER_SHOT)
      const hunterDeath = deathEvents.find((d) => d.playerId === 6);
      assert.ok(hunterDeath, 'Hunter should die on Night 2');
      assert.equal(hunterDeath.secretCause, DEATH_CAUSES.WOLF_KILL);

      const shotDeath = deathEvents.find((d) => d.secretCause === DEATH_CAUSES.HUNTER_SHOT);
      assert.ok(shotDeath, 'Hunter must trigger HUNTER_SHOT when killed by wolf');
      assert.equal(shotDeath.playerId, 1);
    } finally {
      fs.rmSync(logsDir, { recursive: true, force: true });
    }
  }

  // Scenario B: Hunter poisoned by Witch -> Hunter MUST NOT shoot!
  {
    const logsDir = makeTempLogsDir();
    try {
      const config = loadConfig({ appMode: 'mock', baseDelayMs: 0, logsDir, maxRounds: 3 });
      const fallbackBrain = new MockBrain(makeSeededRng(13));
      let hunterAskedToShoot = false;

      const scriptedAi = {
        isLiveMode: false,
        activeModelLabel: 'scripted-poison-test',
        async decide(view, actionType, options) {
          if (actionType === 'WOLF_CHAT' || actionType === 'WOLF_KILL') {
            const t = options.validTargetIds.includes(7) ? 7 : options.validTargetIds[0];
            return {
              innerThought: '刀7号',
              publicSpeech: '刀7号',
              targetId: t,
              decision: 'KILL',
              source: 'mock',
              model: 'scripted-poison-test',
            };
          }
          if (actionType === 'WITCH_ACTION' && view.round === 1 && options.validDecisions.includes('POISON')) {
            return {
              innerThought: '测试毒杀6号猎人',
              publicSpeech: '',
              targetId: 6,
              decision: 'POISON',
              source: 'mock',
              model: 'scripted-poison-test',
            };
          }
          if (actionType === 'HUNTER_SHOOT') {
            hunterAskedToShoot = true;
          }
          const fb = fallbackBrain.decide(view, actionType, options);
          return { ...fb, source: 'mock', model: 'scripted-poison-test' };
        },
      };

      const engine = new GameEngine({ config, aiClient: scriptedAi, roleDeck: fixedDeck });
      const deathEvents = [];
      engine.on('DEATH_EVENT', (evt) => deathEvents.push(evt.payload));

      await engine.start();

      const hunterDeath = deathEvents.find((d) => d.playerId === 6);
      assert.ok(hunterDeath, 'Hunter should die from poison');
      assert.equal(hunterDeath.secretCause, DEATH_CAUSES.WITCH_POISON);
      assert.equal(hunterAskedToShoot, false, 'Poisoned Hunter must NOT be allowed to shoot');
    } finally {
      fs.rmSync(logsDir, { recursive: true, force: true });
    }
  }
});

test('4. Strict privacy isolation: non-wolves never receive wolf chat or other hidden roles in prompts', async () => {
  const logsDir = makeTempLogsDir();
  const CANARY = 'WOLF_SECRET_CANARY_9981';

  try {
    const config = loadConfig({ appMode: 'mock', baseDelayMs: 0, logsDir });
    const innerBrain = new MockBrain(makeSeededRng(55));

    // Wrap mockBrain so every WOLF_CHAT contains CANARY
    const canaryBrain = {
      decide(view, actionType, options) {
        const res = innerBrain.decide(view, actionType, options);
        if (actionType === 'WOLF_CHAT') {
          return {
            ...res,
            publicSpeech: `${res.publicSpeech} [${CANARY}]`,
          };
        }
        return res;
      },
    };

    const aiClient = new BailianClient(config, { mockBrain: canaryBrain });

    let goodPromptsChecked = 0;
    let wolfPromptsChecked = 0;

    const engine = new GameEngine({
      config,
      aiClient,
      rng: makeSeededRng(55),
      onPromptBuilt: ({ view, systemPrompt, userPrompt }) => {
        if (view.self.role === ROLES.WEREWOLF) {
          wolfPromptsChecked += 1;
          assert.ok(Array.isArray(view.wolfChat), 'Werewolf view must include wolfChat');
        } else {
          goodPromptsChecked += 1;
          assert.equal(view.wolfChat, undefined, 'Non-wolf view must NOT expose wolfChat');
          assert.equal(
            userPrompt.includes(CANARY),
            false,
            `Non-wolf (${view.self.role}) userPrompt leaked wolf chat canary!`
          );
          assert.equal(
            systemPrompt.includes(CANARY),
            false,
            `Non-wolf (${view.self.role}) systemPrompt leaked wolf chat canary!`
          );
          // Verify no player entry in view.players contains role or camp fields
          for (const p of view.players) {
            assert.equal('role' in p, false, 'view.players must not expose role');
            assert.equal('camp' in p, false, 'view.players must not expose camp');
          }
        }
      },
    });

    await engine.start();
    assert.ok(goodPromptsChecked > 0, 'Must have audited good-role prompts');
    assert.ok(wolfPromptsChecked > 0, 'Must have audited wolf-role prompts');
  } finally {
    fs.rmSync(logsDir, { recursive: true, force: true });
  }
});

test('5. BailianClient parses structured JSON, calls DashScope live API, and falls back gracefully on error', async () => {
  // JSON extraction robustness
  assert.deepEqual(extractJsonObject('{"targetId": 3, "decision": "KILL"}'), {
    targetId: 3,
    decision: 'KILL',
  });
  assert.deepEqual(
    extractJsonObject('思考完毕：\n```json\n{"innerThought":"a","publicSpeech":"b","targetId":2,"decision":"SPEAK"}\n```'),
    { innerThought: 'a', publicSpeech: 'b', targetId: 2, decision: 'SPEAK' }
  );

  // Live API call test via mocked fetch
  const liveConfig = loadConfig({
    appMode: 'live',
    dashscopeApiKey: 'sk-test-valid-key',
    dashscopeModel: 'qwen-plus',
    aiMaxRetries: 1,
  });

  let calledUrl = '';
  let calledAuth = '';
  const liveClient = new BailianClient(liveConfig, {
    fetchImpl: async (url, init) => {
      calledUrl = url;
      calledAuth = init.headers.Authorization;
      return {
        ok: true,
        async json() {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    innerThought: '来自百炼接口的真实内心推理',
                    publicSpeech: '大家好，我是通过阿里云百炼驱动的发言。',
                    targetId: 4,
                    decision: 'SPEAK',
                  }),
                },
              },
            ],
          };
        },
      };
    },
  });

  const sampleView = {
    gameId: 'test',
    round: 1,
    phase: 'DAY_DISCUSS',
    phaseLabel: '白天公开讨论',
    self: {
      id: 1,
      seat: 1,
      name: '林深',
      displayName: '1号 林深',
      persona: '冷静逻辑师',
      personaDesc: '逻辑严谨',
      styleTag: 'logic',
      role: ROLES.VILLAGER,
      roleName: '村民',
      camp: CAMPS.GOOD,
      alive: true,
    },
    players: createPlayers({ rng: makeSeededRng(1) }).map((p) => ({
      id: p.id,
      seat: p.seat,
      name: p.name,
      displayName: p.displayName,
      persona: p.persona,
      alive: true,
      publicStatus: '存活',
    })),
    publicEvents: [],
    privateNotes: {},
  };

  const liveRes = await liveClient.decide(sampleView, 'DAY_SPEECH', {
    validTargetIds: [2, 3, 4, 5],
  });
  assert.ok(calledUrl.endsWith('/chat/completions'));
  assert.equal(calledAuth, 'Bearer sk-test-valid-key');
  assert.equal(liveRes.source, 'dashscope');
  assert.equal(liveRes.targetId, 4);

  // Fallback test when DashScope fails
  const failingClient = new BailianClient(liveConfig, {
    fetchImpl: async () => {
      throw new Error('Simulated network failure');
    },
  });
  const fbRes = await failingClient.decide(sampleView, 'DAY_SPEECH', {
    validTargetIds: [2, 3, 4],
  });
  assert.equal(fbRes.source, 'fallback');
  assert.ok(fbRes.innerThought.length > 0);
  assert.ok(fbRes.publicSpeech.length > 0);
});

test('6. Live HTTP + WebSocket server integration test', async () => {
  const logsDir = makeTempLogsDir();
  const srv = createWerewolfServer({
    config: {
      appMode: 'mock',
      baseDelayMs: 0,
      logsDir,
      host: '127.0.0.1',
      port: 0,
    },
    rng: makeSeededRng(2026),
  });

  try {
    const { host, port } = await srv.listen(0, '127.0.0.1');
    const baseUrl = `http://${host}:${port}`;

    // Verify HTTP health and static index
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.mode, 'mock');

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('AI 狼人杀'));

    // Connect WebSocket client and run a full fast match
    const ws = new WebSocket(`ws://${host}:${port}`);
    const received = [];

    const summaryPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for GAME_SUMMARY')), 15000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        received.push(msg);
        if (msg.type === 'GAME_SUMMARY') {
          clearTimeout(timer);
          resolve(msg.payload);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    await new Promise((resolve) => ws.once('open', resolve));
    ws.send(JSON.stringify({ type: 'START_GAME', payload: { speed: 4 } }));

    const summary = await summaryPromise;
    assert.ok([CAMPS.GOOD, CAMPS.WOLF].includes(summary.winner));

    const eventTypes = new Set(received.map((m) => m.type));
    assert.ok(eventTypes.has('GAME_STATE'), 'Must receive GAME_STATE');
    assert.ok(eventTypes.has('PHASE_CHANGE'), 'Must receive PHASE_CHANGE');
    assert.ok(eventTypes.has('WOLF_CHAT'), 'Must receive WOLF_CHAT');
    assert.ok(eventTypes.has('INNER_THOUGHT'), 'Must receive INNER_THOUGHT');
    assert.ok(eventTypes.has('PUBLIC_SPEECH'), 'Must receive PUBLIC_SPEECH');
    assert.ok(eventTypes.has('GAME_SUMMARY'), 'Must receive GAME_SUMMARY');

    // Verify LOAD_REPLAY command over WebSocket
    const replayPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for REPLAY_DATA')), 5000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'REPLAY_DATA') {
          clearTimeout(timer);
          resolve(msg.payload);
        }
      });
    });

    ws.send(JSON.stringify({ type: 'LOAD_REPLAY', payload: { gameId: summary.gameId } }));
    const replayData = await replayPromise;
    assert.equal(replayData.gameId, summary.gameId);
    assert.equal(replayData.summary.winner, summary.winner);

    ws.close();
    await new Promise((resolve) => ws.once('close', resolve));
  } finally {
    await srv.close();
    fs.rmSync(logsDir, { recursive: true, force: true });
  }
});
