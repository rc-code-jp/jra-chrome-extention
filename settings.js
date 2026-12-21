// 約10秒の更新は表示中のページ側で行い、ワーカーの常駐には依存しない。
const REFRESH_INTERVAL_MS = 10_000;
const MONITOR_TIMEOUT_MS = 90_000;
const CLICK_TIMEOUT_MS = 3_000;
