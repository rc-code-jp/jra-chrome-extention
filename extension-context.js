// 拡張の再読み込み後も、開いたままのタブでは古いタイマーやイベントが動く。
const extensionContext = (() => {
  let invalidated = false;

  function active() {
    if (invalidated) return false;
    try {
      invalidated = !chrome.runtime?.id;
    } catch {
      invalidated = true;
    }
    return !invalidated;
  }

  // sendMessage が Promise を返す前に投げた例外も、呼び出し側で同じように扱う。
  async function send(message) {
    if (!active()) return null;
    try {
      const result = await chrome.runtime.sendMessage(message);
      return active() ? result : null;
    } catch (error) {
      if (!error?.message?.includes("Extension context invalidated")) throw error;
      invalidated = true;
      return null;
    }
  }

  return { active, send };
})();
