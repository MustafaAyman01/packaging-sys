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

function getContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!ctx || ctx.state === "closed") ctx = new AudioCtx();
  return ctx;
}

function beep(audio) {
  // هامش صغير للبداية + مدة وصوت كفاية عشان سماعات اللاب ما تبلعش النغمة
  const t = audio.currentTime + 0.02;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "triangle";
  osc.frequency.value = 1046;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.35, t + 0.01);
  gain.gain.setValueAtTime(0.35, t + 0.12);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + 0.22);
}

// بيفتح الصوت مع أول ضغطة/زرار، قبل أول مسح
export function unlockScanSound() {
  try {
    const audio = getContext();
    if (audio && audio.state !== "running") audio.resume().catch(() => {});
  } catch {
    /* الصوت إضافة اختيارية */
  }
}

// لازم تتنادى من تفاعل المستخدم (Enter/ضغطة) عشان المتصفح يسمح بالصوت
export function playScanSound() {
  try {
    const audio = getContext();
    if (!audio) return;
    if (audio.state === "running") return beep(audio);
    // النغمة تتجدول بعد ما الصوت يشتغل فعلاً، مش وهو لسه موقوف
    audio
      .resume()
      .then(() => beep(audio))
      .catch(() => {});
  } catch {
    /* الصوت إضافة اختيارية */
  }
}
