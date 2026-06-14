// Stable color identity for political entities.
// A given power keeps the SAME hue across every century and every theme;
// the theme only changes saturation / lightness / alpha.

const CURATED = [
  [/rom(an|e)|byzan|latin empire/i, 4],
  [/greek|hellen|macedon|athens|sparta|seleucid|ptole|epirus/i, 205],
  [/pers|achaemen|sasan|parth|media|elam|safavid|qajar/i, 28],
  [/egypt|kush|nubia/i, 44],
  [/(^|\W)(han|tang|song|ming|qin|zhou|shang|sui|jin|wei|chinese|china|qing|xia)(\W|$)/i, 48],
  [/mongol|yuan|horde|ilkhan|timur|chagatai|khanate/i, 174],
  [/ottoman|turk|seljuk|rum/i, 138],
  [/arab|caliph|umayyad|abbasid|rashidun|fatimid|islam|moor|mamluk/i, 152],
  [/india|maurya|gupta|mughal|maratha|chola|delhi|vijayanagara|hindustan/i, 22],
  [/russ|soviet|muscovy|\brus\b|kiev/i, 348],
  [/franc|frank|gaul|caroling|burgund/i, 222],
  [/brit|england|\buk\b|united kingdom|english|scotland|wales|ireland/i, 282],
  [/spa(in|nish)|castile|aragon|iber|al-andalus/i, 50],
  [/portug/i, 96],
  [/german|prussia|holy roman|austria|habsburg|bavaria|saxony/i, 200],
  [/japan|nippon|yamato/i, 356],
  [/aztec|maya|inca|toltec|olmec|mesoamerica|tiwanaku|moche/i, 162],
  [/mali|ghana|songhai|ethiop|axum|kanem|benin|kongo|zimbabwe/i, 36],
  [/united states|america|\busa\b/i, 224],
  [/babylon|assyr|akkad|sumer|hittite|mitanni|phoenicia|carthage|canaan/i, 16],
  [/poland|lithuania|hungary|bohemia|serbia|bulgaria|croat/i, 312],
  [/nether|dutch|holland|belg/i, 30],
  [/scandinav|sweden|norway|denmark|norse|viking|finland/i, 188],
  [/korea|goguryeo|silla|joseon/i, 264],
  [/vietnam|khmer|siam|thai|burma|champa|srivijaya|majapahit|angkor/i, 128],
];

function hashHue(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h % 360;
}

const hueCache = new Map();
export function hueFor(name) {
  if (!name) return 220;
  if (hueCache.has(name)) return hueCache.get(name);
  let hue = null;
  for (const [re, h] of CURATED) {
    if (re.test(name)) { hue = h; break; }
  }
  if (hue === null) hue = hashHue(name);
  hueCache.set(name, hue);
  return hue;
}

function hslToRgb(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))];
}

export function rgba(h, s, l, a) {
  const [r, g, b] = hslToRgb(h, s, l);
  return `rgba(${r},${g},${b},${a})`;
}

export function hex(h, s, l) {
  const [r, g, b] = hslToRgb(h, s, l);
  return "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Color set for a polity name under a given theme palette.
export function polityColors(name, pal) {
  const hue = hueFor(name);
  return {
    cap: rgba(hue, pal.capS, pal.capL, pal.capA),
    capHi: rgba(hue, pal.capS + 12, Math.min(pal.capL + 18, 92), Math.min(pal.capA + 0.3, 1)),
    side: rgba(hue, pal.sideS, pal.sideL, pal.sideA),
    stroke: rgba(hue, pal.strokeS, pal.strokeL, pal.strokeA),
    swatch: hex(hue, pal.capS, Math.min(pal.capL + 8, 70)),
  };
}

// Color per event type (wars, conquests, etc.)
export const EVENT_HUE = {
  war: 0, conquest: 28, founding: 145, collapse: 220, migration: 200, "golden-age": 46,
};
export function eventColor(type, a = 1) {
  const h = EVENT_HUE[type] ?? 0;
  return rgba(h, 85, 58, a);
}
export function eventSwatch(type) {
  const h = EVENT_HUE[type] ?? 0;
  return hex(h, 85, 60);
}
