const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

function storageArea() {
  const data = {};
  return {
    async get(key) { return structuredClone(key === null ? data : { [key]: data[key] }); },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(key) { delete data[key]; }
  };
}

// ワーカーは本番と同じものを読み込み、画面通知と再生依頼だけを記録する。
function worker() {
  const notices = [];
  const sounds = [];
  const documents = [];
  const badges = [];
  const pageAlerts = [];
  const event = { addListener() {} };
  let receive;
  const chrome = {
    runtime: {
      getURL: file => "chrome-extension://test/" + file,
      getContexts: async () => documents,
      onMessage: { addListener(handler) { receive = handler; } },
      async sendMessage(message) {
        sounds.push(message.type);
        return { ok: true };
      }
    },
    offscreen: { async createDocument(options) { documents.push(options); } },
    notifications: {
      create(id, options, callback) {
        notices.push({ id, ...options });
        callback(id);
      }
    },
    tabs: {
      onUpdated: event, onRemoved: event, onReplaced: event,
      async sendMessage(tabId, message) {
        if (message.type === "pageAlert") pageAlerts.push({ tabId, ...message.alert });
      }
    },
    action: { async setBadgeText({ text }) { badges.push(text); } },
    storage: { session: storageArea(), local: storageArea() }
  };
  const context = vm.createContext({
    chrome, crypto, setTimeout, clearTimeout,
    importScripts(...files) {
      for (const file of files) {
        const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
        vm.runInContext(source, context, { filename: file });
      }
    }
  });
  context.importScripts("background.js");
  function sendTest(tabId) {
    const sender = { url: chrome.runtime.getURL("popup.html") };
    return new Promise(resolve => receive({ type: "testNotification", tabId }, sender, resolve));
  }
  return { chrome, context, notices, documents, sounds, badges, pageAlerts, receive, sendTest };
}

test("残席発売・席数選択・テストは通知ごとに同じ音を1回依頼し、標準音は鳴らさない", async () => {
  const { context, sendTest, sounds, notices, documents } = worker();
  await Promise.all([
    context.saveAndNotify(1, { id: "a", phase: "done", message: "残席発売" }, "entry"),
    context.saveAndNotify(1, { id: "a", phase: "amountClicked", message: "1席" }, "amount"),
    sendTest()
  ]);
  assert.equal((await sendTest()).ok, true);
  assert.equal(documents.length, 1);
  assert.equal(documents[0].reasons[0], "AUDIO_PLAYBACK");
  assert.deepEqual(sounds, Array(4).fill("playNotificationSound"));
  assert.equal(notices.length, 4);
  assert.ok(notices.every(notice => notice.silent === true));
  assert.equal(new Set(notices.map(notice => notice.id)).size, 4);
  assert.match(notices[2].id, /^test-notification-/);
});

test("対象ページからのテスト通知の依頼は無視する", () => {
  const { receive, notices } = worker();
  const sender = { url: "https://jra-tickets.jp/", tab: { id: 1 } };
  assert.equal(receive({ type: "testNotification" }, sender, assert.fail), undefined);
  assert.equal(notices.length, 0);
});

test("テスト通知で選択中のタブに見本を送り、対象ページがなくても通常の通知は届く", async () => {
  const { chrome, pageAlerts, sendTest, sounds, notices } = worker();
  assert.ok((await sendTest(2)).ok);
  assert.equal(pageAlerts[0].tabId, 2);
  assert.equal(pageAlerts[0].test, true);
  chrome.tabs.sendMessage = async () => { throw new Error("対象外のタブ"); };
  assert.ok((await sendTest(3)).ok);
  assert.equal(notices.length, 2);
  assert.equal(sounds.length, 2);
});

// ポップアップを閉じてから受付を検出し、同じタブの座席一覧に遷移する。
async function startMonitor() {
  const background = worker();
  const { chrome, receive } = background;
  const eventId = "202611120000009038";
  const href = `https://jra-tickets.jp/SeatKindSelect.aspx?event=${eventId}&reception=0920`;
  const tab = { id: 1, active: true, status: "complete", url: `https://jra-tickets.jp/EventDetail.aspx?event=${eventId}` };
  const popup = { url: chrome.runtime.getURL("popup.html") };
  const page = { tab, url: tab.url, frameId: 0, documentId: "event" };
  const seats = { ...page, url: href, documentId: "seats" };
  const commands = [];
  let token;
  chrome.tabs.get = async () => tab;
  const sendPage = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tabId, message) => {
    if (message.type === "pageAlert") return sendPage(tabId, message);
    commands.push(message.type);
    if (message.type === "start") {
      token = message.token;
      return { ok: true };
    }
    if (message.type === "click") {
      tab.url = href;
      return { clicked: true, href };
    }
    if (message.type === "openSeat") {
      token = message.amount.token;
      return { clicked: true, waiting: true, name: "指定席A" };
    }
    if (message.type === "clickAmount") return { clicked: true };
  };
  const send = (message, sender) => new Promise(resolve => receive(message, sender, resolve));
  const result = await send({ type: "start", tabId: tab.id, eventId }, popup);
  assert.equal(result.ok, true);
  // 開始前の画面で更新許可を受け、再読み込み先で新しい監視トークンを受け取る。
  const initial = { ...page, documentId: "before-reload" };
  assert.equal((await send({ type: "reload", token }, initial)).ok, true);
  const { watch } = await send({ type: "ready", reload: true }, page);
  assert.equal(watch.phase, "checking");
  assert.notEqual(watch.token, token);
  token = watch.token;
  return {
    ...background, tab, commands,
    found: () => send({ type: "found", token }, page),
    dismiss: id => send({ type: "dismissAlert", id }, seats),
    status: () => send({ type: "status", tabId: tab.id }, popup),
    report: (type, sender = seats) => send({ type, token, navigate: true }, sender)
  };
}

test("監視中の受付と「1席」のクリックでそれぞれ「済」と通知・再生依頼がそろう", async () => {
  const { found, status, report, badges, notices, sounds, commands } = await startMonitor();
  await found();
  assert.equal(badges.at(-1), "済");
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /残席発売/);
  assert.equal(sounds.length, 1);
  await report("ready");
  assert.equal((await report("seatNotice")).ok, true);
  assert.equal((await report("seatNotice")).ok, true);
  await report("amountReady");
  await report("amountReady");
  assert.equal((await status()).state.phase, "amountClicked");
  assert.equal(badges.at(-1), "済");
  assert.deepEqual(commands, ["start", "click", "openSeat", "clickAmount"]);
  assert.equal(notices.length, 2);
  assert.match(notices[1].message, /「1席」/);
  assert.equal(sounds.length, 2);
});

test("ページ上部の通知は同じタブの遷移先で復元し、閉じても席数選択や次の通知を取り消さない", async () => {
  const { found, report, dismiss, pageAlerts, sounds, status } = await startMonitor();
  await found();
  const entry = pageAlerts[0];
  assert.match(entry.title, /残席発売/);
  assert.equal((await report("ready")).pageAlert.id, entry.id);
  const other = { tab: { id: 2 }, frameId: 0, documentId: "other" };
  assert.equal((await report("ready", other)).pageAlert, undefined);
  await dismiss(entry.id);
  assert.equal((await report("ready")).pageAlert, undefined);
  assert.equal((await status()).state.seat.step, "amount");
  await report("seatReminder");
  assert.match(pageAlerts[1].title, /注意事項/);
  await report("amountReady");
  await dismiss(pageAlerts[1].id);
  const result = (await report("ready")).pageAlert;
  assert.match(result.title, /1席/);
  assert.equal(result.id, pageAlerts[2].id);
  assert.equal(sounds.length, 3);
  assert.equal(pageAlerts.length, 3);
});

test("済のバッジ更新が遅れても通知を開始し、再生依頼の結果まで待つ", async () => {
  const { chrome, found, status, report, notices, sounds } = await startMonitor();
  const sendMessage = chrome.runtime.sendMessage;
  let showBadge, answer;
  chrome.action.setBadgeText = () => new Promise(resolve => { showBadge = resolve; });
  chrome.runtime.sendMessage = message => new Promise(resolve => {
    sounds.push(message.type);
    answer = resolve;
  });
  let responded = false;
  const response = found().then(() => { responded = true; });
  await new Promise(setImmediate);
  assert.equal(notices.length, 1);
  assert.equal(sounds.length, 1);
  chrome.action.setBadgeText = async () => {};
  showBadge();
  await new Promise(setImmediate);
  assert.equal(responded, false);
  answer({ ok: false });
  await response;
  chrome.runtime.sendMessage = sendMessage;
  await report("ready");
  await report("amountReady");
  const { state } = await status();
  assert.equal(state.phase, "amountClicked");
  assert.match(state.notificationErrors[0], /受付時.*通知音/);
});

test("画面通知の応答が途切れても音を依頼し、タイムアウト後は座席一覧に進む", async () => {
  const { chrome, context, found, report, status, sounds } = await startMonitor();
  const pending = new Set();
  context.setTimeout = callback => {
    pending.add(callback);
    return callback;
  };
  context.clearTimeout = callback => pending.delete(callback);
  chrome.notifications.create = () => {};
  const response = found();
  await new Promise(setImmediate);
  assert.equal(sounds.length, 1);
  assert.equal(pending.size, 1);
  for (const expire of pending) expire();
  await response;
  await report("ready");
  const { state } = await status();
  assert.equal(state.seat.step, "amount");
  assert.match(state.notificationErrors[0], /送信結果を確認できません/);
});

test("確認待ちの再通知は同じ座席一覧で1回だけ。移動中や中止後は操作も再通知もしない", async () => {
  const { found, tab, report, notices, sounds } = await startMonitor();
  await found();
  await report("ready");
  tab.pendingUrl = "https://jra-tickets.jp/";
  assert.equal((await report("seatNotice")).ok, false);
  await report("seatReminder");
  delete tab.pendingUrl;
  const old = { tab, url: tab.url, frameId: 0, documentId: "old" };
  await report("seatReminder", old);
  assert.equal(notices.length, 1);
  await report("seatReminder");
  await report("seatReminder");
  assert.equal(notices.length, 2);
  assert.match(notices[1].message, /指定席A.*次へ進む/);
  assert.notEqual(notices[0].id, notices[1].id);
  await report("amountCancel");
  assert.equal((await report("ready")).pageAlert, undefined);
  assert.ok(!(await report("seatNotice")).ok);
  await report("seatReminder");
  assert.equal(sounds.length, 2);
});

test("連続した通知は同梱のファンファーレを一度だけ読み込み、重ならないように再生する", async () => {
  let receive;
  let loads = 0;
  const plays = [];
  const runtime = { id: "test", onMessage: { addListener(handler) { receive = handler; } } };
  const source = fs.readFileSync(path.join(__dirname, "..", "offscreen.js"), "utf8");
  vm.runInNewContext(source, {
    chrome: { runtime },
    async fetch(file) {
      loads++;
      assert.equal(file, "fanfare.wav");
      return { ok: true, arrayBuffer: () => fs.readFileSync(path.join(__dirname, "..", file)) };
    },
    AudioContext: class {
      state = "running";
      currentTime = 0;
      decodeAudioData(wav) {
        assert.equal(wav.toString("ascii", 8, 12), "WAVE");
        // 同梱のPCM音源のデータ量と毎秒のバイト数から再生時間を求める。
        const data = wav.indexOf("data", 36);
        assert.ok(data >= 36);
        const duration = wav.readUInt32LE(data + 4) / wav.readUInt32LE(28);
        assert.ok(Number.isFinite(duration) && duration > 0);
        return { duration };
      }
      createBufferSource() {
        return { connect() {}, start(at) { plays.push({ at, buffer: this.buffer }); } };
      }
    }
  });
  const play = () => new Promise(resolve => receive({ type: "playNotificationSound" }, { id: "test" }, resolve));
  const results = await Promise.all([play(), play()]);
  assert.ok(results.every(result => result.ok));
  assert.equal(loads, 1);
  assert.equal(plays.length, 2);
  assert.equal(plays[0].buffer, plays[1].buffer);
  assert.ok(plays[1].at >= plays[0].at + plays[0].buffer.duration);
});

test("音声の準備に失敗しても画面通知を送り、次の通知では再び音を鳴らせる", async () => {
  const { chrome, sendTest, notices, sounds } = worker();
  const create = chrome.offscreen.createDocument;
  chrome.offscreen.createDocument = async () => { throw new Error("作成失敗"); };
  assert.match((await sendTest()).error, /通知音/);
  assert.equal(notices.length, 1);
  chrome.offscreen.createDocument = create;
  assert.equal((await sendTest()).ok, true);
  assert.equal(sounds.length, 1);
});

test("画面通知が拒否されても音を鳴らし、拒否された理由を伝える", async () => {
  const { chrome, sendTest, sounds } = worker();
  chrome.notifications.create = (id, options, callback) => {
    chrome.runtime.lastError = { message: "通知失敗" };
    callback();
    delete chrome.runtime.lastError;
  };
  chrome.notifications.getPermissionLevel = callback => callback("denied");
  assert.match((await sendTest()).error, /通知がブロック/);
  assert.equal(sounds.length, 1);
});

test("Chrome 109〜115 でも音声用の文書が閉じたときだけ作り直す", async () => {
  const { chrome, context, sendTest, documents } = worker();
  delete chrome.runtime.getContexts;
  const windows = [{ url: chrome.runtime.getURL("offscreen.html") }, { url: chrome.runtime.getURL("popup.html") }];
  context.clients = { matchAll: async () => windows };
  assert.equal((await sendTest()).ok, true);
  assert.equal(documents.length, 0);
  windows.shift();
  assert.equal((await sendTest()).ok, true);
  assert.equal(documents.length, 1);
});
