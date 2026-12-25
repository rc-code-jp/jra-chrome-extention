// 定期更新は表示中のページ側で行い、ワーカーの常駐には依存しない。
const REFRESH_SECOND = 5;
const REFRESH_TIME_LABEL = `毎分${String(REFRESH_SECOND).padStart(2, "0")}秒`;
const MONITOR_TIMEOUT_MS = 90_000;
const CLICK_TIMEOUT_MS = 3_000;
// 受付直後の遷移にだけ「おまかせ席選択」を許可する。
const SEAT_TRANSITION_TIMEOUT_MS = 30_000;
// 自動で開いた同じモーダルの「1席」を待ち、注意事項が閉じないときはポップアップの状態を更新する。
const SEAT_AMOUNT_TIMEOUT_MS = 120_000;
const SEAT_NOTICE_WAIT_MS = 10_000;
