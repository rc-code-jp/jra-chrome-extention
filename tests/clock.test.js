const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const manifest = require("../manifest.json");

// 監視処理が読み込まれる前の、時計だけが動いているページを再現する。
function clockPage() {
  const runtime = { id: "test" };
  const listeners = {};
  const timers = new Set();
  const time = { classList: { toggle(name, value) { time[name] = value; } } };
  const nodes = { time, span: {}, strong: {} };
  const root = { querySelector: selector => nodes[selector] };
  const host = { attachShadow: () => root, remove() { this.isConnected = false; } };
  const listen = (type, handler) => { listeners[type] = handler; };
  const document = {
    addEventListener: listen, createElement: () => host,
    documentElement: { append(node) { node.isConnected = true; } }
  };
  let now = new Date(2026, 11, 26, 9, 59, 59, 800).getTime();
  const context = vm.createContext({
    window: { addEventListener: listen }, document, chrome: { runtime },
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback, delay) {
      const timer = { callback, delay };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); }
  });
  const early = manifest.content_scripts.find(script => script.run_at === "document_start");
  for (const file of early.js) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  return {
    host, root, timers, listeners, document, runtime,
    advance(ms) { now += ms; },
    tick(delay, late = 0) {
      assert.equal(timers.size, 1);
      const [timer] = timers;
      assert.equal(timer.delay, delay);
      timers.delete(timer);
      now += delay + late;
      timer.callback();
    },
    check(expected, highlight = false) {
      assert.ok(host.isConnected);
      assert.equal(nodes.span.textContent + nodes.strong.textContent, expected);
      assert.equal(time.refresh, highlight);
    }
  };
}

test("監視開始前からクリックを遮らずに時計を表示し、遅延後も00秒・05秒・10秒を強調する", () => {
  const page = clockPage();
  assert.match(page.root.innerHTML, /pointer-events: none/);
  page.check("09:59:59");
  page.tick(200);
  page.check("10:00:00", true);
  page.tick(1000, 350);
  page.check("10:00:01");
  page.tick(650);
  page.check("10:00:02");
  page.tick(1000, 2000);
  page.check("10:00:05", true);
  page.tick(1000);
  page.check("10:00:06");
  page.tick(1000, 3000);
  page.check("10:00:10", true);
});

test("タブの再表示や履歴からの復帰時に時計を即座に合わせ、タイマーを重複させない", () => {
  const page = clockPage();
  page.document.hidden = true;
  page.listeners.visibilitychange();
  assert.equal(page.timers.size, 0);
  page.advance(5200);
  page.document.hidden = false;
  page.listeners.visibilitychange();
  page.check("10:00:05", true);
  page.listeners.pagehide();
  assert.equal(page.timers.size, 0);
  page.advance(5200);
  page.listeners.pageshow({ persisted: true });
  page.check("10:00:10", true);
  page.listeners.visibilitychange();
  page.tick(800);
  page.check("10:00:11");
});

test("拡張機能の再読み込み後は古い時計を取り除く", () => {
  const page = clockPage();
  page.runtime.id = undefined;
  page.tick(200);
  assert.equal(page.host.isConnected, false);
  assert.equal(page.timers.size, 0);
});
