const Session = require('./session');
const providers = require('./providers');

// PTY 結束後保留 session 物件多久（毫秒）。秒退的 session（例：執行檔參數錯、claude 拒絕啟動）
// 在 client 的 WebSocket 連上前就結束了；若立刻刪掉，attach 只會拿到 404，錯誤訊息全部遺失。
// 保留期間仍可 attach：replay 最後輸出 + exit code；列表顯示為已結束（dead）。
const DEAD_SESSION_TTL_MS = 60 * 1000;

class Registry {
  constructor() {
    this.sessions = new Map(); // id → Session
  }

  create(opts) {
    if (opts.name) {
      for (const s of this.sessions.values()) {
        if (s.name === opts.name && s.alive) {
          throw new Error(`session name already in use: ${opts.name}`);
        }
      }
    }
    const session = new Session(opts);
    this.sessions.set(session.id, session);
    session.on('exit', () => {
      // PTY 死掉後保留一段時間（讓 client 看到最後輸出與 exit code），到期才移除
      session._reapTimer = setTimeout(() => {
        if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
      }, DEAD_SESSION_TTL_MS);
      if (session._reapTimer.unref) session._reapTimer.unref();
    });
    return session;
  }

  get(id) {
    return this.sessions.get(id) || null;
  }

  // 同名時優先回傳還活著的（已結束的同名 session 可能還在保留期內）
  getByName(name) {
    let dead = null;
    for (const s of this.sessions.values()) {
      if (s.name !== name) continue;
      if (s.alive) return s;
      dead = dead || s;
    }
    return dead;
  }

  list() {
    return Array.from(this.sessions.values()).map((s) => s.toJSON());
  }

  // 哪些 provider 歷史 session id 正被運行中的 PTY 佔用
  busyResumeSessionIds(provider) {
    const id = providers.normalizeProvider(provider);
    const ids = new Set();
    for (const s of this.sessions.values()) {
      if (s.alive && s.provider === id && s.resumeSessionId) ids.add(s.resumeSessionId);
    }
    return ids;
  }

  // 舊名保留：目前僅代表 Claude Code 的 resume 佔用集合
  busyCcSessionIds() {
    return this.busyResumeSessionIds('claude');
  }

  destroy(id) {
    const session = this.sessions.get(id);
    if (!session) return false;
    if (session._reapTimer) clearTimeout(session._reapTimer);
    session.kill();
    this.sessions.delete(id);
    return true;
  }
}

module.exports = new Registry();
