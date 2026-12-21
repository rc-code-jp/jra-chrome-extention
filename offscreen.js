let audio;
let fanfare;
let nextStart = 0;

async function loadFanfare() {
  const response = await fetch("fanfare.wav");
  if (!response.ok) throw new Error("ファンファーレを読み込めませんでした。");
  return audio.decodeAudioData(await response.arrayBuffer());
}

async function playNotificationSound() {
  audio ??= new AudioContext();
  if (audio.state !== "running") {
    // 再生がブロックされても、テスト通知の応答を待たせ続けない。
    await Promise.race([audio.resume(), new Promise(resolve => setTimeout(resolve, 2000))]);
    if (audio.state !== "running") return { ok: false };
  }

  // 同時に通知が来ても音源の読み込みは共有し、失敗した場合は次の通知で再試行する。
  fanfare ??= loadFanfare().catch(error => {
    fanfare = null;
    throw error;
  });
  const buffer = await fanfare;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);

  // 余韻が終わってから次の通知音を鳴らす。
  const start = Math.max(audio.currentTime + 0.02, nextStart);
  source.start(start);
  nextStart = start + buffer.duration + 0.1;
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type !== "playNotificationSound" || sender.id !== chrome.runtime.id || sender.tab) return;
  playNotificationSound().then(respond, () => respond({ ok: false }));
  return true;
});
