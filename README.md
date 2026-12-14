# 🐺 AI 狼人杀 · 全 AI 角色扮演游戏 (AI Werewolf)

> 基于 **Node.js + WebSocket + 阿里云百炼 API（DashScope OpenAI 兼容模式）** 构建的多智能体社交推理游戏与实时观战系统。  
> 9 位拥有独立性格人设的 AI 玩家自动完成夜间密谈、神职技能博弈、白天公开演讲、投票放逐、遗言与猎人开枪，实时呈现 **白天公开频道 / 狼人内部讨论频道 / AI 内心想法推理链** 及赛后复盘分析报告。

---

## ✨ 核心特性

- **完整 9 人标准局状态机（屠边局）**
  - 覆盖全部五大经典身份：**狼人 ×3**、**村民 ×3**、**预言家 ×1**、**女巫 ×1（解药 + 毒药）**、**猎人 ×1（被刀/被投可开枪，被毒不可开枪）**。
  - 完整阶段流转：`NIGHT_WOLF_CHAT` → `NIGHT_WOLF_KILL` → `NIGHT_SEER` → `NIGHT_WITCH` → `DAY_ANNOUNCE` → `DAY_DISCUSS` → `DAY_VOTE`（含平票复投 + 遗言 + 猎人触发）→ `GAME_OVER`。
- **严格的信息隔离机制**
  - `buildPlayerView()` 为每位智能体裁剪独立视角：好人阵营的 Prompt 绝不会接触到狼人私密聊天记录、狼队友信息或其他玩家的隐藏身份与内心独白。
- **阿里云百炼大模型接入 + 差异化人设 Prompt + 结构化内心想法**
  - 原生调用阿里云百炼 OpenAI 兼容接口（`https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`，默认 `qwen-plus`），强制结构化 JSON 输出 `{ innerThought, publicSpeech, targetId, decision }`。
  - 9 位玩家配备差异化性格人设（如 `冷静逻辑师`、`激进带队派`、`影帝伪装派`、`毒舌质询派`、`悍跳搅局派` 等），发言风格鲜明。
  - 内置高逻辑 **本地状态机 Mock 大脑（`MockBrain`）**：无需 API Key 即可开箱演示完整对局；线上模式遇到网络或限流异常时自动降级兜底，永不卡死。
- **高颜值暗夜圆桌实时观战台 & 复盘引擎**
  - 三频道实时分栏：**📢 白天公开频道** | **🐺 狼人内部讨论频道** | **🧠 AI 内心想法推理链**（支持按座位筛选）。
  - 支持 **👁️ 上帝视角 / 推理模式一键切换**、暂停/继续、0.5x–4x 倍速调节。
  - 自动持久化完整事件流与赛后 **复盘分析报告**（MVP 评选、角色表现点评、关键转折时间线、全员身份结局、轮次票型矩阵），支持历史对局随时回放。

---

## 🏗️ 系统架构

```mermaid
flowchart LR
  subgraph Client["🖥️ 实时观战 Web 前端 (public/)"]
    UI["9人圆桌态势面板<br/>上帝视角切换 / 倍速控制"]
    CH1["📢 白天公开频道"]
    CH2["🐺 狼人内部频道"]
    CH3["🧠 AI 内心推理链"]
    MODAL["🏆 赛后复盘与历史回放"]
  end

  subgraph Server["⚙️ Node.js 实时服务 (src/server.js)"]
    HTTP["HTTP 静态与复盘 API"]
    WS["WebSocket 实时事件总线 (ws)"]
  end

  subgraph Core["🎲 狼人杀引擎与日志 (src/game/)"]
    FSM["有限状态机引擎<br/>engine.js + roles.js"]
    LOG["日志与复盘分析器<br/>logger.js -> logs/*.json"]
  end

  subgraph AI["🧠 多智能体推理层 (src/ai/)"]
    ISO["视角隔离与差异化 Prompt<br/>prompts.js"]
    BAILIAN["阿里云百炼 API 客户端<br/>bailianClient.js (qwen-plus)"]
    MOCK["本地有状态推理引擎<br/>mockBrain.js (离线/降级)"]
  end

  Client <-->|"JSON WebSocket 事件/指令"| WS
  Client -->|"GET /api/replays"| HTTP
  WS <--> FSM
  FSM --> LOG
  FSM --> ISO
  ISO --> BAILIAN
  BAILIAN -.->|"APP_MODE=mock 或异常降级"| MOCK
```

---

## 🎭 角色配置与胜负规则

| 角色 | 数量 | 阵营 | 核心技能与规则 |
| :--- | :---: | :---: | :--- |
| 🐺 狼人 (`WEREWOLF`) | 3 | 狼人阵营 | 夜间进入专属私密频道商议刀口与悍跳/倒钩战术，统一锁定一名击杀目标 |
| 🏡 村民 (`VILLAGER`) | 3 | 好人阵营 | 闭眼好人，依靠白天发言逻辑、金水/银水关系与票型揪出狼人 |
| 🔮 预言家 (`SEER`) | 1 | 好人阵营 | 每晚查验一名存活玩家的阵营（查杀/金水）并写入私密记忆 |
| 🧪 女巫 (`WITCH`) | 1 | 好人阵营 | 拥有解药与毒药各 1 瓶，每晚至多用 1 瓶；首夜允许自救，次夜起不可自救 |
| 🔫 猎人 (`HUNTER`) | 1 | 好人阵营 | 被狼人刀杀或被白天放逐时可开枪带走 1 名存活玩家；若被女巫毒杀则无法开枪 |

**胜负判定（标准屠边 + 控票规则）**：
- **好人阵营胜利**：全部 3 名狼人出局。
- **狼人阵营胜利**：全部平民出局（屠民），或全部神职出局（屠神），或存活狼人数 ≥ 存活好人数。

---

## 🚀 快速开始

### 环境要求
- Node.js `>= 20.0.0`（推荐 Node 22+，内置 `fetch` 与 `node:test`）

### 1. 克隆并安装依赖

```bash
git clone https://github.com/karry467/ai-werewolf.git
cd ai-werewolf
npm install
```

### 2. 模式 A：零配置本地智能体快速体验（Mock 模式）

无需申请任何 API Key，直接启动：

```bash
npm run demo
```

浏览器打开 **http://127.0.0.1:3000**，点击右上角 **「▶ 开始新局」** 即可实时观战。

### 3. 模式 B：接入阿里云百炼大模型（DashScope Live 模式）

复制环境变量模板并填写你的百炼 API Key：

```bash
cp .env.example .env
```

编辑 `.env`：

```env
APP_MODE=live
DASHSCOPE_API_KEY=your_dashscope_api_key_here
DASHSCOPE_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
DASHSCOPE_MODEL=qwen-plus
PORT=3000
```

然后启动服务：

```bash
npm start
```

> 若未配置有效 `DASHSCOPE_API_KEY`，服务会自动回落到 `mock` 模式并在页面顶部状态栏标明当前推理引擎。

---

## 📡 WebSocket 通信协议

### 服务端推送事件（Server → Client）

| 事件类型 `type` | 触发时机 | 关键字段说明 |
| :--- | :--- | :--- |
| `GAME_STATE` | 连接初始化、阶段切换、发言人变更、死亡与控制操作 | 全员状态快照、当前轮次/阶段、活跃发言座位、实时票数、倍速与暂停状态 |
| `PHASE_CHANGE` | 状态机进入新阶段 | `round`, `phase`, `phaseLabel`, `isNight`, `note` |
| `WOLF_CHAT` | `NIGHT_WOLF_CHAT` / `NIGHT_WOLF_KILL` | 狼人私密频道发言、建议刀口、战术标签（仅上帝视角可见） |
| `INNER_THOUGHT` | 任意 AI 玩家每次决策前 | `playerId`, `role`, `actionType`, `thought`, `targetId`, `decision` |
| `PUBLIC_SPEECH` | 天亮公告、白天发言、遗言、猎人宣言 | `playerId`, `displayName`, `persona`, `tag`, `message` |
| `VOTE_RESULT` | 白天放逐投票及平票复投统计 | `votes[]`, `tally`, `eliminatedId`, `isTie`, `summaryText` |
| `DEATH_EVENT` | 玩家因狼刀、毒杀、放逐或中枪出局 | `publicMessage`, `secretCause`, `roleName` |
| `GAME_SUMMARY` | 对局结束 | 完整赛后复盘分析报告（胜负、MVP、时间线、票型矩阵） |
| `REPLAY_LIST` / `REPLAY_DATA` | 请求或更新历史复盘 | `logs/game-*.json` 列表与完整回放数据 |

### 客户端控制指令（Client → Server）

| 指令 `type` | 参数示例 | 作用 |
| :--- | :--- | :--- |
| `START_GAME` | `{ "speed": 1 }` | 启动新一局 9 人 AI 狼人杀 |
| `PAUSE` / `RESUME` | `{}` | 暂停 / 继续当前对局推演 |
| `SET_SPEED` | `{ "speed": 2 }` | 动态调整观战倍速（`0.5x` / `1x` / `2x` / `4x`） |
| `GET_REPLAYS` | `{}` | 获取历史对局复盘列表 |
| `LOAD_REPLAY` | `{ "gameId": "20261214-..." }` | 加载指定历史对局到观战台与复盘弹窗 |

---

## 📁 项目结构

```text
ai-werewolf/
├── public/
│   ├── index.html          # 实时观战台页面结构
│   ├── styles.css          # 暗夜圆桌 UI 与三频道响应式样式
│   └── app.js              # WebSocket 客户端、上帝视角切换与复盘渲染
├── src/
│   ├── config.js           # 轻量 .env 解析与运行配置管理
│   ├── server.js           # HTTP 静态/REST 服务 + WebSocket 实时事件枢纽
│   ├── ai/
│   │   ├── prompts.js      # 角色差异化 Prompt + 严格视角隔离器 buildPlayerView
│   │   ├── bailianClient.js# 阿里云百炼 OpenAI 兼容客户端（JSON 提取/重试/降级）
│   │   └── mockBrain.js    # 有状态本地智能体推理引擎（离线可玩）
│   └── game/
│       ├── roles.js        # 9人标准局角色定义、性格人设与胜负判定
│       ├── engine.js       # 完整狼人杀有限状态机引擎
│       └── logger.js       # 结构化事件记录、赛后复盘分析与日志持久化
├── tests/
│   └── engine.test.js      # 单元测试与端到端 HTTP+WS 集成测试
├── logs/                   # 自动生成的 JSON 复盘日志（已 gitignore）
├── .env.example
├── .gitignore
└── package.json
```

---

## 🧪 运行自动化测试

使用 Node.js 内置测试运行器（零额外测试依赖）：

```bash
npm test
```

测试套件覆盖：
1. 五大角色初始化与全部屠边/人数胜负判定
2. 完整端到端对局推进、内心想法与狼人频道事件校验、复盘 JSON 持久化与回放读取
3. 神职关键机制校验（预言家查验、女巫首夜解药保人、猎人被刀开枪、猎人被毒禁枪）
4. 严格信息隔离校验（利用金丝雀密文验证好人 Prompt 零泄露狼人频道与隐藏身份）
5. 阿里云百炼客户端 JSON 抽取、Live API 请求协议与断网自动降级验证
6. 真实 HTTP + WebSocket 服务器端到端联调测试
