const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

// ワーカーは本番と同じものを読み込み、画面通知と再生依頼だけを記録する。
function worker() {
  const notices = [];
  const sounds = [];
  const documents = [];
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
    tabs: { onUpdated: event, onRemoved: event, onReplaced: event },
    storage: { session: {} }
  };
  const context = vm.createContext({
    chrome, crypto,
    importScripts(...files) {
      for (const file of files) {
        const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
        vm.runInContext(source, context, { filename: file });
      }
    }
  });
  context.importScripts("background.js");
  function sendTest() {
    const sender = { url: chrome.runtime.getURL("popup.html") };
    return new Promise(resolve => receive({ type: "testNotification" }, sender, resolve));
  }
  return { chrome, context, notices, documents, sounds, receive, sendTest };
}

test("残席発売・席数選択・テストは通知ごとに同じ音を1回依頼し、標準音は鳴らさない", async () => {
  const { context, sendTest, sounds, notices, documents } = worker();
  await Promise.all([
    context.notify(1, { id: "a", phase: "done", message: "残席発売" }),
    context.notify(1, { id: "a", phase: "amountClicked", message: "1席" }, "amount"),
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
