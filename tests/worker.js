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
  let receive, installed;
  const chrome = {
    runtime: {
      getURL: file => "chrome-extension://test/" + file,
      getContexts: async () => documents,
      onInstalled: { addListener(handler) { installed = handler; } },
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
  return { chrome, context, notices, documents, sounds, badges, pageAlerts, receive, installed, sendTest };
}

module.exports = { worker };
