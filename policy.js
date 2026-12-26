// DOM や Chrome API に依存しない、監視対象と操作許可の判定。
const SITE_ORIGIN = "https://jra-tickets.jp";

function eventIdFromUrl(url) {
  const prefix = SITE_ORIGIN + "/EventDetail.aspx?event=";
  if (!url?.startsWith(prefix)) return null;
  const eventId = url.slice(prefix.length);
  return /^[0-9]{18}$/.test(eventId) ? eventId : null;
}

function isMonitoring(state) {
  return ["starting", "checking", "waiting", "reloading"].includes(state?.phase);
}

function isTargetTab(tab, eventId) {
  return !!eventId && eventIdFromUrl(tab?.url) === eventId && tab.status === "complete" &&
    !tab.pendingUrl && !tab.discarded;
}

function acceptsReport(state, report, documentId) {
  if (!isMonitoring(state) || !documentId || !state.token || state.token !== report.token) return false;
  // 開始時の古い画面では、更新の依頼と停止につながる報告だけを受け付ける。
  if (state.phase === "starting") return ["reload", "error", "manual"].includes(report.type);
  return state.documentId === documentId &&
    (state.phase !== "reloading" || ["error", "manual"].includes(report.type));
}

function canResume(state, sender, reload) {
  if (!reload || !sender.documentId || eventIdFromUrl(sender.url) !== state.eventId) return false;
  // 新しい文書へ移ったとき、または初期化の応答だけが失われたときに限る。
  if (state.phase === "reloading") return !!state.documentId && state.documentId !== sender.documentId;
  return state.phase === "checking" && state.documentId === sender.documentId;
}

function isVerifiedEntry({ text, href, onclick }, eventId) {
  return text === "受付中" && /^onClickLink\(\)\s*;?$/.test(onclick) && !!receptionFromUrl(href, eventId);
}

function receptionFromUrl(href, eventId) {
  // 受付番号は日付やイベントで変わる。重複キー、余分な操作指定、別イベントは許可しない。
  const endpoint = SITE_ORIGIN + "/SeatKindSelect.aspx?";
  if (!/^[0-9]{18}$/.test(eventId) || !href?.startsWith(endpoint)) return null;
  const query = href.slice(endpoint.length);
  const reception = /(?:^|&)reception=([0-9]{4})(?:&|$)/.exec(query)?.[1];
  if (!reception) return null;
  if (query === `reception=${reception}&event=${eventId}` ||
      query === `event=${eventId}&reception=${reception}`) return reception;
  return null;
}

function isSeatDestination(seat, url) {
  return !!seat?.reception && receptionFromUrl(url, seat.eventId) === seat.reception;
}

function canOpenSeat(seat, sender, navigate, now) {
  return seat?.step === "open" && navigate === true && isSeatDestination(seat, sender.url) && now < seat.expiresAt &&
    !!seat.sourceDocumentId && !!sender.documentId && sender.documentId !== seat.sourceDocumentId;
}

function matchesSeatAttempt(seat, sender, token, now) {
  return !!token && seat?.token === token &&
    !!sender.documentId && sender.documentId === seat.documentId &&
    isSeatDestination(seat, sender.url) && now < seat.expiresAt;
}

function canSelectAmount(seat, sender, token, now) {
  return seat?.step === "amount" && matchesSeatAttempt(seat, sender, token, now);
}

function canRetrySeat(seat, sender, token, now) {
  return seat?.step === "result" && matchesSeatAttempt(seat, sender, token, now);
}

// 空白・引用符・末尾のセミコロンは許容する。空の引数を伴う単一の呼び出しに限定する。
function seatPostBackTarget(href) {
  return /^\s*javascript:\s*__doPostBack\s*\(\s*(['"])([A-Za-z0-9_$]+)\1\s*,\s*(['"])\3\s*\)\s*;?\s*$/.exec(href)?.[2];
}

// 席種と席数は別の繰り返し項目。席数の位置は固定せず、同じ行の隠し項目と照合する。
function isOneSeatLink({ text, value, radioId, name, href, destination }) {
  if (text !== "1席" || value !== "1") return false;
  // 生のリンクを受け取った場合は必ず解析する。画面側で照合済みなら送信先だけを渡せる。
  if (href !== undefined) destination = seatPostBackTarget(href);
  const row = /^modal_open_0*(\d+)$/.exec(radioId)?.[1];
  const amount = /^(ctl\d+\$Main\$SeatListItemRepeater\$ctl0*(\d+)\$SeatListItem\$SeatAmountRepeater\$ctl\d+\$SeatAmountLinkButton)\$HdnAmount$/.exec(name);
  return !!amount && row === amount[2] && destination === amount[1] + "$LinkButton";
}

function isEligibleSeat(name, rowText, stock) {
  if (!name?.trim() || !["seat_few", "seat_vacant"].includes(stock)) return false;
  // 席名の末尾や注意書き、全角・半角、文字間に改行がある表記も除外する。
  const text = (name + rowText).normalize("NFKC").replace(/[\s\u200b-\u200d]/g, "");
  return !/車(?:椅子|[いイ][すス])|♿/.test(text);
}

if (typeof module !== "undefined") {
  module.exports = {
    eventIdFromUrl, isMonitoring, isTargetTab, acceptsReport, canResume, isVerifiedEntry,
    receptionFromUrl, canOpenSeat, canSelectAmount, canRetrySeat, isOneSeatLink, isEligibleSeat
  };
}
