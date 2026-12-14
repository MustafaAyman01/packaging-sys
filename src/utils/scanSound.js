// صوت تأكيد قصير بـ Web Audio — بدون ملفات خارجية. أي خطأ بيتجاهل بهدوء.
const MUTE_KEY = "pos_scan_sound_muted";
let ctx = null;

export function readMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveMuted(muted) {
  try {
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    /* التخزين المحلي مش متاح */
  }
}

// لازم تتنادى من تفاعل المستخدم (Enter/ضغطة) عشان المتصفح يسمح بالصوت
export function playScanSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    ctx = ctx || new AudioCtx();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.1);
  } catch {
    /* الصوت إضافة اختيارية */
  }
}
