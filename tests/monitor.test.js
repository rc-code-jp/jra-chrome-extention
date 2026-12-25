const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 満席のページで、監視のタイマーと拡張機能の再読み込みを個別に進める。
async function monitorPage(startAt = 0, { resume = true } = {}) {
  const eventId = "202611130000009039";
  const state = { eventId, id: "watch", token: "token" };
  const messages = [];
  const listeners = {};
  let timer;
  let now = startAt;
  let reloads = 0;
  let inspections = 0;
  const runtime = {
    id: "test",
    onMessage: { addListener(handler) { listeners.message = handler; } },
    sendMessage({ type }) {
      messages.push(type);
      if (type === "ready") return Promise.resolve(resume
        ? { ok: true, watch: { ...state, phase: "checking" } }
        : { ok: true });
      return Promise.resolve({ ok: true });
    }
  };
  const window = { addEventListener() {} };
  window.top = window;
  const context = vm.createContext({
    window,
    chrome: { runtime },
    document: {
      readyState: "complete", querySelectorAll: () => [],
      addEventListener(type, handler) { listeners[type] = handler; }
    },
    location: {
      href: `https://jra-tickets.jp/EventDetail.aspx?event=${eventId}`,
      reload() { reloads++; }
    },
    performance: { getEntriesByType: () => [{ type: resume ? "reload" : "navigate" }] },
    MutationObserver: class { observe() {} },
    requestAnimationFrame() {},
    ticketAlert: { isTarget: () => false },
    seatAmount: { userAction() {} },
    inspectJraSale() { inspections++; return { wait: "満席" }; },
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
    command(type) {
      let response;
      listeners.message({ type, ...state, phase: "starting" }, {}, result => { response = result; });
      return response;
    },
    get reloads() { return reloads; },
    get inspections() { return inspections; },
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
    clickEntry() {
      const button = {
        innerText: "受付中", href: `https://jra-tickets.jp/SeatKindSelect.aspx?event=${eventId}&reception=0920`,
        matches: () => true, getAttribute: () => "onClickLink()"
      };
      const event = { isTrusted: true, target: { closest: () => button } };
      listeners.pointerdown(event);
      listeners.click(event);
    },
    assertStopped() {
      assert.equal(timer, null);
      assert.equal(reloads, 0);
    }
  };
}

test("監視開始時は古い画面を判定せず、05秒を待たずに一度だけ更新する", async () => {
  const page = await monitorPage(32_456, { resume: false });
  assert.equal(page.command("start").ok, true);
  assert.equal(page.command("start").ok, false);
  await new Promise(setImmediate);
  assert.deepEqual(page.messages, ["ready", "reload"]);
  assert.equal(page.inspections, 0);
  assert.equal(page.now, 32_456);
  assert.equal(page.reloads, 1);
});

test("開始時の更新許可を待っている間に停止したら再読み込みしない", async () => {
  const page = await monitorPage(0, { resume: false });
  page.command("start");
  page.command("cancel");
  await new Promise(setImmediate);
  assert.equal(page.inspections, 0);
  page.assertStopped();
});

test("受付の手動クリックを一度だけ報告し、その後の自動更新を中止する", async () => {
  const page = await monitorPage();
  await page.tick();
  page.clickEntry();
  assert.deepEqual(page.messages, ["ready", "wait", "manual"]);
  page.assertStopped();
});

test("満席なら端末の時計で次の05秒または10秒に更新の許可を受けて一度だけ再読み込みする", async () => {
  for (const [startAt, expected] of [
    [0, 5_000],
    [4_100, 5_000],
    [5_000, 10_000],
    [5_001, 10_000],
    [9_100, 10_000],
    [10_000, 65_000],
    [10_001, 65_000],
    [32_456, 65_000],
    [66_200, 70_000],
    [3_599_900, 3_605_000]
  ]) {
    const page = await monitorPage(startAt);
    assert.equal(page.reloads, 0);
    await page.tick();
    assert.equal(page.inspections, 1);
    assert.equal(page.reloads, 0);
    await page.tick();
    assert.deepEqual(page.messages, ["ready", "wait", "reload"]);
    assert.equal(page.now, expected);
    assert.equal(page.reloads, 1);
  }
});

test("初回の画面確認が05秒台か10秒台に終われば、その秒のうちに更新する", async () => {
  for (const startAt of [4_900, 9_900]) {
    const page = await monitorPage(startAt);
    await page.tick();
    const checkedAt = page.now;
    await page.tick();
    assert.equal(page.now, checkedAt);
    assert.equal(page.reloads, 1);
  }
});

test("初回の画面確認が05秒台を過ぎたら同じ分の10秒、10秒台も過ぎたら翌分の05秒に更新する", async () => {
  for (const [checkedAt, expected] of [
    [6_000, 10_000],
    [10_500, 10_500],
    [11_000, 65_000]
  ]) {
    const page = await monitorPage(4_000);
    await page.tick(checkedAt - 4_800);
    assert.equal(page.reloads, 0);
    await page.tick();
    assert.equal(page.now, expected);
    assert.equal(page.reloads, 1);
  }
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
