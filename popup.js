const statusLabel = document.getElementById("status");
const message = document.getElementById("message");
const notificationErrors = document.getElementById("notification-errors");
const target = document.getElementById("target");
const note = document.getElementById("note");
const instructions = `開始時にすぐページを更新し、満席やボタンが無効な間は${REFRESH_TIME_LABEL}に更新します。${note.textContent}`;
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
  const canStart = ready && !elsewhere && !canStop;
  const showReset = !!state && !canStop && !canStart;
  selection = { tabId: tab.id, id: state?.id, eventId };
  clearTimeout(refresh);
  if (canStop) {
    const expiresAt = pendingSeat?.expiresAt ?? state.expiresAt;
    refresh = setTimeout(update, Math.max(100, expiresAt - Date.now() + 100));
  }

  const targetId = canStop ? pendingSeat?.eventId ?? state.eventId : eventId;
  target.textContent = targetId ? `対象イベント ${targetId}` : "";
  statusLabel.className = pendingSeat?.noticeWaiting || ["error", "unknown", "amountFailed"].includes(state?.phase) ? "warning" : "";
  statusLabel.textContent = pendingSeat?.noticeWaiting ? "注意事項の確認待ち" : pendingAmount ? "「1席」の表示待ち" :
    state?.phase === "amountFailed" ? "「1席」を選択できませんでした" :
    state?.phase === "amountClicked" ? "「1席」クリック済み" : pendingSeat ? "座席一覧の読み込み待ち" :
    running ? "監視中" : state?.phase === "done" ? "クリック済み・監視終了" :
    state?.phase === "unknown" ? "クリック結果不明・監視終了" : guarded ? "手動操作中" : "停止中";
  message.textContent = state?.message ?? (ready
    ? "表示中のイベントで指定席の残席発売を監視できます。"
    : "ログイン後、対象イベントの発売スケジュールを開いてください。");
  if (elsewhere) message.textContent += " 別のタブで監視中です。停止はそのタブで行ってください。";
  notificationErrors.textContent = state?.notificationErrors?.join(" ") ?? "";
  notificationErrors.hidden = !notificationErrors.textContent;

  toggle.textContent = pendingAmount ? "注意事項の確認と席数選択を中止" :
    pendingSeat ? "おまかせ席選択を中止" : running ? "監視を停止" : "監視を開始";
  toggle.classList.toggle("stop", canStop);
  toggle.hidden = showReset;
  toggle.disabled = busy || (!canStop && !canStart);
  toggle.dataset.action = canStop ? "stop" : "start";
  reset.hidden = !showReset;
  reset.disabled = busy;
  reset.textContent = guarded ? "全タブの手動操作モードを解除" : "このタブの手動操作モードを解除";
  note.textContent = pendingSeat?.noticeWaiting
    ? "待機中に注意事項が閉じると、「1席」を自動でクリックします。申込・購入は手動です。"
    : pendingSeat ? "自動で開いた席の注意事項だけを確認します。10秒たっても閉じない場合は、ここに確認待ちと表示します。申込・購入は手動です。"
    : canStart && state ? `「監視を開始」を押すと、${guarded ? "全タブ" : "このタブ"}の手動操作モードを解除し、すぐにページを更新します。申込・購入を終えてから開始してください。`
    : guarded && state?.pageAlert?.seat ? "受付通知が出ているタブでは、同じ受付の「おまかせ席選択」の注意事項だけを自動で確認します。席数選択・申込・購入は手動です。"
    : guarded ? "JRAの全タブで確認欄と「次へ進む」を休止中です。申込・購入を終えてから解除してください。次の読み込みから通常に戻ります。"
    : running ? "イベント詳細のお知らせと、選択した席の注意事項を自動で確認します。通知は受付時の1回だけです。"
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

async function sendTestNotification() {
  if (testNotification.disabled) return;
  testNotification.disabled = true;
  notificationResult.className = "";
  notificationResult.textContent = "送信中…";

  const reload = "通知処理を確認できません。拡張機能を再読み込みしてください。";
  try {
    const result = await chrome.runtime.sendMessage({ type: "testNotification", tabId: selection?.tabId });
    notificationResult.className = result?.ok ? "" : "warning";
    notificationResult.textContent = result?.ok
      ? "テスト通知を送信し、通知音の再生を開始しました。"
      : result?.error || reload;
  } catch {
    notificationResult.className = "warning";
    notificationResult.textContent = reload;
  } finally {
    setTimeout(() => { testNotification.disabled = false; }, 1000);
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
