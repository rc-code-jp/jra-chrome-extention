const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 監視タイマーと画面の再描画を別々に進め、同じ確認欄への二重操作を検出する。
async function confirmationPage({ manual = false, monitoring = false, opening = false } = {}) {
  const state = { id: "watch", eventId: "202611130000009039", token: "token" };
  const clicks = [];
  const messages = [];
  const listeners = {};
  const timers = new Set();
  let now = 0;
  let observed, frame, target, receive, storageChanged, result;
  const listen = (type, callback) => { (listeners[type] ??= []).push(callback); };
  const emit = (type, event = {}) => {
    for (const callback of listeners[type] ?? []) callback({ type, ...event });
  };
  const window = { addEventListener: listen };
  window.top = window;
  const node = (innerText = "") => ({
    innerText, closest() { return null; }, contains(item) { return item === this; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 20 }),
    checkVisibility() { return !this.hidden; },
    scrollIntoView() { target = this; }
  });
  const host = {
    ...node(), attachShadow: () => ({ querySelector: () => ({ addEventListener() {} }) }),
    remove() { host.isConnected = false; }
  };
  const inputs = [];
  const document = {
    readyState: "complete", addEventListener: listen, createElement: () => host,
    documentElement: { append() { host.isConnected = true; } },
    querySelector: () => null,
    querySelectorAll: selector => selector.includes('x-model="confirmed"') ? inputs : [],
    elementsFromPoint: () => [
      ...(host.isConnected ? [host] : []), ...(document.overlay ? [document.overlay] : []), target
    ]
  };
  function addModal(name = "") {
    const title = node("お知らせ");
    const caption = node("注意事項を確認しました");
    const root = {
      ...node(), show: true, classList: { contains: key => key === "is_show" && root.show },
      closest: selector => selector.startsWith(".page_popup") ? root : null,
      contains: item => [caption, input, button].includes(item),
      querySelectorAll(selector) {
        if (selector === 'input[type="checkbox"]') return [input];
        if (selector === ".tit_info") return [title];
        if (selector.includes('x-bind="nextButton"')) return root.buttons ?? [button];
        return [];
      }
    };
    const closest = selector => selector.includes(".page_popup_inner") ? root : null;
    const input = {
      ...node(), checked: false, parentElement: caption, matches: () => true, closest,
      click() { clicks.push(name + "確認"); input.checked = true; emit("change", { target: input, isTrusted: true }); }
    };
    const button = {
      ...node("次へ進む"), disabled: true, hasAttribute: () => false,
      closest: selector => selector.includes(".btn_off") && button.disabled ? button : closest(selector),
      click() { clicks.push(name + "次へ"); }
    };
    inputs.push(input);
    return { root, input, button, caption, title };
  }
  const modal = addModal();
  const runtime = {
    id: "test", onMessage: { addListener(callback) { receive = callback; } },
    async sendMessage({ type }) {
      messages.push(type);
      if (type === "ready") {
        if (opening) {
          return new Promise(resolve => {
            receive({ type: "openSeat", seat: { expiresAt: 3000 } }, {}, value => {
              result = value;
              resolve({ manual: true });
            });
          });
        }
        return { manual, watch: monitoring ? state : undefined };
      }
      return { ok: true };
    }
  };
  const context = vm.createContext({
    document, window, chrome: { runtime, storage: { onChanged: { addListener(fn) { storageChanged = fn; } } } },
    location: { href: monitoring ? `https://jra-tickets.jp/EventDetail.aspx?event=${state.eventId}` : "https://jra-tickets.jp/Other.aspx" },
    performance: { getEntriesByType: () => [{ type: "navigate" }] },
    getComputedStyle: () => ({}), Date: { now: () => now },
    requestAnimationFrame(callback) { frame = callback; },
    MutationObserver: class { constructor(callback) { observed = callback; } observe() {} },
    setTimeout(callback, ms) { const timer = { callback, ms }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
    inspectJraSale() { clicks.push("残席判定"); return { wait: "満席" }; },
    seatSelection: { openFirstSeat() { clicks.push("おまかせ"); return { clicked: true }; } },
    seatAmount: { cancel() {}, begin() { return true; }, userAction() {} }
  });
  for (const file of ["settings.js", "policy.js", "page.js", "page-alert.js", "content.js", "monitor.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  await new Promise(setImmediate);
  return {
    ...modal, addModal, clicks, messages, emit, runtime, document,
    get result() { return result; },
    guard() { storageChanged({ manualGuard: { newValue: "watch" } }, "local"); },
    command(type) { receive({ type, id: "watch", alert: { id: "entry" } }, {}, () => {}); },
    render() { observed(); const run = frame; frame = null; run?.(); },
    async tick() {
      const [timer] = timers;
      timers.delete(timer);
      now += timer.ms;
      await timer.callback();
    }
  };
}

test("通知の有無、手動操作モード、監視停止にかかわらず共通の確認処理が動く", async () => {
  for (const manual of [false, true]) {
    const page = await confirmationPage({ manual });
    page.guard();
    page.command("cancel");
    page.caption.innerText = "ご案内を確認しました";
    page.render();
    page.command("pageAlert");
    page.render();
    assert.deepEqual(page.clicks, ["確認"]);
    page.command("dismissAlert");
    page.button.disabled = false;
    page.render();
    page.render();
    assert.deepEqual(page.clicks, ["確認", "次へ"]);
    assert.deepEqual(page.messages, ["ready"]);
  }
});

test("非表示の別の席には触れず、同じモーダルが再表示されたときも一度ずつ進む", async () => {
  const page = await confirmationPage();
  const second = page.addModal("別席");
  second.root.hidden = true;
  page.button.disabled = false;
  page.render();
  page.render();
  page.root.show = false;
  page.render();
  page.root.hidden = true;
  second.root.hidden = false;
  second.input.checked = true;
  second.button.disabled = false;
  page.render();
  second.root.hidden = true;
  page.root.hidden = false;
  page.root.show = true;
  page.input.checked = false;
  page.render();
  page.render();
  assert.deepEqual(page.clicks, ["確認", "次へ", "別席次へ", "確認", "次へ"]);
});

test("通知の下のサイト側の重なりが消えるまで待ち、通知が残っていても進む", async () => {
  const page = await confirmationPage();
  page.command("pageAlert");
  page.document.overlay = {};
  page.render();
  assert.deepEqual(page.clicks, []);
  page.document.overlay = null;
  page.render();
  page.button.disabled = false;
  page.render();
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
});

test("手動で外したチェックは入れ直さず、ページ復元後に開いた確認画面では動作する", async () => {
  const page = await confirmationPage();
  page.render();
  page.input.checked = false;
  page.emit("change", { target: page.input, isTrusted: true });
  page.render();
  page.emit("pagehide");
  page.render();
  assert.deepEqual(page.clicks, ["確認"]);
  page.emit("pageshow", { persisted: true });
  page.render();
  assert.deepEqual(page.clicks, ["確認", "確認"]);
});

test("購入・申込の確定、候補が複数、別モーダルのボタン、無効な拡張では操作しない", async () => {
  for (const change of [
    page => { page.title.innerText = "購入の確認"; },
    page => { page.caption.innerText = "申込内容を確認しました"; },
    page => { page.button.innerText = "購入する"; },
    page => { page.root.buttons = []; },
    page => { page.root.buttons = [page.button, page.button]; },
    page => { page.button.closest = () => null; },
    page => { delete page.runtime.id; }
  ]) {
    const page = await confirmationPage();
    change(page);
    page.render();
    assert.deepEqual(page.clicks, []);
  }
});

test("監視中は本文の異なる確認画面にも共通処理を使い、閉じてから残席を判定する", async () => {
  const page = await confirmationPage({ monitoring: true });
  page.title.innerText = "ご利用にあたって";
  await page.tick();
  page.render();
  page.button.disabled = false;
  await page.tick();
  page.render();
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
  page.root.hidden = true;
  await page.tick();
  assert.deepEqual(page.clicks, ["確認", "次へ", "残席判定"]);
  assert.deepEqual(page.messages, ["ready", "wait"]);
});

test("座席一覧の確認が閉じた後にだけ、おまかせ席選択の許可を使う", async () => {
  const page = await confirmationPage({ opening: true });
  page.button.disabled = false;
  await page.tick();
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
  page.root.hidden = true;
  await page.tick();
  assert.deepEqual(page.clicks, ["確認", "次へ", "おまかせ"]);
  assert.equal(page.result.waiting, true);
});

test("一覧で確認待ちの間に手動操作や時間切れがあれば、おまかせ席選択を開始しない", async () => {
  for (const manual of [true, false]) {
    const page = await confirmationPage({ opening: true });
    if (manual) page.emit("keydown", { isTrusted: true, key: "Escape" });
    for (let i = 0; i < 30 && !page.result; i++) await page.tick();
    assert.match(page.result.error, manual ? /手動操作/ : /閉じません/);
    assert.deepEqual(page.clicks, ["確認"]);
  }
});

test("拡張の初期化後に遅れて現れる確認画面は、再描画と監視の両方から呼ばれても二重に進まない", async () => {
  const page = await confirmationPage({ monitoring: true });
  page.root.hidden = true;
  page.render();
  page.root.hidden = false;
  page.button.disabled = false;
  page.render();
  await page.tick();
  page.render();
  await page.tick();
  assert.deepEqual(page.clicks, ["確認", "次へ"]);
});
