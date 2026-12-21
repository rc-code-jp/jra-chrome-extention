const TARGET_URL = "https://jra-tickets.jp/EventDetail.aspx?event=202611130000009039";

function isMonitoring(state) {
  return ["checking", "waiting", "reloading"].includes(state?.phase);
}
