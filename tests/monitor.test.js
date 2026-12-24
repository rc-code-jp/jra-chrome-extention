const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 満席のページで、監視のタイマーと拡張機能の再読み込みを個別に進める。
async function monitorPage() {
  const eventId = "202611130000009039";
  const messages = [];
  const listeners = {};
  let timer;
  let elapsed = 0;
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
    Date: { now: () => elapsed },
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
    get elapsed() { return elapsed; },
    async tick() {
      const { callback, delay } = timer;
      timer = null;
      elapsed += delay;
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

test("満席なら監視開始から5秒後に更新の許可を受けて一度だけ再読み込みする", async () => {
  const page = await monitorPage();
  await page.tick();
  assert.equal(page.reloads, 0);
  await page.tick();
  assert.deepEqual(page.messages, ["ready", "wait", "reload"]);
  assert.equal(page.elapsed, 5_000);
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
