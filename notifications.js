// 再生用の文書は無音が続くと Chrome が閉じるため、送信時に存在を確認する。
let preparingAudio;

async function prepareAudio() {
  const url = chrome.runtime.getURL("offscreen.html");
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url]
    });
    if (contexts.length) return;
  } else {
    // Chrome 109〜115 には getContexts がない。
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    if (windows.some(client => client.url === url)) return;
  }
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["AUDIO_PLAYBACK"],
    justification: "ポップアップを閉じていても残席監視の通知音を鳴らすため"
  });
}

async function requestNotificationSound() {
  // 同時に届いた通知は文書の準備だけを共有し、音はそれぞれ1回ずつ鳴らす。
  preparingAudio ??= prepareAudio().finally(() => { preparingAudio = null; });
  await preparingAudio;
  const result = await chrome.runtime.sendMessage({ type: "playNotificationSound" });
  return result?.ok === true;
}

async function showNotification(id, title, message) {
  if (!chrome.notifications?.create) {
    return "通知機能が使えません。chrome://extensions でこの拡張機能を再読み込みしてください。";
  }
  // Chrome 115 以前にも対応するため通知APIはコールバックで呼ぶ。
  const problem = await new Promise(resolve => {
    chrome.notifications.create(id, {
      type: "basic",
      silent: true,
      iconUrl: chrome.runtime.getURL("ticket.png"),
      title: "JRAチケット｜" + title,
      message
    }, createdId => {
      const error = chrome.runtime.lastError;
      if (!error && createdId) return resolve("");
      resolve(error?.message || "Chrome から通知IDが返りませんでした。拡張機能を再読み込みしてください。");
    });
  });
  if (!problem) return "";
  return new Promise(resolve => {
    chrome.notifications.getPermissionLevel(level => {
      const error = chrome.runtime.lastError;
      resolve(level === "denied" ? "Chrome でこの拡張機能の通知がブロックされています。"
        : "通知を作成できませんでした。" + (error?.message || problem));
    });
  });
}

async function sendTicketNotification(id, title, message) {
  // 片方が失敗してももう片方は実行する。標準の通知音は切り、二重再生を防ぐ。
  const results = Promise.all([
    showNotification(id, title, message).catch(cause => "通知を作成できませんでした。" + cause.message),
    requestNotificationSound().catch(() => false)
  ]);
  // Chrome から応答がない場合も、後続の座席選択や停止操作を待たせ続けない。
  let timer;
  try {
    const result = await Promise.race([
      results,
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 4000); })
    ]);
    if (!result) return { ok: false, error: "通知の送信結果を確認できませんでした。" };
    const [displayError, playing] = result;
    const error = [displayError, playing ? "" : "通知音を再生できませんでした。"].filter(Boolean).join(" ");
    return { ok: !error, error };
  } finally {
    clearTimeout(timer);
  }
}
