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

// 同じ「お知らせ」でも、席種別の注意事項や申込時の確認は対象外。
function isEventNotice({ title, detail, confirmation, next }) {
  return title === "お知らせ" && confirmation === "注意事項を確認しました" && next === "次へ進む" &&
    detail.includes("日本中央競馬会の同意のない有償譲渡を禁止します") &&
    detail.includes("指定席の転売・譲渡・不正購入は禁止されています");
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

function canSelectAmount(seat, sender, token, now) {
  return seat?.step === "amount" && !!token && seat.token === token &&
    !!sender.documentId && sender.documentId === seat.documentId &&
    isSeatDestination(seat, sender.url) && now < seat.expiresAt;
}

// グループ席の「1セット」も隠し項目の値が 1 になる。表示と送信先の両方を照合する。
function isOneSeatLink({ text, value, radioId, name, href }) {
  if (text !== "1席" || value !== "1") return false;
  const row = /^modal_open_([0-9]+)$/.exec(radioId)?.[1];
  if (!row || !name) return false;
  const prefix = `ctl00$Main$SeatListItemRepeater$ctl${row.padStart(2, "0")}$SeatListItem$SeatAmountRepeater$`;
  if (!name.startsWith(prefix) || !/^ctl[0-9]+\$SeatAmountLinkButton\$HdnAmount$/.test(name.slice(prefix.length))) {
    return false;
  }
  const target = name.replace(/\$HdnAmount$/, "$LinkButton");
  return href === `javascript:__doPostBack('${target}','')`;
}

function isEligibleSeat(name, rowText, stock) {
  if (!name?.trim() || !["seat_few", "seat_vacant"].includes(stock)) return false;
  // 席名の末尾や注意書き、全角・半角、文字間に改行がある表記も除外する。
  const text = (name + rowText).normalize("NFKC").replace(/[\s\u200b-\u200d]/g, "");
  return !/車(?:椅子|[いイ][すス])|♿/.test(text);
}

if (typeof module !== "undefined") {
  module.exports = {
    eventIdFromUrl, isMonitoring, isEventNotice, isTargetTab, acceptsReport, canResume, isVerifiedEntry,
    receptionFromUrl, canOpenSeat, canSelectAmount, isOneSeatLink, isEligibleSeat
  };
}
