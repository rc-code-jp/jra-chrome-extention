const statusLabel = document.getElementById("status");
const message = document.getElementById("message");
const note = document.getElementById("note");
const instructions = note.textContent;
const toggle = document.getElementById("toggle");
const reset = document.getElementById("reset");
const error = document.getElementById("error");
document.getElementById("target").href = TARGET_URL;

let tabId;
let busy = false;

async function render() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab.id;
  const states = await chrome.storage.session.get(null);
  const state = states[tabId];
  const running = isMonitoring(state);
  const elsewhere = !running && Object.values(states).some(isMonitoring);
  const ready = tab.url === TARGET_URL && tab.status === "complete";
  const locked = state?.phase === "locked";

  statusLabel.className = state?.phase === "error" ? "warning" : "";
  statusLabel.textContent = running ? "監視中" : state?.phase === "done" ? "クリック済み・監視終了" : "停止中";
  message.textContent = state?.message ?? (ready
    ? "このタブで指定席の残席発売を監視できます。"
    : "ログイン後、対象イベントの発売スケジュールを開いてください。");
  if (elsewhere) message.textContent += " 別のタブで監視中です。停止はそのタブで行ってください。";

  toggle.textContent = running ? "監視を停止" : "監視を開始";
  toggle.classList.toggle("stop", running);
  toggle.hidden = state?.phase === "done" || locked;
  toggle.disabled = busy || (!running && (!ready || elsewhere || locked));
  toggle.dataset.action = running ? "stop" : "start";
  reset.hidden = !state || running || locked;
  reset.disabled = busy;
  note.textContent = state
    ? "このタブでは確認欄と「次へ進む」の自動操作を休止中です。停止・解除後は次の読み込みから通常に戻ります。"
    : instructions;
}

function showError() {
  error.textContent = "状態を取得できません。ポップアップを開き直してください。";
}

async function send(type) {
  busy = true;
  toggle.disabled = reset.disabled = true;
  error.textContent = "";
  try {
    const result = await chrome.runtime.sendMessage({ type, tabId });
    if (result?.error) error.textContent = result.error;
  } catch {
    showError();
  } finally {
    busy = false;
    render().catch(showError);
  }
}

toggle.addEventListener("click", () => send(toggle.dataset.action));
reset.addEventListener("click", () => send("reset"));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session") render().catch(showError);
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === tabId && (change.status || change.url)) render().catch(showError);
});
render().catch(showError);
