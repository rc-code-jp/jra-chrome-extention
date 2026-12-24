const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 満席のページで、監視のタイマーと拡張機能の再読み込みを個別に進める。
async function monitorPage(startAt = 0) {
  const eventId = "202611130000009039";
  const messages = [];
  const listeners = {};
  let timer;
  let now = startAt;
  let reloads = 0;
  const runtime = {
    id: "test",
    onMessage: { addListener() {} },
    sendMessage({ type }) {
      messages.push(type);
      if (type === "ready") return Promise.resolve({ manual: true, watch: { eventId, token: "token" } });
      return Promise.resolve({ ok: true });
    }
  };
  const window = { addEventListener() {} };
  window.top = window;
  const context = vm.createContext({
    window,
    chrome: { runtime, storage: { onChanged: { addListener() {} } } },
    document: {
      readyState: "complete", querySelectorAll: () => [],
      addEventListener(type, handler) { listeners[type] = handler; }
    },
    location: {
      href: `https://jra-tickets.jp/EventDetail.aspx?event=${eventId}`,
      reload() { reloads++; }
    },
    performance: { getEntriesByType: () => [{ type: "reload" }] },
    MutationObserver: class { observe() {} },
    ticketAlert: { isTarget: () => false },
    seatAmount: { userAction() {} },
    inspectJraSale: () => ({ wait: "満席" }),
    Date: { now: () => now },
    setTimeout(callback, delay) { timer = { callback, delay }; },
    clearTimeout() { timer = null; }
  });
  for (const file of ["settings.js", "policy.js", "page.js", "content.js", "monitor.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  await new Promise(setImmediate);
  return {
    runtime, messages,
    get reloads() { return reloads; },
    get now() { return now; },
    async tick(lateBy = 0) {
      const { callback, delay } = timer;
      timer = null;
      now += delay + lateBy;
      await callback();
    },
    logout() {
      listeners.click({ isTrusted: true, target: { closest: () => ({ innerText: "ログアウト" }) } });
    },
    assertStopped() {
      assert.equal(timer, null);
      assert.equal(reloads, 0);
    }
  };
}

test("満席なら端末の時計で次の05秒に更新の許可を受けて一度だけ再読み込みする", async () => {
  for (const [startAt, expected] of [
    [0, 5_000],
    [4_100, 5_000],
    [5_000, 65_000],
    [5_001, 65_000],
    [32_456, 65_000],
    [66_200, 125_000],
    [3_599_900, 3_605_000]
  ]) {
    const page = await monitorPage(startAt);
    await page.tick();
    assert.equal(page.reloads, 0);
    await page.tick();
    assert.deepEqual(page.messages, ["ready", "wait", "reload"]);
    assert.equal(page.now, expected);
    assert.equal(page.reloads, 1);
  }
});

test("初回の画面確認が05秒台に終われば、その秒のうちに更新する", async () => {
  const page = await monitorPage(4_900);
  await page.tick();
  const checkedAt = page.now;
  await page.tick();
  assert.equal(page.now, checkedAt);
  assert.equal(Math.floor(page.now / 1_000), 5);
  assert.equal(page.reloads, 1);
});

test("初回の画面確認が遅れて05秒台を過ぎたら翌分の05秒まで待つ", async () => {
  const page = await monitorPage(4_000);
  await page.tick(2_000);
  assert.equal(page.reloads, 0);
  await page.tick();
  assert.equal(page.now, 65_000);
  assert.equal(page.reloads, 1);
});

test("監視の待機中に拡張が無効になったら、更新も停止報告も送らない", async () => {
  for (const get of [
    () => undefined,
    () => { throw new Error("Extension context invalidated."); }
  ]) {
    const page = await monitorPage();
    await page.tick();
    Object.defineProperty(page.runtime, "id", { get });
    await page.tick();
    page.logout();
    assert.deepEqual(page.messages, ["ready", "wait"]);
    page.assertStopped();
  }
});

test("監視報告の送信時に拡張が無効になっても、例外を残さず再送しない", async () => {
  for (const fail of [
    () => { throw new Error("Extension context invalidated."); },
    () => Promise.reject(new Error("Extension context invalidated."))
  ]) {
    const page = await monitorPage();
    page.runtime.sendMessage = ({ type }) => {
      page.messages.push(type);
      return fail();
    };
    await page.tick();
    page.logout();
    assert.deepEqual(page.messages, ["ready", "wait"]);
    page.assertStopped();
  }
});

test("通常の通信エラーは監視停止を報告し、報告が失敗しても例外を残さない", async () => {
  const page = await monitorPage();
  page.runtime.sendMessage = ({ type }) => {
    page.messages.push(type);
    throw new Error("通信失敗");
  };
  await page.tick();
  assert.deepEqual(page.messages, ["ready", "wait", "error"]);
  page.assertStopped();
});
