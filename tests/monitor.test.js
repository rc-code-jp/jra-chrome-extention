const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 監視のタイマーと拡張機能の再読み込みを個別に進める。
async function monitorPage(startAt = 0, { resume = true, available = false, covered = false } = {}) {
  const eventId = "202611130000009039";
  const state = { eventId, id: "watch", token: "token" };
  const messages = [];
  const logs = [];
  const listeners = {};
  let clicks = 0;
  let result;
  const button = {
    isConnected: true, scrollIntoView() {}, contains: node => node === button,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }),
    click() { clicks++; now += 50; }
  };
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
      if (type === "found") {
        now += 23;
        listeners.message({ type: "click", ...state, expiresAt: now + 3_000 }, {}, reply => { result = reply; });
      }
      return Promise.resolve({ ok: true });
    }
  };
  const window = { addEventListener() {} };
  window.top = window;
  const context = vm.createContext({
    window,
    console: { info: (...args) => logs.push(args.join(" ")) },
    chrome: { runtime },
    document: {
      readyState: "complete", querySelectorAll: () => [],
      elementsFromPoint: () => covered ? [{}, button] : [button],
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
    inspectJraSale() {
      inspections++;
      return available ? { button, href: "https://jra-tickets.jp/SeatKindSelect.aspx" } : { wait: "満席" };
    },
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback, delay) { timer = { callback, delay }; },
    clearTimeout() { timer = null; }
  });
  for (const file of ["settings.js", "extension-context.js", "policy.js", "page.js", "content.js", "monitor.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  await new Promise(setImmediate);
  return {
    runtime, messages, logs,
    get clicks() { return clicks; },
    get result() { return result; },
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

test("監視開始時は古い画面を判定せず、次の定期更新を待たずに一度だけ更新する", async () => {
  const page = await monitorPage(32_456, { resume: false });
  assert.equal(page.command("start").ok, true);
  assert.equal(page.command("start").ok, false);
  await new Promise(setImmediate);
  assert.deepEqual(page.messages, ["ready", "reload"]);
  assert.equal(page.inspections, 0);
  assert.equal(page.now, 32_456);
  assert.equal(page.reloads, 1);
});

test("更新が遅れたときは実際の再読み込み時刻をミリ秒まで記録する", async () => {
  const page = await monitorPage(new Date(2026, 11, 26, 9, 8, 5).getTime());
  await page.tick();
  assert.deepEqual(page.logs, []);
  await page.tick(42);
  assert.deepEqual(page.logs, ["[JRA 更新] 09:08:10.042 ページを再読み込みします。"]);
});

test("受付の検出とクリック実行を別々の時刻で記録し、ワーカーにも同じ時刻を返す", async () => {
  const start = new Date(2026, 11, 26, 23, 59, 59, 190).getTime();
  const page = await monitorPage(start, { available: true });
  await page.tick();
  assert.equal(page.clicks, 1);
  assert.equal(page.result.foundAt, start + 800);
  assert.equal(page.result.clickedAt, start + 823);
  assert.deepEqual(page.logs, [
    "[JRA 受付] 23:59:59.990 「受付中」を検出しました。",
    "[JRA 受付] 00:00:00.013 「受付中」をクリックしました。"
  ]);
});

test("重なりで受付を押せなかったときは検出時刻だけを記録する", async () => {
  const page = await monitorPage(0, { available: true, covered: true });
  await page.tick();
  assert.equal(page.clicks, 0);
  assert.ok(page.result.error);
  assert.equal(page.logs.length, 1);
  assert.match(page.logs[0], /「受付中」を検出/);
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

test("満席なら毎分00秒・05秒・10秒のうち次の時刻に許可を受けて一度だけ再読み込みする", async () => {
  for (const [startAt, expected] of [
    [0, 5_000],
    [100, 5_000],
    [4_100, 5_000],
    [5_000, 10_000],
    [5_001, 10_000],
    [9_100, 10_000],
    [10_000, 60_000],
    [10_001, 60_000],
    [32_456, 60_000],
    [60_000, 65_000],
    [62_200, 65_000],
    [3_599_000, 3_600_000]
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

test("初回の画面確認が00秒台・05秒台・10秒台に終われば、その秒のうちに更新する", async () => {
  for (const startAt of [59_900, 4_900, 9_900]) {
    const page = await monitorPage(startAt);
    await page.tick();
    const checkedAt = page.now;
    await page.tick();
    assert.equal(page.now, checkedAt);
    assert.equal(page.reloads, 1);
  }
});

test("初回の画面確認中に過ぎた更新時刻を飛ばし、10秒台を過ぎたら翌分の00秒に更新する", async () => {
  for (const [checkedAt, expected] of [
    [1_000, 5_000],
    [6_000, 10_000],
    [10_500, 10_500],
    [11_000, 60_000],
    [60_500, 60_500],
    [61_000, 65_000]
  ]) {
    const page = await monitorPage(0);
    await page.tick(checkedAt - 800);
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
