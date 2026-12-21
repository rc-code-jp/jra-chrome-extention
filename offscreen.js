let audio;
let nextStart = 0;

async function playNotificationSound() {
  audio ??= new AudioContext();
  if (audio.state !== "running") {
    // 再生がブロックされても、テスト通知の応答を待たせ続けない。
    await Promise.race([audio.resume(), new Promise(resolve => setTimeout(resolve, 2000))]);
    if (audio.state !== "running") return { ok: false };
  }

  // 連続した通知が重ならないよう、直前の3連音が終わってから鳴らす。
  const start = Math.max(audio.currentTime + 0.02, nextStart);
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.connect(gain).connect(audio.destination);
  for (let i = 0; i < 3; i++) {
    const at = start + i * 0.2;
    oscillator.frequency.setValueAtTime(i === 2 ? 1174.66 : 880, at);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.2, at + 0.008);
    gain.gain.setValueAtTime(0.2, at + 0.1);
    gain.gain.linearRampToValueAtTime(0, at + 0.15);
  }
  oscillator.start(start);
  oscillator.stop(start + 0.56);
  nextStart = start + 0.7;
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type !== "playNotificationSound" || sender.id !== chrome.runtime.id || sender.tab) return;
  playNotificationSound().then(respond, () => respond({ ok: false }));
  return true;
});
