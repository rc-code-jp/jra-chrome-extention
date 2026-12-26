const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { worker } = require("./worker.js");

const eventId = "202611120000009038";
const eventUrl = `https://jra-tickets.jp/EventDetail.aspx?event=${eventId}`;
const previous = { id: "previous", phase: "amountClicked", pageAlert: { id: "previous-entry" } };

// ポップアップとワーカーの両方を読み込み、ページ側からの初回更新依頼まで再現する。
async function openPopup({ states = {}, url = eventUrl } = {}) {
  const { chrome, receive } = worker();
  const { session } = chrome.storage;
  await session.set(states);
  const tab = { id: 1, active: true, status: "complete", url };
  const popup = { url: chrome.runtime.getURL("popup.html") };
  const send = (message, sender = popup) => new Promise(resolve => receive(message, sender, resolve));
  const commands = [];
  const dismissed = [];
  let reload;
  chrome.tabs.get = async () => tab;
  chrome.tabs.query = async () => [tab];
  chrome.tabs.sendMessage = async (tabId, message) => {
    commands.push(message.type);
    if (message.type === "dismissAlert") dismissed.push({ tabId, id: message.id });
    if (message.type === "start") {
      reload = send({ type: "reload", token: message.token }, { tab, url, frameId: 0, documentId: "old" });
    }
    return { ok: true };
  };

  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const html = read("popup.html");
  const elements = {};
  for (const [, id] of html.matchAll(/id="([^"]+)"/g)) {
    elements[id] = {
      textContent: "", dataset: {}, classList: { toggle() {} },
      addEventListener(type, handler) { this[type] = handler; }
    };
  }
  elements.note.textContent = html.match(/<p id="note">([^<]*)<\/p>/)[1];
  const context = vm.createContext({
    chrome: { tabs: chrome.tabs, runtime: { sendMessage: send }, storage: { onChanged: { addListener() {} } } },
    document: { getElementById: id => elements[id] },
    setTimeout() {}, clearTimeout() {}
  });
  for (const [, file] of html.matchAll(/<script defer src="([^"]+)"/g)) {
    vm.runInContext(read(file), context, { filename: file });
  }
  await new Promise(setImmediate);
  return {
    ...elements, tab, chrome, commands, dismissed, send,
    get reload() { return reload; },
    states: () => session.get(null)
  };
}

test("更新時に旧バージョンの識別子だけを削除する", async () => {
  const { chrome, installed } = worker();
  await chrome.storage.local.set({ manualGuard: "old", other: "keep" });
  await installed({ reason: "update" });
  assert.deepEqual(await chrome.storage.local.get(null), { other: "keep" });
});

test("監視を開始すると同じタブでも別タブでも前回の通知を閉じ、すぐに初回更新する", async () => {
  for (const previousTab of [1, 2, null]) {
    const states = previousTab ? { [previousTab]: previous } : {};
    const ui = await openPopup({ states });
    assert.equal(ui.toggle.disabled, false);
    assert.equal(ui.toggle.textContent, "監視を開始");
    assert.match(ui.note.textContent, /毎分00秒・05秒・10秒に更新します/);
    assert.equal(ui.reset, undefined);
    assert.equal(ui.status.textContent, previousTab === 1 ? "「1席」クリック済み" : "停止中");
    assert.match(ui.target.textContent, new RegExp(eventId));
    await ui.toggle.click();
    assert.equal((await ui.reload).ok, true);
    const current = await ui.states();
    assert.equal(current[1].phase, "reloading");
    assert.equal(current[1].eventId, eventId);
    assert.notEqual(current[1].id, previous.id);
    assert.equal(current[2], undefined);
    assert.deepEqual(ui.commands, previousTab ? ["start", "dismissAlert"] : ["start"]);
    assert.deepEqual(ui.dismissed, previousTab ? [{ tabId: previousTab, id: previous.pageAlert.id }] : []);
    const page = { tab: ui.tab, url: eventUrl, frameId: 0, documentId: "new" };
    const { watch } = await ui.send({ type: "ready", reload: true }, page);
    assert.equal(watch.phase, "checking");
    assert.equal(watch.id, current[1].id);
  }
});

test("手動操作による停止や異常停止の後も開始ボタンで再開する", async () => {
  for (const phase of ["stopped", "error", "unknown"]) {
    const ui = await openPopup({ states: { 1: { id: "old", phase } } });
    assert.equal(ui.reset, undefined);
    assert.equal(ui.toggle.disabled, false);
    await ui.toggle.click();
    assert.equal((await ui.reload).ok, true);
    assert.equal((await ui.states())[1].phase, "reloading");
  }
});

test("開始できない場合やポップアップの表示後に状態が変わった場合は通知と結果を残す", async () => {
  for (const reason of ["移動中", "応答なし", "状態変更"]) {
    const ui = await openPopup({ states: { 1: previous } });
    if (reason === "移動中") ui.tab.pendingUrl = eventUrl;
    if (reason === "応答なし") ui.chrome.tabs.sendMessage = async () => undefined;
    if (reason === "状態変更") await ui.chrome.storage.session.set({ 1: { ...previous, id: "new" } });
    const before = await ui.states();
    await ui.toggle.click();
    assert.ok(ui.error.textContent);
    assert.deepEqual(await ui.states(), before);
    assert.deepEqual(ui.commands, []);
  }
});

test("別のタブで監視中なら、新しい監視を始めずに元の状態を保つ", async () => {
  const running = { id: "active", phase: "waiting", expiresAt: Date.now() + 60_000 };
  const states = { 2: running };
  const ui = await openPopup({ states });
  assert.equal(ui.toggle.disabled, true);
  assert.equal(ui.status.textContent, "別のタブで監視中");
  const result = await ui.send({ type: "start", tabId: 1, eventId });
  assert.ok(result.error);
  assert.deepEqual(await ui.states(), states);
  assert.deepEqual(ui.commands, []);
});

test("座席選択中は別タブから開始できず、中止後はすぐに監視を開始できる", async () => {
  for (const step of ["open", "amount"]) {
    const seat = { step, expiresAt: Date.now() + 30_000, eventId };
    const ui = await openPopup({ states: { 2: { ...previous, phase: "done", message: "受付済み", seat } } });
    assert.equal(ui.toggle.dataset.action, "stop");
    assert.match(ui.toggle.textContent, /中止/);
    const result = await ui.send({ type: "start", tabId: 1, eventId, id: previous.id });
    assert.ok(result.error);
    assert.deepEqual((await ui.states())[2].seat, seat);
    assert.deepEqual(ui.commands, []);
    await ui.toggle.click();
    assert.equal((await ui.states())[2].seat, null);
    assert.deepEqual(ui.commands, step === "amount" ? ["cancelAmount"] : []);
    await new Promise(setImmediate);
    assert.equal(ui.toggle.textContent, "監視を開始");
    assert.equal(ui.toggle.disabled, false);
    await ui.toggle.click();
    assert.equal((await ui.reload).ok, true);
  }
});

test("イベント詳細以外では開始ボタンを無効にし、解除ボタンは設けない", async () => {
  const ui = await openPopup({ url: "https://jra-tickets.jp/" });
  assert.equal(ui.status.textContent, "停止中");
  assert.equal(ui.toggle.disabled, true);
  assert.equal(ui.reset, undefined);
  assert.match(ui.message.textContent, /イベント詳細ページ/);
  assert.deepEqual(ui.commands, []);
});

test("席数選択に失敗したら、ポップアップに理由を残す", async () => {
  const state = { id: "failed", phase: "amountFailed", message: "「1席」の送信先が変わりました。" };
  const ui = await openPopup({
    states: { 1: state },
    url: `https://jra-tickets.jp/SeatKindSelect.aspx?event=${eventId}&reception=0920`
  });
  assert.equal(ui.status.className, "warning");
  assert.match(ui.status.textContent, /「1席」を選択できません/);
  assert.equal(ui.message.textContent, state.message);
  assert.equal(ui.toggle.disabled, true);
  assert.deepEqual(ui.commands, []);
});

test("サイトの処理待ちと中止ボタンを表示し、待機中も操作を止められる", async () => {
  const seat = { step: "amount", siteBusy: true, eventId, expiresAt: Date.now() + 60_000 };
  const ui = await openPopup({
    states: { 1: { id: "busy", phase: "done", seat, message: "サイトの処理を待っています。" } },
    url: `https://jra-tickets.jp/SeatKindSelect.aspx?reception=0920&event=${eventId}`
  });
  assert.equal(ui.status.textContent, "サイトの処理待ち");
  assert.match(ui.note.textContent, /10秒たっても/);
  assert.equal(ui.toggle.textContent, "席数の自動選択を中止");
  assert.equal(ui.toggle.disabled, false);
  await ui.toggle.click();
  assert.equal((await ui.states())[1].seat, null);
});

test("「1席」の結果待ちを表示し、別タブからでも再試行を中止できる", async () => {
  const seat = { step: "result", eventId, expiresAt: Date.now() + 60_000, documentId: "seats" };
  const ui = await openPopup({ states: { 2: { ...previous, seat } } });
  assert.equal(ui.status.textContent, "「1席」の結果待ち");
  assert.match(ui.note.textContent, /指定された公演は購入することができません。/);
  assert.match(ui.note.textContent, /最大2分間/);
  assert.equal(ui.toggle.textContent, "再試行を中止");
  assert.equal(ui.toggle.disabled, false);
  await ui.toggle.click();
  assert.deepEqual(ui.commands, ["cancelAmount"]);
  assert.equal((await ui.states())[2].seat, null);
});

test("注意事項の確認待ちには、閉じた後の待ち時間を秒で案内する", async () => {
  const seat = { step: "amount", noticeWaiting: true, eventId, expiresAt: Date.now() + 60_000 };
  const ui = await openPopup({ states: { 1: { id: "notice", phase: "done", seat } } });
  assert.equal(ui.status.textContent, "注意事項の確認待ち");
  assert.match(ui.note.textContent, /閉じてから0\.5秒待ち/);
});

test("監視終了後は通知の有無にかかわらず確認モーダルを常時閉じると案内する", async () => {
  for (const pageAlert of [null, { id: "entry" }]) {
    const ui = await openPopup({
      states: { 1: { ...previous, pageAlert } },
      url: `https://jra-tickets.jp/SeatKindSelect.aspx?event=${eventId}&reception=0920`
    });
    assert.match(ui.note.textContent, /確認モーダルは常に自動で閉じます/);
    assert.match(ui.note.textContent, /「指定された公演は購入することができません。」も対象です/);
    assert.match(ui.note.textContent, /手動で開いた席では、席数の選択や再試行はご自身で/);
    assert.equal(ui.reset, undefined);
  }
});
