const statusLabel = document.getElementById("status");
const message = document.getElementById("message");
const target = document.getElementById("target");
const note = document.getElementById("note");
const instructions = note.textContent;
const toggle = document.getElementById("toggle");
const reset = document.getElementById("reset");
const error = document.getElementById("error");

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
  const eventId = eventIdFromUrl(tab.url);
  const ready = isTargetTab(tab, eventId);
  selection = { tabId: tab.id, id: state?.id, eventId };
  clearTimeout(refresh);
  if (running) refresh = setTimeout(update, Math.max(100, state.expiresAt - Date.now() + 100));

  target.textContent = running || (!state && eventId) ? `対象イベント ${state?.eventId ?? eventId}` : "";
  statusLabel.className = ["error", "unknown"].includes(state?.phase) ? "warning" : "";
  statusLabel.textContent = running ? "監視中" : state?.phase === "done" ? "クリック済み・監視終了" :
    state?.phase === "unknown" ? "クリック結果不明・監視終了" : guarded ? "手動操作中" : "停止中";
  message.textContent = state?.message ?? (ready
    ? "表示中のイベントで指定席の残席発売を監視できます。"
    : "ログイン後、対象イベントの発売スケジュールを開いてください。");
  if (elsewhere) message.textContent += " 別のタブで監視中です。停止はそのタブで行ってください。";

  toggle.textContent = running ? "監視を停止" : "監視を開始";
  toggle.classList.toggle("stop", running);
  toggle.hidden = !!state && !running;
  toggle.disabled = busy || (!running && (!ready || elsewhere || !!state));
  toggle.dataset.action = running ? "stop" : "start";
  reset.hidden = !state || running;
  reset.disabled = busy;
  reset.textContent = guarded ? "全タブの手動操作モードを解除" : "このタブの手動操作モードを解除";
  note.textContent = guarded
    ? "JRAの全タブで確認欄と「次へ進む」を休止中です。申込・購入を終えてから解除してください。次の読み込みから通常に戻ります。"
    : state ? "このタブで確認欄と「次へ進む」を休止中です。停止・解除後は次の読み込みから通常に戻ります。"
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

toggle.addEventListener("click", () => send(toggle.dataset.action));
reset.addEventListener("click", () => send("reset"));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" || changes.manualGuard) update();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === selection?.tabId && (change.status || change.url)) update();
});
update();
