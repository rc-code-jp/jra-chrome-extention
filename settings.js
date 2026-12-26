// 定期更新は表示中のページ側で行い、ワーカーの常駐には依存しない。
const REFRESH_SECONDS = [0, 5, 10];
const REFRESH_TIME_LABEL = "毎分" + REFRESH_SECONDS.map(second => `${String(second).padStart(2, "0")}秒`).join("・");
const MONITOR_TIMEOUT_MS = 90_000;
const CLICK_TIMEOUT_MS = 3_000;
// 受付直後の遷移にだけ「おまかせ席選択」を許可する。
const SEAT_TRANSITION_TIMEOUT_MS = 30_000;
// 自動で開いた同じモーダルの「1席」を待ち、注意事項が閉じないときはポップアップの状態を更新する。
const SEAT_AMOUNT_TIMEOUT_MS = 120_000;
const SEAT_NOTICE_WAIT_MS = 10_000;
// 閉じる演出が終わってから席数を選ぶまでの待ち時間。
const SEAT_NOTICE_SETTLE_MS = 500;

// 画面の時計とログは、更新判定と同じ端末の時刻で表示する。
function formatLocalTime(timestamp) {
  const date = new Date(timestamp);
  return date.toTimeString().slice(0, 8) + "." + String(date.getMilliseconds()).padStart(3, "0");
}
