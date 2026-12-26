const statusLabel = document.getElementById("status");
const message = document.getElementById("message");
const notificationErrors = document.getElementById("notification-errors");
const target = document.getElementById("target");
const note = document.getElementById("note");
const modalNote = `確認モーダルは常に自動で閉じます。「${SEAT_UNAVAILABLE_MESSAGE}」も対象です。`;
const instructions = `開始時にすぐページを更新し、満席やボタンが無効な間は${REFRESH_TIME_LABEL}に更新します。${modalNote}${note.textContent}`;
const resultNote = `「${SEAT_UNAVAILABLE_MESSAGE}」が表示された場合だけ、閉じて最新の空席から選び直します。最初の席数選択から最大${formatDuration(SEAT_AMOUNT_TIMEOUT_MS)}間です。`;
const noticeNote = `注意事項が完全に閉じてから${formatDuration(SEAT_NOTICE_SETTLE_MS)}待ち、「1席」を自動でクリックします。申込・購入は手動です。`;
const seatNote = `確認モーダルは常に自動で閉じます。${formatDuration(SEAT_NOTICE_WAIT_MS)}たっても閉じない場合は、ここに確認待ちと表示します。申込・購入は手動です。`;
const toggle = document.getElementById("toggle");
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

  const { state, elsewhere } = result;
  const running = isMonitoring(state);
  const pendingSeat = state?.seat;
  const pendingAmount = pendingSeat?.step === "amount";
  const waitingResult = pendingSeat?.step === "result";
  const canStop = running || !!pendingSeat;
  const eventId = eventIdFromUrl(tab.url);
  const ready = isTargetTab(tab, eventId);
  const canStart = ready && !elsewhere && !canStop;
  selection = { tabId: tab.id, id: state?.id, eventId };
  clearTimeout(refresh);
  if (canStop) {
    const expiresAt = pendingSeat?.expiresAt ?? state.expiresAt;
    refresh = setTimeout(update, Math.max(100, expiresAt - Date.now() + 100));
  }

  const targetId = canStop ? pendingSeat?.eventId ?? state.eventId : eventId;
  target.textContent = targetId ? `対象イベント ${targetId}` : "";
  statusLabel.className = pendingSeat?.noticeWaiting || ["error", "unknown", "amountFailed"].includes(state?.phase) ? "warning" : "";
  statusLabel.textContent = elsewhere ? "別のタブで監視中" :
    pendingSeat?.noticeWaiting ? "注意事項の確認待ち" : pendingSeat?.siteBusy ? "サイトの処理待ち" :
    waitingResult ? "「1席」の結果待ち" : pendingAmount ? "「1席」の表示待ち" :
    state?.phase === "amountFailed" ? "「1席」を選択できませんでした" :
    state?.phase === "amountClicked" ? "「1席」クリック済み" : pendingSeat ? "座席一覧の読み込み待ち" :
    running ? "監視中" : state?.phase === "done" ? "クリック済み・監視終了" :
    state?.phase === "unknown" ? "クリック結果不明・監視終了" : "停止中";
  message.textContent = elsewhere ? "監視を停止するには、監視を開始したタブで操作してください。" :
    state?.message ?? (ready
    ? "表示中のイベントで指定席の残席発売を監視できます。"
    : "ログイン後、イベント詳細ページで「発売スケジュール」を開いてください。");
  notificationErrors.textContent = state?.notificationErrors?.join(" ") ?? "";
  notificationErrors.hidden = !notificationErrors.textContent;

  toggle.textContent = waitingResult ? "再試行を中止" : pendingAmount ? "席数の自動選択を中止" :
    pendingSeat ? "おまかせ席選択を中止" : running ? "監視を停止" : "監視を開始";
  toggle.classList.toggle("stop", canStop);
  toggle.disabled = busy || (!canStop && !canStart);
  toggle.dataset.action = canStop ? "stop" : "start";
  note.textContent = waitingResult ? resultNote : pendingSeat?.noticeWaiting ? noticeNote : pendingSeat ? seatNote
    : running || elsewhere ? `${modalNote}通知は受付時の1回だけです。`
    : !ready ? `${modalNote}手動で開いた席では、席数の選択や再試行はご自身で行ってください。申込・購入は手動です。`
    : instructions;
}

function showError() {
  toggle.disabled = true;
  error.textContent = "状態を取得できません。ポップアップを開き直してください。";
}

function update() {
  render().catch(showError);
}

async function send(type) {
  if (busy || !selection) return;
  busy = true;
  toggle.disabled = true;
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
testNotification.addEventListener("click", sendTestNotification);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session") update();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === selection?.tabId && (change.status || change.url)) update();
});
update();
