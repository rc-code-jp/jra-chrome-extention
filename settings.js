// 約10秒の更新は表示中のページ側で行い、ワーカーの常駐には依存しない。
const REFRESH_INTERVAL_MS = 10_000;
const MONITOR_TIMEOUT_MS = 90_000;
const CLICK_TIMEOUT_MS = 3_000;
// 受付直後の遷移にだけ「おまかせ席選択」を許可する。
const SEAT_TRANSITION_TIMEOUT_MS = 30_000;
// 注意事項を手動で確認する間だけ、同じモーダルの「1席」を待つ。
const SEAT_AMOUNT_TIMEOUT_MS = 120_000;
