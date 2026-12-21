// DOM や Chrome API に依存しない、監視対象と操作許可の判定。
const SITE_ORIGIN = "https://jra-tickets.jp";

function eventIdFromUrl(url) {
  const prefix = SITE_ORIGIN + "/EventDetail.aspx?event=";
  if (!url?.startsWith(prefix)) return null;
  const eventId = url.slice(prefix.length);
  return /^[0-9]{18}$/.test(eventId) ? eventId : null;
}

function isMonitoring(state) {
  return ["checking", "waiting", "reloading"].includes(state?.phase);
}

function isTargetTab(tab, eventId) {
  return !!eventId && eventIdFromUrl(tab?.url) === eventId && tab.status === "complete" &&
    !tab.pendingUrl && !tab.discarded;
}

function acceptsReport(state, report, documentId) {
  return isMonitoring(state) && !!documentId && !!state.token && state.token === report.token &&
    (!state.documentId || state.documentId === documentId) &&
    (state.phase !== "reloading" || ["error", "manual"].includes(report.type));
}

function canResume(state, sender, reload) {
  if (!reload || !sender.documentId || eventIdFromUrl(sender.url) !== state.eventId) return false;
  // 新しい文書へ移ったとき、または初期化の応答だけが失われたときに限る。
  if (state.phase === "reloading") return !!state.documentId && state.documentId !== sender.documentId;
  return state.phase === "checking" && state.documentId === sender.documentId;
}

function isVerifiedEntry({ text, href, onclick }, eventId) {
  if (!/^[0-9]{18}$/.test(eventId) || text !== "受付中" || !/^onClickLink\(\)\s*;?$/.test(onclick)) return false;
  // 受付番号は日付やイベントで変わる。重複キー、余分な操作指定、別イベントは許可しない。
  const endpoint = SITE_ORIGIN + "/SeatKindSelect.aspx?";
  if (!href?.startsWith(endpoint)) return false;
  const query = href.slice(endpoint.length);
  const reception = /(?:^|&)reception=([0-9]{4})(?:&|$)/.exec(query)?.[1];
  if (!reception) return false;
  return query === `reception=${reception}&event=${eventId}` ||
    query === `event=${eventId}&reception=${reception}`;
}

if (typeof module !== "undefined") {
  module.exports = { eventIdFromUrl, isMonitoring, isTargetTab, acceptsReport, canResume, isVerifiedEntry };
}
