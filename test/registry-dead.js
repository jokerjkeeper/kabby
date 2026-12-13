/**
 * Session 秒退測試（需 node-pty，不需 daemon）：
 *   - 找不到執行檔 → registry.create 直接丟錯（不 spawn 一個會無聲退出的程序）
 *   - 程序一啟動就退出 → session 仍保留在 registry（alive=false、有 exit code），
 *     之後才 attach 的 client 也拿得到最後輸出 + exit 訊息
 *   - destroy 立即移除
 *
 * 跑法：node test/registry-dead.js
 */
const assert = require('assert');
const registry = require('../src/registry');

// 假 WebSocket：只收 send 的訊息
function fakeWs() {
  return { OPEN: 1, readyState: 1, sent: [], send(payload) { this.sent.push(JSON.parse(payload)); } };
}

function waitFor(predicate, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timeout'));
      setTimeout(tick, 50);
    };
    tick();
  });
}

async function run() {
  // 1. 找不到執行檔 → 直接報錯，訊息含設定方式
  assert.throws(
    () => registry.create({ name: 't-missing', cmd: 'no-such-tool-xyz-kabby', args: [] }),
    (err) => /找不到執行檔/.test(err.message) && /KABBY_CLAUDE_CMD/.test(err.message),
  );
  assert.strictEqual(registry.getByName('t-missing'), null, '失敗的 session 不該留在 registry');
  console.log('  ✓ 找不到執行檔 → create 直接丟錯');

  // 2. 秒退：印一行就以 code 3 結束
  const session = registry.create({
    name: 't-dead',
    cmd: process.execPath,
    args: ['-e', "process.stdout.write('BOOM-ERROR'); process.exit(3)"],
  });
  await waitFor(() => !session.alive);
  assert.strictEqual(registry.get(session.id), session, '結束後仍保留在 registry');
  assert.strictEqual(session.exitCode, 3);
  assert.ok(registry.list().some((s) => s.id === session.id && s.alive === false), 'list 帶 alive=false');
  console.log('  ✓ 秒退的 session 保留在 registry（alive=false, exitCode=3）');

  // 3. 晚到的 client attach：replay 輸出 + 補送 exit
  const ws = fakeWs();
  session.attach(ws);
  const output = ws.sent.filter((m) => m.type === 'output').map((m) => m.data).join('');
  assert.ok(output.includes('BOOM-ERROR'), 'replay 含最後輸出');
  const exitMsg = ws.sent.find((m) => m.type === 'exit');
  assert.ok(exitMsg && exitMsg.code === 3, 'attach 後收到 exit code');
  console.log('  ✓ 晚到的 attach 拿得到最後輸出與 exit code');

  // 4. 同名：活著的優先；destroy 立即移除
  const live = registry.create({ name: 't-dead', cmd: process.execPath, args: ['-e', 'setTimeout(()=>{}, 30000)'] });
  assert.strictEqual(registry.getByName('t-dead'), live, '同名時回傳活著的');
  assert.strictEqual(registry.destroy(live.id), true);
  assert.strictEqual(registry.destroy(session.id), true);
  assert.strictEqual(registry.get(session.id), null);
  console.log('  ✓ 同名優先活著的；destroy 立即移除');
}

run().then(() => {
  console.log('registry-dead: all PASS');
  process.exit(0);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
