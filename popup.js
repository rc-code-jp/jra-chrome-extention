const statusLabel = document.getElementById("status");
const message = document.getElementById("message");
const target = document.getElementById("target");
const note = document.getElementById("note");
const instructions = note.textContent;
const toggle = document.getElementById("toggle");
const reset = document.getElementById("reset");
const error = document.getElementById("error");
const testNotification = document.getElementById("test-notification");
const notificationResult = document.getElementById("notification-result");

let selection;
let busy = false;
let revision = 0;
let refresh;

async function render() {
  const current = ++revision;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const result = await chrome.runtime.sendMessage({ type: "status", tabId: tab.id });
  if (current !== revision) return;
  if (!result || result.error) return showError();

  const { state, elsewhere, protected: guarded } = result;
  const running = isMonitoring(state);
  const pendingSeat = state?.seat;
  const pendingAmount = pendingSeat?.step === "amount";
  const canStop = running || !!pendingSeat;
  const eventId = eventIdFromUrl(tab.url);
  const ready = isTargetTab(tab, eventId);
  selection = { tabId: tab.id, id: state?.id, eventId };
  clearTimeout(refresh);
  if (canStop) {
    const expiresAt = pendingSeat?.expiresAt ?? state.expiresAt;
    refresh = setTimeout(update, Math.max(100, expiresAt - Date.now() + 100));
  }

  const targetId = pendingSeat?.eventId ?? state?.eventId ?? (!state && eventId);
  target.textContent = targetId ? `対象イベント ${targetId}` : "";
  statusLabel.className = ["error", "unknown"].includes(state?.phase) ? "warning" : "";
  statusLabel.textContent = pendingAmount ? "「1席」の表示待ち" :
    state?.phase === "amountClicked" ? "「1席」クリック済み" : pendingSeat ? "座席一覧の読み込み待ち" :
    running ? "監視中" : state?.phase === "done" ? "クリック済み・監視終了" :
    state?.phase === "unknown" ? "クリック結果不明・監視終了" : guarded ? "手動操作中" : "停止中";
  message.textContent = state?.message ?? (ready
    ? "表示中のイベントで指定席の残席発売を監視できます。"
    : "ログイン後、対象イベントの発売スケジュールを開いてください。");
  if (elsewhere) message.textContent += " 別のタブで監視中です。停止はそのタブで行ってください。";

  toggle.textContent = pendingAmount ? "「1席」の自動クリックを中止" :
    pendingSeat ? "おまかせ席選択を中止" : running ? "監視を停止" : "監視を開始";
  toggle.classList.toggle("stop", canStop);
  toggle.hidden = !!state && !canStop;
  toggle.disabled = busy || (!canStop && (!ready || elsewhere || !!state));
  toggle.dataset.action = canStop ? "stop" : "start";
  reset.hidden = !state || canStop;
  reset.disabled = busy;
  reset.textContent = guarded ? "全タブの手動操作モードを解除" : "このタブの手動操作モードを解除";
  note.textContent = guarded
    ? "JRAの全タブで確認欄と「次へ進む」を休止中です。申込・購入を終えてから解除してください。次の読み込みから通常に戻ります。"
    : running ? "イベント詳細の指定席のお知らせだけ、自動で確認して「次へ進む」を押します。座席選択時の注意事項は手動で確認してください。"
    : state ? "このタブで確認欄と「次へ進む」を休止中です。解除後は次の読み込みから通常に戻ります。"
    : instructions;
}

function showError() {
  toggle.disabled = reset.disabled = true;
  error.textContent = "状態を取得できません。ポップアップを開き直してください。";
}

function update() {
  render().catch(showError);
}

async function send(type) {
  if (busy || !selection) return;
  busy = true;
  toggle.disabled = reset.disabled = true;
  error.textContent = "";
  try {
    const result = await chrome.runtime.sendMessage({ type, ...selection });
    if (!result?.ok) error.textContent = result?.error || "操作を確認できません。";
  } catch {
    showError();
  } finally {
    busy = false;
    update();
  }
}

function sendTestNotification() {
  if (testNotification.disabled) return;
  testNotification.disabled = true;
  notificationResult.className = "";
  notificationResult.textContent = "送信中…";

  function finish(problem) {
    notificationResult.className = problem ? "warning" : "";
    notificationResult.textContent = problem || "Chrome がテスト通知を受け付けました。";
    setTimeout(() => { testNotification.disabled = false; }, 1000);
  }

  if (!chrome.notifications?.create) {
    return finish("通知機能が使えません。chrome://extensions でこの拡張機能を再読み込みしてください。");
  }

  // 前のテスト通知を上書きしないように、送信ごとに新しいIDを使う。
  try {
    chrome.notifications.create(`test-notification-${crypto.randomUUID()}`, {
      type: "basic",
      silent: false,
      iconUrl: chrome.runtime.getURL("ticket.png"),
      title: "JRAチケット｜テスト通知",
      message: "これは動作確認用のテスト通知です。"
    }, id => {
      const problem = chrome.runtime.lastError;
      if (!problem && id) return finish();
      const reason = problem?.message;
      chrome.notifications.getPermissionLevel(level => {
        const detail = chrome.runtime.lastError?.message;
        if (level === "denied") return finish("Chrome でこの拡張機能の通知がブロックされています。");
        finish(reason || detail
          ? "通知を作成できませんでした。" + (reason || detail)
          : "Chrome から通知IDが返りませんでした。拡張機能を再読み込みしてください。");
      });
    });
  } catch (cause) {
    finish("通知を作成できませんでした。" + cause.message);
  }
}

toggle.addEventListener("click", () => send(toggle.dataset.action));
reset.addEventListener("click", () => send("reset"));
testNotification.addEventListener("click", sendTestNotification);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" || changes.manualGuard) update();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === selection?.tabId && (change.status || change.url)) update();
});
update();
