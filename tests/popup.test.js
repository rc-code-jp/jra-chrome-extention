const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { worker } = require("./worker.js");

const eventId = "202611120000009038";
const eventUrl = `https://jra-tickets.jp/EventDetail.aspx?event=${eventId}`;
const previous = { id: "previous", phase: "amountClicked" };
const manual = { id: "manual", phase: "manual" };

// ポップアップとワーカーの両方を読み込み、ページ側からの初回更新依頼まで再現する。
async function openPopup({ states = {}, manualGuard, url = eventUrl } = {}) {
  const { chrome, receive } = worker();
  const { local, session } = chrome.storage;
  await session.set(states);
  if (manualGuard) await local.set({ manualGuard });
  const tab = { id: 1, active: true, status: "complete", url };
  const popup = { url: chrome.runtime.getURL("popup.html") };
  const send = (message, sender = popup) => new Promise(resolve => receive(message, sender, resolve));
  const commands = [];
  let reload;
  chrome.tabs.get = async () => tab;
  chrome.tabs.query = async () => [tab];
  chrome.tabs.sendMessage = async (tabId, message) => {
    commands.push(message.type);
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
    ...elements, tab, chrome, commands, send,
    get reload() { return reload; },
    states: () => session.get(null),
    guard: async () => (await local.get("manualGuard")).manualGuard
  };
}

test("全タブの保護中も「監視を開始」だけで解除と初回更新を行い、無関係なタブは保護する", async () => {
  // 直前の監視タブが同じ場合、別の場合、すでに閉じている場合。
  for (const states of [{ 1: previous }, { 1: { ...manual, id: "local" }, 2: previous }, {}]) {
    const ui = await openPopup({ states: { ...states, 3: manual }, manualGuard: previous.id });
    assert.equal(ui.toggle.hidden, false);
    assert.equal(ui.toggle.disabled, false);
    assert.equal(ui.toggle.textContent, "監視を開始");
    assert.equal(ui.reset.hidden, true);
    assert.match(ui.target.textContent, new RegExp(eventId));
    assert.equal(await ui.guard(), previous.id);
    await ui.toggle.click();
    assert.equal((await ui.reload).ok, true);
    const current = await ui.states();
    assert.equal(await ui.guard(), undefined);
    assert.equal(current[1].phase, "reloading");
    assert.equal(current[1].eventId, eventId);
    assert.notEqual(current[1].id, previous.id);
    assert.equal(current[2], undefined);
    assert.deepEqual(current[3], manual);
    assert.deepEqual(ui.commands, ["start"]);
    const page = { tab: ui.tab, url: eventUrl, frameId: 0, documentId: "new" };
    const { watch } = await ui.send({ type: "ready", reload: true }, page);
    assert.equal(watch.phase, "checking");
    assert.equal(watch.id, current[1].id);
  }
});

test("タブ単独の手動操作や異常停止からも、解除の操作なしで再開する", async () => {
  for (const phase of ["manual", "error"]) {
    const ui = await openPopup({ states: { 1: { ...manual, phase } } });
    assert.equal(ui.reset.hidden, true);
    assert.equal(ui.toggle.disabled, false);
    await ui.toggle.click();
    assert.equal((await ui.reload).ok, true);
    assert.equal((await ui.states())[1].phase, "reloading");
  }
});

test("開始できない場合や表示後に保護が切り替わった場合は手動操作を維持する", async () => {
  for (const reason of ["移動中", "応答なし", "別の保護"]) {
    const ui = await openPopup({ states: { 1: previous }, manualGuard: previous.id });
    if (reason === "移動中") ui.tab.pendingUrl = eventUrl;
    if (reason === "応答なし") ui.chrome.tabs.sendMessage = async () => undefined;
    if (reason === "別の保護") await ui.chrome.storage.local.set({ manualGuard: "new" });
    await ui.toggle.click();
    assert.ok(ui.error.textContent);
    assert.equal(await ui.guard(), reason === "別の保護" ? "new" : previous.id);
    assert.deepEqual((await ui.states())[1], previous);
    assert.deepEqual(ui.commands, []);
  }
});

test("別のタブで監視中なら、新しい監視を始めずに元の状態を保つ", async () => {
  const running = { id: "active", phase: "waiting", expiresAt: Date.now() + 60_000 };
  const states = { 1: manual, 2: running };
  const ui = await openPopup({ states });
  assert.equal(ui.toggle.disabled, true);
  const result = await ui.send({ type: "start", tabId: 1, eventId, id: manual.id });
  assert.ok(result.error);
  assert.deepEqual(await ui.states(), states);
  assert.deepEqual(ui.commands, []);
});

test("座席選択中は中止ボタンを表示し、開始依頼が届いても保護を解除しない", async () => {
  for (const step of ["open", "amount"]) {
    const seat = { step, expiresAt: Date.now() + 30_000, eventId };
    const ui = await openPopup({ states: { 2: { ...previous, phase: "done", seat } }, manualGuard: previous.id });
    assert.equal(ui.toggle.dataset.action, "stop");
    assert.equal(ui.reset.hidden, true);
    const result = await ui.send({ type: "start", tabId: 1, eventId, id: previous.id });
    assert.ok(result.error);
    assert.equal(await ui.guard(), previous.id);
    assert.deepEqual((await ui.states())[2].seat, seat);
    assert.deepEqual(ui.commands, []);
    await ui.toggle.click();
    assert.equal((await ui.states())[2].seat, null);
    assert.equal(await ui.guard(), previous.id);
  }
});

test("イベント詳細以外では監視を始めずに手動操作モードだけを解除できる", async () => {
  const ui = await openPopup({ url: "https://jra-tickets.jp/", manualGuard: previous.id });
  assert.equal(ui.toggle.hidden, true);
  assert.equal(ui.reset.hidden, false);
  await ui.reset.click();
  assert.equal(await ui.guard(), undefined);
  assert.deepEqual(ui.commands, []);
});

test("席数選択に失敗したら、ポップアップに理由を残して手動操作を保護する", async () => {
  const state = { id: "failed", phase: "amountFailed", message: "「1席」の送信先が変わりました。" };
  const ui = await openPopup({
    states: { 1: state }, manualGuard: state.id,
    url: `https://jra-tickets.jp/SeatKindSelect.aspx?event=${eventId}&reception=0920`
  });
  assert.equal(ui.status.className, "warning");
  assert.match(ui.status.textContent, /「1席」を選択できません/);
  assert.equal(ui.message.textContent, state.message);
  assert.equal(await ui.guard(), state.id);
  assert.deepEqual(ui.commands, []);
});

test("手動操作モードでも通知の有無にかかわらず確認モーダルは自動で閉じると案内する", async () => {
  for (const pageAlert of [null, { id: "entry" }]) {
    const ui = await openPopup({
      states: { 1: { ...previous, pageAlert } }, manualGuard: previous.id,
      url: `https://jra-tickets.jp/SeatKindSelect.aspx?event=${eventId}&reception=0920`
    });
    assert.match(ui.note.textContent, /手動操作中も確認モーダルは自動で閉じます/);
    assert.equal(ui.reset.hidden, false);
  }
});
