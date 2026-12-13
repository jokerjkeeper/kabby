const pty = require('node-pty');
const { randomUUID } = require('crypto');
const { EventEmitter } = require('events');
const RingBuffer = require('./ring-buffer');
const sensitive = require('./sensitive');
const { createInputFilter } = require('./input-filter');
const providers = require('./providers');

const INPUT_MATCHER_TTL = 3000; // 敏感詞 matcher 快取（避免每個 keystroke 都讀檔）

// PTY 尺寸上下限。client 建 session 時會帶上量好的 cols/rows（見 public/app.js
// newSessionDims），讓 cc 第一幀就用正確寬度畫 TUI；沒帶或帶了不合理的值才吃預設。
const COLS_MIN = 20, COLS_MAX = 500;
const ROWS_MIN = 5, ROWS_MAX = 200;

// 從某個 cc 裡啟動 daemon（例如在 cc 的 Bash 跑 npm start）時，會繼承那個 cc 的「本 session 專屬」
// 環境標記；PTY 裡的 cc 會因此把自己當成子 session（例如 CLAUDE_CODE_CHILD_SESSION → 不寫對話存檔，
// 對話記錄/對話視圖就讀不到）。kabby 開的是獨立的頂層 cc → 這些標記一律不往下傳。
const PARENT_SESSION_ENV = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(CHILD_SESSION|SESSION_ID|SESSION_ATTENDED|MESSAGING_SOCKET|MESSAGING_TOKEN|ENTRYPOINT|EXECPATH))$/;
function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!PARENT_SESSION_ENV.test(k)) env[k] = v;
  return env;
}

function clampDim(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

class Session extends EventEmitter {
  constructor({ name, cwd, cmd, args, cols = 220, rows = 50, profileId = null, provider = 'claude' }) {
    super();
    const providerInfo = providers.getProvider(provider);
    this.id = randomUUID();
    this.name = name;
    this.provider = providerInfo.id;
    this.cwd = cwd || process.cwd();
    this.createdAt = new Date().toISOString();
    cols = clampDim(cols, 220, COLS_MIN, COLS_MAX);
    rows = clampDim(rows, 50, ROWS_MIN, ROWS_MAX);
    this.cols = cols;
    this.rows = rows;
    this.scrollback = new RingBuffer();
    this.clients = new Set();
    this.alive = true;
    this.exitCode = null;
    this.profileId = profileId;

    // D 方案：輸入即時攔截（組行 + 敏感詞比對）。matcher 快取，每 3s 重讀設定。
    this._inputFilter = createInputFilter();
    this._inputMatcher = null;
    this._inputMatcherAt = 0;

    // 執行檔：使用者填的盡量解析成完整路徑；沒填就依 .env → PATH → 常見安裝位置找（claude.exe / claude.cmd 都認）
    const spawnCmd = providers.resolveCmd(this.provider, cmd);
    const spawnArgs = Array.isArray(args) ? args : providers.defaultArgs(this.provider);

    // 若 args 含 provider 的 resume 參數，記下這個歷史 session id 供佔用偵測用
    this.resumeSessionId = providers.extractResumeSessionId(this.provider, spawnArgs);
    this.ccSessionId = null;   // 對話存檔 id 快取（daemon resolveConvoId 定位；/clear 後會換）

    // 找不到執行檔就直接報錯（不然 Linux 上 spawn 會「成功」再無聲退出，畫面只會秒關）
    if (!providers.isLaunchable(spawnCmd)) {
      throw new Error(
        `找不到執行檔 "${cmd || spawnCmd}"。${providers.cmdNotFoundHint(this.provider)}` +
        `（用 nvm 時，全域套件跟著 Node 版本走：換版本後要在新版本下重裝）`
      );
    }

    try {
      this.proc = pty.spawn(spawnCmd, spawnArgs, {
        name: 'xterm-256color',
        cols, rows,
        cwd: this.cwd,
        env: childEnv(),
      });
    } catch (err) {
      const raw = err && err.message ? err.message : String(err);
      throw new Error(
        `無法啟動 "${spawnCmd}"：${raw}。` +
        ` ${providers.cmdNotFoundHint(this.provider)}（args 應在「啟動參數」欄）`
      );
    }

    this.proc.onData((data) => {
      this.scrollback.append(data);
      this._broadcast({ type: 'output', data });
    });

    this.proc.onExit(({ exitCode, signal }) => {
      this.alive = false;
      this.exitCode = exitCode;
      this.exitSignal = signal ?? null;
      this._broadcast({ type: 'exit', code: exitCode, signal });
      this.emit('exit', { exitCode, signal });
    });
  }

  attach(ws) {
    this.clients.add(ws);
    if (ws.readyState === ws.OPEN) {
      // 先告知目前 PTY 尺寸（訪客端要固定 resize 成這個大小才能正確渲染），再 replay scrollback
      ws.send(JSON.stringify({ type: 'termsize', cols: this.cols, rows: this.rows }));
      const replay = this.scrollback.dump();
      if (replay) ws.send(JSON.stringify({ type: 'output', data: replay }));
      // 已結束的 session（registry 保留一段時間）：replay 完補送 exit，讓 client 看到最後輸出與 exit code
      if (!this.alive) ws.send(JSON.stringify({ type: 'exit', code: this.exitCode, signal: this.exitSignal ?? null }));
    }
  }

  detach(ws) {
    this.clients.delete(ws);
  }

  // 取（快取的）輸入攔截 matcher；blockInput 關閉時回 null
  _getInputMatcher() {
    const now = Date.now();
    if (now - this._inputMatcherAt > INPUT_MATCHER_TTL) {
      const cfg = sensitive.load();
      this._inputMatcher = cfg.blockInput ? sensitive.buildMatcher(cfg) : null;
      this._inputMatcherAt = now;
    }
    return this._inputMatcher;
  }

  // 回傳 { ok, blocked:[...] }。攔截命中時不送進 cc，並廣播 blocked 給 clients。
  write(data) {
    if (!this.alive) return { ok: false, blocked: [] };
    const matcher = this._getInputMatcher();
    if (!matcher) {
      this.proc.write(data);
      return { ok: true, blocked: [] };
    }
    const { forward, blockedWords } = this._inputFilter.feed(data, matcher);
    if (forward) this.proc.write(forward);
    if (blockedWords.length) {
      this._broadcast({ type: 'blocked', words: blockedWords, ts: new Date().toISOString() });
      return { ok: false, blocked: blockedWords };
    }
    return { ok: true, blocked: [] };
  }

  resize(cols, rows) {
    if (!this.alive) return;
    cols = clampDim(cols, this.cols, COLS_MIN, COLS_MAX);
    rows = clampDim(rows, this.rows, ROWS_MIN, ROWS_MAX);
    if (cols === this.cols && rows === this.rows) return;   // 尺寸沒變就別戳 PTY（避免 cc 無謂重繪）
    this.cols = cols;
    this.rows = rows;
    try { this.proc.resize(cols, rows); } catch {}
    // 通知所有 client 新尺寸（訪客端跟著 resize 自己的 xterm；host 端忽略此訊息）
    this._broadcast({ type: 'termsize', cols, rows });
  }

  kill() {
    if (!this.alive) return;
    try { this.proc.kill(); } catch {}
    this.alive = false;
  }

  toJSON() {
    return {
      id: this.id,
      name: this.name,
      cwd: this.cwd,
      createdAt: this.createdAt,
      cols: this.cols,
      rows: this.rows,
      clientCount: this.clients.size,
      alive: this.alive,
      exitCode: this.exitCode,
      profileId: this.profileId,
      provider: this.provider,
      resumeSessionId: this.resumeSessionId,
      // 對話存檔 id：resume 帶入的，或對話視圖/記錄定位到的（含 /clear 後換的新檔）
      ccSessionId: this.provider === 'claude' ? (this.ccSessionId || this.resumeSessionId || null) : null,
    };
  }

  _broadcast(msg) {
    const payload = JSON.stringify(msg);
    for (const ws of this.clients) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
    }
  }
}

module.exports = Session;
