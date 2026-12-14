'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { loadConfig } = require('./config');
const { BailianClient } = require('./ai/bailianClient');
const { GameEngine } = require('./game/engine');
const { GameLogger } = require('./game/logger');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
});

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendWs(ws, envelope) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(envelope));
  }
}

function createWerewolfServer(options = {}) {
  const config = loadConfig(options.config || options);
  const aiClient = options.aiClient || new BailianClient(config, { rng: options.rng });
  const engine =
    options.engine ||
    new GameEngine({
      config,
      aiClient,
      rng: options.rng,
      roleDeck: options.roleDeck,
      onPromptBuilt: options.onPromptBuilt,
    });

  let activeRunPromise = null;

  const httpServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    // Health API
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        mode: aiClient.isLiveMode ? 'live' : 'mock',
        model: aiClient.activeModelLabel,
        status: engine.status,
        gameId: engine.gameId,
      });
    }

    // Replays list API
    if (req.method === 'GET' && pathname === '/api/replays') {
      const replays = GameLogger.listReplays(config.logsDir);
      return sendJson(res, 200, { replays });
    }

    // Single replay API
    if (req.method === 'GET' && pathname.startsWith('/api/replays/')) {
      const gameId = pathname.slice('/api/replays/'.length);
      const replay = GameLogger.loadReplay(config.logsDir, gameId);
      if (!replay) {
        return sendJson(res, 404, { error: 'Replay not found' });
      }
      return sendJson(res, 200, replay);
    }

    // Static files from public/
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.resolve(config.publicDir, relPath);
    if (!safePath.startsWith(path.resolve(config.publicDir))) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.stat(safePath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(safePath).pipe(res);
    });
  });

  const wss = new WebSocketServer({ server: httpServer });

  function broadcast(envelope) {
    const serialized = JSON.stringify(envelope);
    for (const client of wss.clients) {
      if (client.readyState === client.OPEN) {
        client.send(serialized);
      }
    }
  }

  // Forward all engine events to connected WebSocket spectators
  const onEngineEvent = (envelope) => {
    broadcast(envelope);
    if (envelope.type === 'GAME_SUMMARY') {
      // Refresh replay lists across clients when a game finishes
      broadcast({
        type: 'REPLAY_LIST',
        timestamp: new Date().toISOString(),
        payload: { replays: GameLogger.listReplays(config.logsDir) },
      });
    }
  };
  engine.on('event', onEngineEvent);

  function startNewGame(params = {}) {
    if (params.speed !== undefined) {
      engine.setSpeed(params.speed);
    }
    activeRunPromise = engine.start().catch((err) => {
      broadcast({
        type: 'ERROR',
        timestamp: new Date().toISOString(),
        payload: { message: err?.message || 'Game execution error' },
      });
    });
    return activeRunPromise;
  }

  wss.on('connection', (ws) => {
    // 1. Send current snapshot
    sendWs(ws, {
      type: 'GAME_STATE',
      timestamp: new Date().toISOString(),
      payload: engine.getSnapshot(),
    });

    // 2. Catch up client with events from current match (if any)
    if (engine.logger && engine.logger.events.length > 0) {
      for (const evt of engine.logger.events) {
        sendWs(ws, {
          type: evt.type,
          round: evt.round,
          phase: evt.phase,
          timestamp: evt.timestamp,
          payload: evt.payload,
        });
      }
      if (engine.summary) {
        sendWs(ws, {
          type: 'GAME_SUMMARY',
          round: engine.round,
          phase: engine.phase,
          timestamp: new Date().toISOString(),
          payload: engine.summary,
        });
      }
    }

    // 3. Send saved replay list
    sendWs(ws, {
      type: 'REPLAY_LIST',
      timestamp: new Date().toISOString(),
      payload: { replays: GameLogger.listReplays(config.logsDir) },
    });

    ws.on('message', (rawData) => {
      let msg;
      try {
        msg = JSON.parse(String(rawData));
      } catch {
        sendWs(ws, {
          type: 'ERROR',
          timestamp: new Date().toISOString(),
          payload: { message: 'Invalid JSON command' },
        });
        return;
      }

      const cmd = String(msg?.type || '').toUpperCase();
      const payload = msg?.payload || {};

      switch (cmd) {
        case 'START_GAME':
          startNewGame(payload);
          break;
        case 'PAUSE':
          engine.pause();
          break;
        case 'RESUME':
          engine.resume();
          break;
        case 'SET_SPEED':
          engine.setSpeed(payload.speed ?? msg.speed);
          break;
        case 'GET_REPLAYS':
          sendWs(ws, {
            type: 'REPLAY_LIST',
            timestamp: new Date().toISOString(),
            payload: { replays: GameLogger.listReplays(config.logsDir) },
          });
          break;
        case 'LOAD_REPLAY': {
          const gameId = payload.gameId ?? msg.gameId;
          const replay = GameLogger.loadReplay(config.logsDir, gameId);
          if (!replay) {
            sendWs(ws, {
              type: 'ERROR',
              timestamp: new Date().toISOString(),
              payload: { message: `未找到对局复盘：${gameId}` },
            });
          } else {
            sendWs(ws, {
              type: 'REPLAY_DATA',
              timestamp: new Date().toISOString(),
              payload: replay,
            });
          }
          break;
        }
        default:
          sendWs(ws, {
            type: 'ERROR',
            timestamp: new Date().toISOString(),
            payload: { message: `Unknown command: ${cmd}` },
          });
      }
    });
  });

  async function listen(port = config.port, host = config.host) {
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.removeListener('error', reject);
        resolve();
      });
    });
    const addr = httpServer.address();
    return {
      host: typeof addr === 'object' && addr ? addr.address : host,
      port: typeof addr === 'object' && addr ? addr.port : port,
    };
  }

  async function close() {
    engine.stop();
    engine.off('event', onEngineEvent);
    if (activeRunPromise) {
      await activeRunPromise.catch(() => {});
    }
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => httpServer.close(() => resolve()));
  }

  return {
    config,
    aiClient,
    engine,
    httpServer,
    wss,
    listen,
    close,
    startNewGame,
  };
}

if (require.main === module) {
  const srv = createWerewolfServer();
  srv
    .listen()
    .then(({ host, port }) => {
      const modeText = srv.aiClient.isLiveMode
        ? `阿里云百炼 API (${srv.config.dashscopeModel})`
        : '本地智能体 Mock 模式 (无需 API Key)';
      console.log('');
      console.log('==========================================================');
      console.log('  🐺 AI 狼人杀 · 全 AI 多智能体角色扮演观战服务已启动');
      console.log(`  🌐 观战地址: http://${host}:${port}`);
      console.log(`  🧠 推理引擎: ${modeText}`);
      console.log('==========================================================');
      console.log('');
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });

  const gracefulExit = async () => {
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);
}

module.exports = {
  createWerewolfServer,
};
