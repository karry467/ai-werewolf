(() => {
  'use strict';

  const els = {
    wsStatusPill: document.getElementById('wsStatusPill'),
    modePill: document.getElementById('modePill'),
    phasePill: document.getElementById('phasePill'),
    godViewToggle: document.getElementById('godViewToggle'),
    btnStart: document.getElementById('btnStart'),
    btnPause: document.getElementById('btnPause'),
    speedBtns: [...document.querySelectorAll('.speed-btn')],
    replaySelect: document.getElementById('replaySelect'),
    btnSummary: document.getElementById('btnSummary'),
    replayBanner: document.getElementById('replayBanner'),
    replayBannerText: document.getElementById('replayBannerText'),
    btnExitReplay: document.getElementById('btnExitReplay'),
    seatGrid: document.getElementById('seatGrid'),
    aliveSummary: document.getElementById('aliveSummary'),
    campSummary: document.getElementById('campSummary'),
    witchPotionsChip: document.getElementById('witchPotionsChip'),
    liveBanner: document.getElementById('liveBanner'),
    publicFeed: document.getElementById('publicFeed'),
    wolfFeed: document.getElementById('wolfFeed'),
    thoughtFeed: document.getElementById('thoughtFeed'),
    publicCount: document.getElementById('publicCount'),
    wolfCount: document.getElementById('wolfCount'),
    thoughtCount: document.getElementById('thoughtCount'),
    wolfLockMask: document.getElementById('wolfLockMask'),
    thoughtLockMask: document.getElementById('thoughtLockMask'),
    thoughtSeatFilter: document.getElementById('thoughtSeatFilter'),
    mobileTabs: [...document.querySelectorAll('.mobile-tab')],
    channelPanels: [...document.querySelectorAll('.channel-card')],
    summaryModal: document.getElementById('summaryModal'),
    summarySubMeta: document.getElementById('summarySubMeta'),
    summaryContent: document.getElementById('summaryContent'),
    btnCloseModal: document.getElementById('btnCloseModal'),
  };

  const state = {
    ws: null,
    connected: false,
    godView: true,
    replayMode: false,
    gameState: null,
    summary: null,
    publicItems: [],
    wolfItems: [],
    thoughtItems: [],
    thoughtFilter: 'all',
    replays: [],
    lastGameId: null,
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  }

  function isSecretVisible() {
    if (state.godView || state.replayMode) return true;
    return state.gameState?.phase === 'GAME_OVER' || state.gameState?.status === 'FINISHED';
  }

  function sendCommand(type, payload = {}) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    state.ws.send(JSON.stringify({ type, payload }));
  }

  function clearFeeds() {
    state.publicItems = [];
    state.wolfItems = [];
    state.thoughtItems = [];
    renderAllFeeds();
  }

  function updateSecretMasks() {
    const visible = isSecretVisible();
    els.wolfLockMask.classList.toggle('hidden', visible);
    els.thoughtLockMask.classList.toggle('hidden', visible);
  }

  function renderHeader() {
    const gs = state.gameState;
    if (!gs) return;

    const modeLabel =
      gs.mode === 'live'
        ? `⚡ 阿里云百炼 · ${gs.model}`
        : `🧪 本地智能体 Mock · ${gs.model}`;
    els.modePill.textContent = modeLabel;

    const roundPrefix = gs.round > 0 ? `第 ${gs.round} 天 · ` : '';
    els.phasePill.textContent = `${gs.phaseIcon || '🎲'} ${roundPrefix}${gs.phaseLabel || gs.phase}`;
    els.phasePill.classList.toggle('night', Boolean(gs.isNight));

    const running = gs.status === 'RUNNING' || gs.status === 'PAUSED';
    els.btnPause.disabled = !running || state.replayMode;
    els.btnPause.textContent = gs.paused ? '▶ 继续' : '⏸ 暂停';

    els.speedBtns.forEach((btn) => {
      const sp = Number(btn.dataset.speed);
      btn.classList.toggle('active', Math.abs(sp - Number(gs.speed || 1)) < 0.01);
    });

    els.btnSummary.disabled = !state.summary;
    els.replayBanner.classList.toggle('hidden', !state.replayMode);
  }

  function renderSeats() {
    const gs = state.gameState;
    const players = gs?.players || [];
    const showSecrets = isSecretVisible();

    if (players.length === 0) {
      els.seatGrid.innerHTML = '';
      els.aliveSummary.textContent = '等待开局';
      els.campSummary.textContent = '9人标准局';
      els.witchPotionsChip.textContent = '🧪 解药✓ 毒药✓';
      return;
    }

    const alive = players.filter((p) => p.alive);
    const aliveWolves = alive.filter((p) => p.camp === 'WOLF').length;
    const aliveGoods = alive.filter((p) => p.camp === 'GOOD').length;

    els.aliveSummary.textContent = `存活 ${alive.length}/${players.length}`;
    els.campSummary.textContent = showSecrets
      ? `好人 ${aliveGoods} · 狼人 ${aliveWolves}`
      : '阵营已隐藏（推理模式）';

    if (gs.witchPotions && showSecrets) {
      const a = gs.witchPotions.antidoteAvailable ? '解药✓' : '解药✗';
      const p = gs.witchPotions.poisonAvailable ? '毒药✓' : '毒药✗';
      els.witchPotionsChip.textContent = `🧪 ${a} ${p}`;
    } else {
      els.witchPotionsChip.textContent = '🧪 药水保密';
    }

    const tally = gs.voteTally || {};

    els.seatGrid.innerHTML = players
      .map((p) => {
        const isSpeaking = gs.activeSpeakerId === p.id;
        const votes = tally[p.id] || 0;
        const roleHtml = showSecrets
          ? `<div class="role-chip role-${escapeHtml(p.role)}">${escapeHtml(p.roleBadge)} ${escapeHtml(p.roleName)}</div>`
          : `<div class="role-chip">❓ 未知身份</div>`;

        let statusText = '存活';
        if (!p.alive) {
          if (showSecrets) {
            statusText = `第${p.deathRound || '?'}天 · ${p.deathCauseLabel || '出局'}`;
          } else if (p.deathCause === 'EXILED') {
            statusText = `第${p.deathRound || '?'}天 · 被放逐`;
          } else if (p.deathCause === 'HUNTER_SHOT') {
            statusText = `第${p.deathRound || '?'}天 · 中枪出局`;
          } else {
            statusText = `第${p.deathRound || '?'}夜 · 出局`;
          }
        }

        const classes = ['seat-card'];
        if (isSpeaking) classes.push('speaking');
        if (!p.alive) classes.push('dead');
        if (showSecrets && p.camp === 'WOLF') classes.push('camp-wolf-visible');

        return `
          <div class="${classes.join(' ')}">
            <div class="seat-top">
              <span class="seat-badge">#${p.seat}</span>
              ${votes > 0 ? `<span class="seat-vote-pill">⚖️ ${votes}票</span>` : ''}
            </div>
            <div class="seat-identity">
              <div class="avatar" style="background:${escapeHtml(p.avatarColor || '#475569')}">
                ${escapeHtml(p.name.slice(0, 1))}
              </div>
              <div style="min-width:0">
                <div class="seat-name">${escapeHtml(p.name)}</div>
                <div class="seat-persona" title="${escapeHtml(p.personaDesc || '')}">${escapeHtml(p.persona)}</div>
              </div>
            </div>
            ${roleHtml}
            <div class="seat-status">
              <span>${escapeHtml(statusText)}</span>
              ${isSpeaking ? '<span class="speaking-dot">● 行动中</span>' : ''}
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderPublicItem(item) {
    const showSecrets = isSecretVisible();
    const { type, payload, timestamp } = item;

    if (type === 'DEATH_EVENT') {
      const secretNote = showSecrets
        ? ` <span class="msg-tag msg-tag-crimson">${escapeHtml(payload.roleBadge || '')} ${escapeHtml(payload.roleName || '')} · ${escapeHtml(payload.secretCauseLabel || '')}</span>`
        : '';
      return `
        <div class="msg-card msg-death">
          <div class="msg-head">
            <div class="msg-author">💀 淘汰公告 ${secretNote}</div>
            <span class="msg-meta">第${payload.round || '?'}天 · ${formatTime(timestamp)}</span>
          </div>
          <div class="msg-text">${escapeHtml(payload.publicMessage)}</div>
        </div>
      `;
    }

    if (type === 'VOTE_RESULT') {
      const tallyEntries = Object.entries(payload.tally || {}).sort((a, b) => b[1] - a[1]);
      const maxVotes = Math.max(1, ...tallyEntries.map(([, c]) => Number(c)));
      const barsHtml = tallyEntries
        .map(([tid, cnt]) => {
          const pct = Math.round((Number(cnt) / maxVotes) * 100);
          return `
            <div class="vote-row">
              <span class="vote-target">${escapeHtml(tid)}号座位</span>
              <div class="vote-bar-track"><div class="vote-bar-fill" style="width:${pct}%"></div></div>
              <span class="vote-count">${cnt} 票</span>
            </div>
          `;
        })
        .join('');

      const chipsHtml = (payload.votes || [])
        .map((v) => `<span class="vote-chip">${escapeHtml(v.voterId)}号 → ${escapeHtml(v.targetId)}号</span>`)
        .join('');

      return `
        <div class="msg-card vote-card">
          <div class="msg-head">
            <div class="msg-author">⚖️ ${payload.isRevote ? '平票复投结果' : '放逐投票统计'}</div>
            <span class="msg-meta">第${payload.round || '?'}天 · ${formatTime(timestamp)}</span>
          </div>
          <div class="msg-text">${escapeHtml(payload.summaryText)}</div>
          <div class="vote-bars">${barsHtml}</div>
          <div class="vote-details">${chipsHtml}</div>
        </div>
      `;
    }

    // PUBLIC_SPEECH
    if (payload.isSystem) {
      return `
        <div class="msg-card msg-system">
          <div class="msg-head">
            <div class="msg-author">📣 系统播报</div>
            <span class="msg-meta">第${payload.round || '?'}天 · ${formatTime(timestamp)}</span>
          </div>
          <div class="msg-text">${escapeHtml(payload.message)}</div>
        </div>
      `;
    }

    const specialTag =
      payload.tag === 'LAST_WORDS'
        ? '<span class="msg-tag msg-tag-gold">遗言</span>'
        : payload.tag === 'HUNTER_SHOT'
          ? '<span class="msg-tag msg-tag-crimson">🔫 猎人开枪</span>'
          : '';
    const roleChip =
      showSecrets && payload.roleName
        ? `<span class="msg-tag">${escapeHtml(payload.roleBadge || '')} ${escapeHtml(payload.roleName)}</span>`
        : '';

    return `
      <div class="msg-card">
        <div class="msg-head">
          <div class="msg-author">
            <span>${escapeHtml(payload.displayName)}</span>
            <span class="msg-tag">${escapeHtml(payload.persona || '')}</span>
            ${roleChip}
            ${specialTag}
          </div>
          <span class="msg-meta">第${payload.round || '?'}天 · ${formatTime(timestamp)}</span>
        </div>
        <div class="msg-text">${escapeHtml(payload.message)}</div>
      </div>
    `;
  }

  function renderWolfItem(item) {
    const { payload, timestamp } = item;
    if (payload.isSystem) {
      return `
        <div class="msg-card msg-death">
          <div class="msg-head">
            <div class="msg-author">🗡️ 狼队指令</div>
            <span class="msg-meta">第${payload.round || '?'}夜 · ${formatTime(timestamp)}</span>
          </div>
          <div class="msg-text">${escapeHtml(payload.message)}</div>
        </div>
      `;
    }
    const targetTag = payload.suggestedTargetId
      ? `<span class="msg-tag msg-tag-crimson">建议刀 ${payload.suggestedTargetId}号</span>`
      : '';
    const tacticTag = payload.tactic
      ? `<span class="msg-tag">${escapeHtml(payload.tactic)}</span>`
      : '';

    return `
      <div class="msg-card msg-wolf">
        <div class="msg-head">
          <div class="msg-author">
            <span>🐺 ${escapeHtml(payload.displayName)}</span>
            ${targetTag}
            ${tacticTag}
          </div>
          <span class="msg-meta">第${payload.round || '?'}夜 · ${formatTime(timestamp)}</span>
        </div>
        <div class="msg-text">${escapeHtml(payload.message)}</div>
      </div>
    `;
  }

  function renderThoughtItem(item) {
    const { payload, timestamp } = item;
    const actionLabels = {
      WOLF_CHAT: '狼人密谈',
      WOLF_KILL: '锁定刀口',
      SEER_CHECK: '预言家查验',
      WITCH_ACTION: '女巫用药',
      DAY_SPEECH: '白天发言',
      DAY_VOTE: '投票抉择',
      LAST_WORDS: '出局遗言',
      HUNTER_SHOOT: '猎人开枪',
    };
    const actionName = actionLabels[payload.actionType] || payload.actionType || '思考';
    const targetTag = payload.targetId
      ? `<span class="msg-tag msg-tag-violet">目标 ${payload.targetId}号</span>`
      : '';

    return `
      <div class="msg-card msg-thought">
        <div class="msg-head">
          <div class="msg-author">
            <span>${escapeHtml(payload.roleBadge || '🧠')} ${escapeHtml(payload.displayName)}</span>
            <span class="msg-tag">${escapeHtml(payload.roleName || '')}</span>
            <span class="msg-tag msg-tag-violet">${escapeHtml(actionName)}</span>
            ${targetTag}
          </div>
          <span class="msg-meta">第${payload.round || '?'}天 · ${formatTime(timestamp)}</span>
        </div>
        <div class="msg-text">${escapeHtml(payload.thought)}</div>
      </div>
    `;
  }

  function scrollToBottom(el) {
    el.scrollTop = el.scrollHeight;
  }

  function renderAllFeeds() {
    els.publicCount.textContent = String(state.publicItems.length);
    els.wolfCount.textContent = String(state.wolfItems.length);

    if (state.publicItems.length === 0) {
      els.publicFeed.innerHTML = '<div class="empty-state">等待开局，天亮后将在此直播全场公开交锋。</div>';
    } else {
      els.publicFeed.innerHTML = state.publicItems.map(renderPublicItem).join('');
      scrollToBottom(els.publicFeed);
    }

    if (state.wolfItems.length === 0) {
      els.wolfFeed.innerHTML = '<div class="empty-state">入夜后，狼人团队将在此密谈战术并锁定刀口。</div>';
    } else {
      els.wolfFeed.innerHTML = state.wolfItems.map(renderWolfItem).join('');
      scrollToBottom(els.wolfFeed);
    }

    const filteredThoughts =
      state.thoughtFilter === 'all'
        ? state.thoughtItems
        : state.thoughtItems.filter((it) => String(it.payload.playerId) === String(state.thoughtFilter));

    els.thoughtCount.textContent = String(filteredThoughts.length);
    if (filteredThoughts.length === 0) {
      els.thoughtFeed.innerHTML = '<div class="empty-state">暂无匹配的 AI 内心想法记录。</div>';
    } else {
      els.thoughtFeed.innerHTML = filteredThoughts.map(renderThoughtItem).join('');
      scrollToBottom(els.thoughtFeed);
    }
  }

  function renderReplayDropdown() {
    const options = [
      `<option value="">📼 历史复盘（${state.replays.length}场）</option>`,
      ...state.replays.map((r) => {
        const tag = r.winner === 'GOOD' ? '好人胜' : r.winner === 'WOLF' ? '狼人胜' : '完结';
        return `<option value="${escapeHtml(r.gameId)}">${escapeHtml(r.gameId)} · ${tag} (${r.totalRounds}天)</option>`;
      }),
    ];
    els.replaySelect.innerHTML = options.join('');
  }

  function renderSummaryModal(summary) {
    if (!summary) return;
    const isGoodWin = summary.winner === 'GOOD';
    const secs = Math.max(1, Math.round((summary.durationMs || 0) / 1000));
    els.summarySubMeta.textContent = `对局编号：${summary.gameId} · 共 ${summary.totalRounds} 天 · 耗时 ${secs}s · 引擎：${summary.mode === 'live' ? '阿里云百炼' : '本地 Mock'} (${summary.model})`;

    const mvpHtml = summary.mvp
      ? `
        <div class="mvp-card">
          <strong>🏅 本场 MVP：${escapeHtml(summary.mvp.roleBadge)} ${escapeHtml(summary.mvp.displayName)}（${escapeHtml(summary.mvp.roleName)} · ${escapeHtml(summary.mvp.persona)}）</strong>
          <div style="font-size:12px;color:#fde68a;margin-top:4px;">评语：${escapeHtml(summary.mvp.reason)}</div>
        </div>
      `
      : '';

    const reviewsHtml = (summary.roleReviews || [])
      .map(
        (r) => `
          <div class="review-box">
            <strong>${escapeHtml(r.title)}</strong>
            <div style="color:#cbd5e1">${escapeHtml(r.comment)}</div>
          </div>
        `
      )
      .join('');

    const playerRows = (summary.players || [])
      .map(
        (p) => `
          <tr>
            <td>#${p.seat} ${escapeHtml(p.name)}</td>
            <td>${escapeHtml(p.persona)}</td>
            <td><span class="role-chip role-${escapeHtml(p.role)}">${escapeHtml(p.roleBadge)} ${escapeHtml(p.roleName)}</span></td>
            <td>${p.alive ? '✅ 存活' : `第${p.deathRound}天 · ${escapeHtml(p.deathCauseLabel)}`}</td>
            <td>${p.speeches} 次</td>
            <td>${p.accurateVotes} 次</td>
          </tr>
        `
      )
      .join('');

    const timelineHtml = (summary.timeline || []).length
      ? summary.timeline
          .map(
            (m) => `
              <div class="timeline-item">
                <strong>[第${m.round}天] ${escapeHtml(m.title)}</strong>
                <div style="color:#94a3b8;margin-top:2px;">${escapeHtml(m.detail)}</div>
              </div>
            `
          )
          .join('')
      : '<div style="color:#94a3b8;font-size:12px;">暂无特殊转折点记录。</div>';

    const voteRows = (summary.voteMatrix || []).length
      ? summary.voteMatrix
          .map((vr) => {
            const detail = (vr.votes || [])
              .map((v) => `${v.voterId}→${v.targetId}`)
              .join('，');
            const out = vr.isTie ? '平票无人出局' : `放逐 ${vr.eliminatedId}号`;
            return `
              <tr>
                <td>第${vr.round}天${vr.isRevote ? ' (复投)' : ''}</td>
                <td>${escapeHtml(out)}</td>
                <td>${escapeHtml(detail)}</td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="3" style="color:#94a3b8">本局未进入放逐投票环节</td></tr>';

    els.summaryContent.innerHTML = `
      <div class="summary-hero ${isGoodWin ? 'good' : 'wolf'}">
        <div>
          <h3 style="font-size:20px;">${isGoodWin ? '🛡️ 好人阵营胜利' : '🐺 狼人阵营胜利'}</h3>
          <p style="font-size:13px;color:#e2e8f0;margin-top:4px;">${escapeHtml(summary.winReason)}</p>
        </div>
        <div style="font-size:12px;color:#cbd5e1;text-align:right;">
          <div>公开演说：${summary.stats?.publicSpeeches || 0} 条</div>
          <div>狼人密谈：${summary.stats?.wolfChats || 0} 条</div>
          <div>内心推理：${summary.stats?.innerThoughts || 0} 条</div>
        </div>
      </div>

      ${mvpHtml}

      <div class="summary-section">
        <h3>🎭 阵营与核心角色复盘</h3>
        <div class="review-grid">${reviewsHtml}</div>
      </div>

      <div class="summary-section">
        <h3>🪪 全员真实身份与结局</h3>
        <table class="summary-table">
          <thead>
            <tr>
              <th>玩家</th>
              <th>人设</th>
              <th>真实身份</th>
              <th>最终结局</th>
              <th>发言</th>
              <th>有效投票</th>
            </tr>
          </thead>
          <tbody>${playerRows}</tbody>
        </table>
      </div>

      <div class="summary-section">
        <h3>📌 关键转折时间线</h3>
        <div class="timeline-list">${timelineHtml}</div>
      </div>

      <div class="summary-section">
        <h3>⚖️ 轮次票型矩阵</h3>
        <table class="summary-table">
          <thead>
            <tr>
              <th>轮次</th>
              <th>结果</th>
              <th>投票明细（投票人→目标）</th>
            </tr>
          </thead>
          <tbody>${voteRows}</tbody>
        </table>
      </div>
    `;
  }

  function openSummaryModal() {
    if (!state.summary) return;
    renderSummaryModal(state.summary);
    els.summaryModal.classList.remove('hidden');
  }

  function handleEnvelope(msg) {
    if (!msg || !msg.type) return;

    // Ignore live stream events while inspecting a historical replay (except REPLAY_LIST / REPLAY_DATA)
    if (state.replayMode && msg.type !== 'REPLAY_LIST' && msg.type !== 'REPLAY_DATA') {
      return;
    }

    switch (msg.type) {
      case 'GAME_STATE': {
        const nextState = msg.payload;
        if (nextState.gameId && nextState.gameId !== state.lastGameId) {
          state.lastGameId = nextState.gameId;
          state.summary = null;
          clearFeeds();
        }
        state.gameState = nextState;
        renderHeader();
        renderSeats();
        updateSecretMasks();
        break;
      }

      case 'PHASE_CHANGE': {
        const p = msg.payload || {};
        els.liveBanner.textContent = `${p.phaseIcon || '🎲'} [第 ${p.round || 0} 天 · ${p.phaseLabel || p.phase}] ${p.note || ''}`;
        break;
      }

      case 'PUBLIC_SPEECH':
      case 'DEATH_EVENT':
      case 'VOTE_RESULT': {
        state.publicItems.push(msg);
        renderAllFeeds();
        break;
      }

      case 'WOLF_CHAT': {
        state.wolfItems.push(msg);
        renderAllFeeds();
        break;
      }

      case 'INNER_THOUGHT': {
        state.thoughtItems.push(msg);
        renderAllFeeds();
        break;
      }

      case 'GAME_SUMMARY': {
        state.summary = msg.payload;
        renderHeader();
        renderSeats();
        updateSecretMasks();
        renderAllFeeds();
        els.liveBanner.textContent = `🏆 对局结束：${msg.payload.winnerLabel}！点击右上角「📊 复盘报告」查看完整分析。`;
        openSummaryModal();
        break;
      }

      case 'REPLAY_LIST': {
        state.replays = msg.payload?.replays || [];
        renderReplayDropdown();
        break;
      }

      case 'REPLAY_DATA': {
        loadReplayIntoView(msg.payload);
        break;
      }

      case 'ERROR': {
        els.liveBanner.textContent = `⚠️ ${msg.payload?.message || '发生错误'}`;
        break;
      }
    }
  }

  function loadReplayIntoView(replay) {
    if (!replay || !replay.summary) return;
    state.replayMode = true;
    state.summary = replay.summary;
    state.publicItems = [];
    state.wolfItems = [];
    state.thoughtItems = [];

    for (const evt of replay.events || []) {
      if (evt.type === 'PUBLIC_SPEECH' || evt.type === 'DEATH_EVENT' || evt.type === 'VOTE_RESULT') {
        state.publicItems.push(evt);
      } else if (evt.type === 'WOLF_CHAT') {
        state.wolfItems.push(evt);
      } else if (evt.type === 'INNER_THOUGHT') {
        state.thoughtItems.push(evt);
      }
    }

    state.gameState = {
      gameId: replay.gameId,
      status: 'FINISHED',
      round: replay.summary.totalRounds,
      phase: 'GAME_OVER',
      phaseLabel: '历史复盘',
      phaseIcon: '📼',
      isNight: false,
      speed: 1,
      paused: false,
      mode: replay.summary.mode,
      model: replay.summary.model,
      activeSpeakerId: null,
      voteTally: {},
      players: (replay.summary.players || []).map((p) => ({
        ...p,
        avatarColor: p.avatarColor || '#4f46e5',
      })),
    };

    els.replayBannerText.textContent = `📼 正在查看历史对局复盘：${replay.gameId}（${replay.summary.winnerLabel}）`;
    renderHeader();
    renderSeats();
    updateSecretMasks();
    renderAllFeeds();
    openSummaryModal();
  }

  function connectWebSocket() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}`);
    state.ws = ws;

    ws.addEventListener('open', () => {
      state.connected = true;
      els.wsStatusPill.textContent = '● 实时已连接';
      els.wsStatusPill.className = 'pill pill-online';
    });

    ws.addEventListener('message', (event) => {
      try {
        const parsed = JSON.parse(event.data);
        handleEnvelope(parsed);
      } catch {
        // Ignore malformed frame
      }
    });

    ws.addEventListener('close', () => {
      state.connected = false;
      els.wsStatusPill.textContent = '● 连接断开，重连中...';
      els.wsStatusPill.className = 'pill pill-offline';
      setTimeout(connectWebSocket, 1800);
    });
  }

  // Event bindings
  els.godViewToggle.addEventListener('change', () => {
    state.godView = els.godViewToggle.checked;
    renderSeats();
    updateSecretMasks();
    renderAllFeeds();
  });

  els.btnStart.addEventListener('click', () => {
    state.replayMode = false;
    state.summary = null;
    els.replaySelect.value = '';
    els.summaryModal.classList.add('hidden');
    clearFeeds();
    sendCommand('START_GAME');
  });

  els.btnPause.addEventListener('click', () => {
    if (!state.gameState) return;
    if (state.gameState.paused) {
      sendCommand('RESUME');
    } else {
      sendCommand('PAUSE');
    }
  });

  els.speedBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const speed = Number(btn.dataset.speed);
      sendCommand('SET_SPEED', { speed });
    });
  });

  els.replaySelect.addEventListener('change', () => {
    const gameId = els.replaySelect.value;
    if (!gameId) return;
    sendCommand('LOAD_REPLAY', { gameId });
  });

  els.btnExitReplay.addEventListener('click', () => {
    state.replayMode = false;
    els.replaySelect.value = '';
    window.location.reload();
  });

  els.btnSummary.addEventListener('click', openSummaryModal);
  els.btnCloseModal.addEventListener('click', () => {
    els.summaryModal.classList.add('hidden');
  });
  els.summaryModal.addEventListener('click', (e) => {
    if (e.target === els.summaryModal) {
      els.summaryModal.classList.add('hidden');
    }
  });

  els.thoughtSeatFilter.addEventListener('change', () => {
    state.thoughtFilter = els.thoughtSeatFilter.value;
    renderAllFeeds();
  });

  els.mobileTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.channel;
      els.mobileTabs.forEach((t) => t.classList.toggle('active', t === tab));
      els.channelPanels.forEach((p) =>
        p.classList.toggle('active-mobile', p.dataset.channelPanel === target)
      );
    });
  });

  connectWebSocket();
})();
