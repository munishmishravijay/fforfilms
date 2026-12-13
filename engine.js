// Fforfilms render engine: draws one 1080x1920 frame of any style at timeline time t.
export const W = 1080, H = 1920;

export const LAYOUT = {
  red:   { box: { x: 15, y: 628, w: 1050, h: 590, r: 28 }, filter: 'contrast(1.18) saturate(1.15)' },
  black: { box: { x: 43, y: 562, w: 994, h: 796, r: 12 }, filter: 'contrast(1.12) saturate(1.1) sepia(0.06)' },
  dual:  {
    top:    { x: 55, y: 195, w: 964, h: 798, r: 45 },
    bottom: { x: 55, y: 1015, w: 964, h: 800, r: 45 },
    single: { x: 87, y: 303, w: 900, h: 1316, r: 45 },
    filter: 'contrast(1.08) saturate(1.05)',
  },
};

const YELLOW = 'rgb(255,228,0)', RED_KW = 'rgb(255,45,45)', BLACK_RED = 'rgb(210,20,25)', CRIMSON = 'rgb(211,0,70)';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const easeOut = x => 1 - Math.pow(1 - clamp(x, 0, 1), 3);

export function rr(c, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

function mk(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }

// ---------- source drawing (cover crop with zoom + focus) ----------
function cropRect(sw, sh, bw, bh, z, fx, fy, base, py = 0.5) {
  const bx = base ? base.x : 0, by = base ? base.y : 0, bwid = base ? base.w : sw, bhei = base ? base.h : sh;
  const ba = bw / bh; let cw, ch;
  if (bwid / bhei > ba) { ch = bhei; cw = ch * ba; } else { cw = bwid; ch = cw / ba; }
  cw /= z; ch /= z;
  let sx = bx + fx * bwid - cw / 2, sy = by + fy * bhei - ch * py;
  sx = clamp(sx, bx, bx + bwid - cw); sy = clamp(sy, by, by + bhei - ch);
  return [sx, sy, cw, ch];
}

function videoBase(S) {
  const c = S.crop || { t: 0, b: 0, l: 0, r: 0 };
  const x = S.vw * c.l / 100, y = S.vh * c.t / 100;
  return { x, y, w: S.vw * (1 - (c.l + c.r) / 100), h: S.vh * (1 - (c.t + c.b) / 100) };
}

// Face position (base-normalized) at timeline time t from the face track; who = 'prim' | 'sec'
export function trackAt(S, t, who = 'prim') {
  const tr = S.track; if (!tr || S.autoFrame === false) return null;
  const i = Math.round((S.trimIn + t - tr.t0) / tr.step), p = tr[who]?.[Math.max(0, Math.min(tr[who].length - 1, i))];
  if (!p) return null;
  const b = videoBase(S);
  return { fx: (p.x * S.vw - b.x) / b.w, fy: (p.y * S.vh - b.y) / b.h, s: p.s };
}

function drawVideo(c, S, box, z, fx, fy, filter, py = 0.5) {
  if (!S.vid || !S.vw) { c.fillStyle = '#222'; c.fillRect(box.x, box.y, box.w, box.h); return; }
  const [sx, sy, sw, sh] = cropRect(S.vw, S.vh, box.w, box.h, z, fx, fy, videoBase(S), py);
  c.save(); c.filter = S.lite ? 'none' : (filter || 'none');
  try { c.drawImage(S.vid, sx, sy, sw, sh, box.x, box.y, box.w, box.h); } catch (e) {}
  c.restore();
}

function drawImgCover(c, img, box, z = 1, fx = 0.5, fy = 0.5) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const [sx, sy, sw, sh] = cropRect(w, h, box.w, box.h, z, fx, fy);
  c.drawImage(img, sx, sy, sw, sh, box.x, box.y, box.w, box.h);
}

// ---------- text helpers ----------
// "*WORD*" markup -> [{t, kw}]
export function parseMarks(str) {
  const out = []; const re = /\*([^*]+)\*|([^*]+)/g; let m;
  while ((m = re.exec(str || ''))) {
    const seg = m[1] ?? m[2], kw = !!m[1];
    for (const w of seg.split(/(\s+)/)) if (w.trim()) out.push({ t: w, kw });
  }
  return out;
}

function font(weight, size, fam = 'Poppins') { return `${weight} ${size}px "${fam}", sans-serif`; }

// ---------- fonts + caption styles ----------
export const FONTS = { 'Poppins': 800, 'Montserrat': 900, 'Anton': 400, 'Bebas Neue': 400, 'Oswald': 700, 'Bangers': 400, 'Archivo Black': 400,
  'Mukta': 800, 'Noto Sans Devanagari': 800, 'Playfair Display': 900, 'Inter': 800 };
export const CAPTION_PRESETS = {
  house: 'House (style default)', pop: 'Word pop', outline: 'Bold outline', box: 'Karaoke box', neon: 'Neon glow', bar: 'Dark bar', minimal: 'Clean minimal',
};
const capDefaults = { red: { preset: 'pop', y: 1135, size: 92, font: 'Poppins', weight: 800, upper: true },
  black: { preset: 'minimal', y: 1290, size: 50, font: 'Poppins', weight: 600, upper: false },
  dual: { preset: 'minimal', y: 1360, size: 46, font: 'Poppins', weight: 600, upper: false } };

function capConfig(S) {
  const d = capDefaults[S.style] || capDefaults.red, u = S.cap || {};
  const preset = !u.preset || u.preset === 'house' ? d.preset : u.preset;
  const fam = u.font && u.font !== 'auto' ? u.font : d.font;
  const weight = u.font && u.font !== 'auto' ? FONTS[fam] || 800 : (preset === d.preset ? d.weight : (preset === 'minimal' ? 600 : 800));
  let size = d.size;
  if (preset !== d.preset) size = preset === 'minimal' ? 54 : preset === 'bar' ? 60 : 84;
  size *= u.scale || 1;
  const upper = u.upper === 'on' ? true : u.upper === 'off' ? false : (preset === d.preset ? d.upper : !['minimal', 'bar'].includes(preset));
  return { preset, fam, weight, size, upper, y: d.y + (+u.dy || 0), accent: u.accent || '#ffe400', kw: u.kwColor || '#ff2d2d' };
}

function lum(hex) { const n = parseInt(String(hex).replace('#', ''), 16); return ((n >> 16) * .299 + ((n >> 8) & 255) * .587 + (n & 255) * .114) / 255; }

function captions(c, S, t) {
  const ch = activeChunk(S.subs, t); if (!ch || !ch.words.length) return;
  const k = capConfig(S);
  const words = ch.words.map(w => ({ ...w, t: k.upper ? w.t.toUpperCase() : w.t }));
  let size = k.size; c.font = font(k.weight, size, k.fam);
  const sp = () => c.measureText(' ').width;
  const total = () => words.reduce((a, w) => a + c.measureText(w.t).width, 0) + sp() * (words.length - 1);
  while (total() > 980 && size > 24) { size -= 2; c.font = font(k.weight, size, k.fam); }
  let ai = 0; words.forEach((w, i) => { if (t >= w.s) ai = i; });
  const fade = clamp((t - ch.start) / .1, 0, 1);
  const tw = total(); let x = (W - tw) / 2; const cy = k.y;
  c.save(); c.textBaseline = 'middle'; c.lineJoin = 'round';
  if (k.preset === 'bar') {
    const ph = size * 1.5; rr(c, x - 28, cy - ph / 2, tw + 56, ph, 18);
    c.globalAlpha = .72 * fade; c.fillStyle = '#000'; c.fill(); c.globalAlpha = 1;
  }
  if (k.preset === 'minimal') {
    c.globalAlpha = fade; c.translate(540, cy); c.scale(.96 + .04 * fade, .96 + .04 * fade); c.translate(-540, -cy);
  }
  words.forEach((w, i) => {
    const ww = c.measureText(w.t).width, active = i === ai;
    let col = '#fff';
    c.save(); c.translate(x + ww / 2, cy);
    if (k.preset === 'pop') {
      const pop = active ? 1 + .18 * (1 - clamp((t - w.s) / .09, 0, 1)) : 1; c.scale(pop, pop);
      c.lineWidth = size * .13; c.strokeStyle = '#000'; c.strokeText(w.t, -ww / 2, 0);
      col = w.kw ? k.kw : active ? k.accent : '#fff';
    } else if (k.preset === 'outline') {
      c.lineWidth = size * .16; c.strokeStyle = '#000'; c.strokeText(w.t, -ww / 2, 0);
      col = w.kw ? k.kw : active ? k.accent : '#fff';
    } else if (k.preset === 'box') {
      if (active) {
        const grow = 1 + .08 * (1 - clamp((t - w.s) / .12, 0, 1));
        c.scale(grow, grow); rr(c, -ww / 2 - 16, -size * .62, ww + 32, size * 1.24, 14);
        c.fillStyle = w.kw ? k.kw : k.accent; c.fill();
        col = lum(w.kw ? k.kw : k.accent) > .6 ? '#000' : '#fff';
      } else { c.shadowColor = 'rgba(0,0,0,.85)'; c.shadowBlur = 12; col = '#fff'; }
    } else if (k.preset === 'neon') {
      c.shadowColor = w.kw ? k.kw : k.accent; c.shadowBlur = active ? 34 : 18;
      col = active ? k.accent : '#fff';
      c.fillStyle = col; c.fillText(w.t, -ww / 2, 0);
    } else if (k.preset === 'bar') {
      col = w.kw ? k.kw : active ? k.accent : '#fff';
    } else { // minimal
      c.shadowColor = 'rgba(0,0,0,0.85)'; c.shadowBlur = 14; c.shadowOffsetY = 2; col = '#fff';
    }
    c.fillStyle = col; c.fillText(w.t, -ww / 2, 0);
    c.restore();
    x += ww + sp();
  });
  c.restore();
}

function progressBar(c, S, t, y) {
  if (!S.pbar) return;
  const p = clamp(t / Math.max(.1, totalDuration(S)), 0, 1);
  c.fillStyle = 'rgba(255,255,255,0.18)'; c.fillRect(0, y, W, 10);
  c.fillStyle = (S.cap && S.cap.accent) || '#ffe400'; c.fillRect(0, y, W * p, 10);
}
function hlFont(S, defFam, defW) { const f = S.hlFont && S.hlFont !== 'auto' ? S.hlFont : defFam; return [f, f === defFam ? defW : FONTS[f] || 800]; }

function fitSize(c, text, weight, size, maxW, fam, spacing = 0) {
  let s = size;
  for (; s > 12; s -= 2) { c.font = font(weight, s, fam); if (c.measureText(text).width + spacing * text.length <= maxW) break; }
  return s;
}

// ---------- caches ----------
const cache = new Map();
function cached(key, make) { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); }
export function clearCache(prefix) { for (const k of [...cache.keys()]) if (!prefix || k.startsWith(prefix)) cache.delete(k); }

function redBackground() {
  return cached('redbg', () => {
    const cv = mk(W, H), c = cv.getContext('2d');
    c.fillStyle = 'rgb(10,10,12)'; c.fillRect(0, 0, W, H);
    c.strokeStyle = 'rgba(255,255,255,0.055)'; c.lineWidth = 2;
    for (let x = 0; x <= W; x += 135) { c.beginPath(); c.moveTo(x + .5, 0); c.lineTo(x + .5, H); c.stroke(); }
    for (let y = 0; y <= H; y += 135) { c.beginPath(); c.moveTo(0, y + .5); c.lineTo(W, y + .5); c.stroke(); }
    const g = c.createRadialGradient(540, 1560, 40, 540, 1560, 900);
    g.addColorStop(0, 'rgba(170,18,18,0.85)'); g.addColorStop(.45, 'rgba(170,18,18,0.35)'); g.addColorStop(1, 'rgba(170,18,18,0)');
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    const v = c.createRadialGradient(540, 960, 500, 540, 960, 1250);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.75)');
    c.fillStyle = v; c.fillRect(0, 0, W, H);
    return cv;
  });
}

// Blurred, darkened cover of an image sized to a box (behind fit-to-height cutaways)
function blurCover(img, box, id) {
  return cached(`blur:${id}:${box.w}x${box.h}`, () => {
    const cv = mk(box.w, box.h), c = cv.getContext('2d');
    c.filter = 'blur(26px) brightness(0.45)';
    drawImgCover(c, img, { x: -40, y: -40, w: box.w + 80, h: box.h + 80 });
    return cv;
  });
}

// Hero cut-out + red rim glow, pre-sized to 1060 wide
function heroAssets(item) {
  return cached(`hero:${item.id}:${item.cut ? 1 : 0}`, () => {
    const img = item.img, iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const w = 1060, h = Math.round(ih * w / iw);
    const pic = mk(w, h); pic.getContext('2d').drawImage(img, 0, 0, w, h);
    let glow = null;
    if (item.cut) {
      const pad = 90; glow = mk(w + pad * 2, h + pad * 2);
      const sil = mk(w + pad * 2, h + pad * 2), s = sil.getContext('2d');
      s.drawImage(pic, pad, pad);
      s.globalCompositeOperation = 'source-in'; s.fillStyle = 'rgb(255,30,20)'; s.fillRect(0, 0, sil.width, sil.height);
      const g = glow.getContext('2d');
      // dilate ~15px by stamping around, then blur ~28px
      const dil = mk(sil.width, sil.height), d = dil.getContext('2d');
      for (let a = 0; a < 16; a++) d.drawImage(sil, Math.cos(a / 16 * 6.283) * 15, Math.sin(a / 16 * 6.283) * 15);
      g.filter = 'blur(28px)'; g.drawImage(dil, 0, 0); g.drawImage(dil, 0, 0);
      g.filter = 'none'; g.globalAlpha = .9; g.drawImage(dil, 0, 0);
    }
    return { pic, glow, w, h, pad: 90 };
  });
}

// ---------- shared pieces ----------
function watermark(c, box, corner, size, alpha = 1, weight = 700, pos = 'top') {
  c.save(); c.font = font(weight, size); c.textBaseline = 'top';
  const tw = c.measureText('Fforfilms').width, m = 22;
  const x = corner === 'left' ? box.x + m + 6 : box.x + box.w - tw - m - 6;
  const y = pos === 'top' ? box.y + m : box.y + box.h - size - m - 8;
  c.globalAlpha = alpha; c.lineJoin = 'round'; c.lineWidth = 6; c.strokeStyle = 'rgba(0,0,0,0.7)';
  c.strokeText('Fforfilms', x, y); c.fillStyle = '#fff'; c.fillText('Fforfilms', x, y);
  c.restore();
}

function activeChunk(subs, t) {
  for (const s of subs || []) if (t >= s.start && t < s.end) return s;
  return null;
}

// Zoom/focus at time t
function zoomAt(S, t, hard) {
  const base = S.frame || { fx: .5, fy: .42, z: 1 };
  const tk = trackAt(S, t);
  let z = base.z || 1, fx = tk ? tk.fx : base.fx, fy = tk ? tk.fy : base.fy, py = tk ? 0.4 : 0.5;
  for (const k of S.zooms || []) {
    if (t < k.start - .4 || t > k.end + .4) continue;
    let w;
    if (hard) w = t >= k.start && t < k.end ? 1 : 0;
    else w = Math.min(smooth((t - k.start) / .35 + 0.0001), smooth((k.end - t) / .35));
    if (w <= 0) continue;
    z = z * (1 + (k.scale - 1) * w);
    if (!tk) fx = fx + ((k.fx ?? base.fx) - fx) * w;
  }
  return { z, fx, fy, py };
}

function imgById(S, id) { return (S.images || []).find(i => i.id === id) || (S.images || [])[id] || null; }
function cutawayAt(S, t) {
  for (const k of S.cutaways || []) if (t >= k.start && t < k.end) return k;
  return null;
}

// ---------- RED STYLE ----------
function drawRed(c, S, t, dur) {
  const L = LAYOUT.red, box = L.box;
  c.drawImage(redBackground(), 0, 0);

  // hero image at bottom (drawn before the clip box)
  const hero = imgById(S, S.heroId);
  if (hero) {
    const a = heroAssets(hero), zz = 1 + 0.07 * clamp(t / Math.max(dur, 1), 0, 1);
    const top = box.y + box.h + 8;
    c.save();
    c.translate(540, top); c.scale(zz, zz); c.translate(-540, -top);
    if (hero.cut) {
      c.globalCompositeOperation = 'lighter'; c.globalAlpha = .85;
      c.drawImage(a.glow, 10 - a.pad, top - a.pad);
      c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;
      c.drawImage(a.pic, 10, top);
    } else {
      // plain photo: cover the bottom area and fade its edges into the background
      const area = { x: 0, y: top, w: W, h: H - top };
      const tmp = cached(`heroflat:${hero.id}`, () => {
        const cv = mk(area.w, area.h), g = cv.getContext('2d');
        drawImgCover(g, hero.img, { x: 0, y: 0, w: area.w, h: area.h }, 1, .5, .3);
        g.globalCompositeOperation = 'destination-in';
        const m = g.createLinearGradient(0, 0, 0, 140); m.addColorStop(0, 'rgba(0,0,0,0)'); m.addColorStop(1, '#000');
        g.fillStyle = m; g.fillRect(0, 0, area.w, area.h);
        const s = g.createLinearGradient(0, 0, area.w, 0);
        s.addColorStop(0, 'rgba(0,0,0,0)'); s.addColorStop(.12, '#000'); s.addColorStop(.88, '#000'); s.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = s; g.fillRect(0, 0, area.w, area.h);
        return cv;
      });
      c.drawImage(tmp, 0, top);
    }
    c.restore();
  }

  // info cards (rotate with fades)
  const cards = (S.cards || []).filter(k => k.label || k.text);
  if (cards.length) {
    const seg = dur / cards.length, i = Math.min(cards.length - 1, Math.floor(t / seg));
    const lt = t - i * seg;
    const alpha = Math.min(1, lt / .35, cards.length > 1 ? (seg - lt) / .35 : 9, i === cards.length - 1 ? 9 : 9);
    infoCard(c, cards[i], clamp(alpha, 0, 1));
  }

  // headline (3 lines)
  headlineRed(c, S.headline || '', S);

  // clip box
  c.save(); rr(c, box.x, box.y, box.w, box.h, box.r); c.clip();
  const zf = zoomAt(S, t, false);
  drawVideo(c, S, box, zf.z, zf.fx, zf.fy, L.filter, zf.py);
  const cut = cutawayAt(S, t);
  if (cut) {
    const item = imgById(S, cut.img);
    if (item) {
      const a = clamp(Math.min((t - cut.start) / .25, (cut.end - t) / .25), 0, 1);
      c.globalAlpha = a;
      c.drawImage(blurCover(item.img, box, item.id), box.x, box.y);
      const p = 1 + .05 * clamp((t - cut.start) / Math.max(.1, cut.end - cut.start), 0, 1);
      const iw = item.img.naturalWidth || item.img.width, ih = item.img.naturalHeight || item.img.height;
      let h = box.h * p, w = iw * h / ih;
      if (w > box.w * p) { w = box.w * p; h = ih * w / iw; }
      c.drawImage(item.img, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
      c.globalAlpha = 1;
    }
  }
  c.restore();
  watermark(c, box, S.wm || 'right', 32);

  // subtitles: word pop
  progressBar(c, S, t, box.y + box.h + 4);
  if (!S._noSubs) captions(c, S, t);
}

function infoCard(c, card, alpha) {
  if (alpha <= 0) return;
  c.save(); c.globalAlpha = alpha;
  const label = (card.label || '').toUpperCase(), text = (card.text || '').toUpperCase();
  let ls = 28, ts = 34, chipW, textW, total;
  for (let k = 0; k < 12; k++) {
    c.font = font(700, ls); chipW = c.measureText(label).width + 36;
    c.font = font(700, ts); textW = c.measureText(text).width;
    total = 14 + chipW + 18 + textW + 30;
    if (total <= 1040) break; ls -= 2; ts -= 2;
  }
  const h = 76, x = (W - total) / 2, y = 280;
  rr(c, x, y, total, h, h / 2); c.fillStyle = 'rgba(14,12,14,0.92)'; c.fill();
  c.lineWidth = 3; c.strokeStyle = 'rgb(220,25,30)'; c.stroke();
  rr(c, x + 12, y + 12, chipW, h - 24, (h - 24) / 2); c.fillStyle = 'rgb(220,25,30)'; c.fill();
  c.textBaseline = 'middle'; c.fillStyle = '#fff'; c.font = font(700, ls);
  c.fillText(label, x + 12 + 18, y + h / 2 + 2);
  c.fillStyle = YELLOW; c.font = font(700, ts);
  c.fillText(text, x + 12 + chipW + 18, y + h / 2 + 2);
  c.restore();
}

function wrapWords(c, words, maxW, maxLines) {
  const lines = [[]]; let cur = 0;
  for (const w of words) {
    const add = c.measureText((lines.at(-1).length ? ' ' : '') + w.t).width;
    if (cur + add > maxW && lines.at(-1).length && lines.length < maxLines) { lines.push([w]); cur = c.measureText(w.t).width; }
    else { lines.at(-1).push(w); cur += add; }
  }
  return lines;
}

function headlineRed(c, raw, S) {
  if (!raw.trim()) return;
  let size = 66, lines;
  const [hf, hw] = hlFont(S, 'Poppins', 700);
  const parts = raw.toUpperCase().split('/').map(s => parseMarks(s.trim())).filter(l => l.length);
  for (; size >= 40; size -= 2) {
    c.font = font(hw, size, hf);
    lines = parts.length > 1 ? parts : wrapWords(c, parts[0] || [], 1030, 3);
    const widest = Math.max(...lines.map(l => c.measureText(l.map(w => w.t).join(' ')).width));
    if (widest <= 1040 && lines.length <= 3) break;
  }
  const pitch = Math.round(size * 70 / 66);
  c.save(); c.textBaseline = 'top'; c.lineJoin = 'round';
  lines.slice(0, 3).forEach((l, i) => {
    const sp = c.measureText(' ').width;
    const total = l.reduce((a, w) => a + c.measureText(w.t).width, 0) + sp * (l.length - 1);
    let x = (W - total) / 2; const y = 392 + i * pitch;
    for (const w of l) {
      c.lineWidth = 6; c.strokeStyle = '#000'; c.strokeText(w.t, x, y);
      c.fillStyle = w.kw ? YELLOW : '#fff'; c.fillText(w.t, x, y);
      x += c.measureText(w.t).width + sp;
    }
  });
  c.restore();
}

function subsRed(c, ch, t) {
  const words = ch.words.map(w => ({ ...w, t: w.t.toUpperCase() }));
  let size = 92; c.font = font(800, size);
  const sp = () => c.measureText(' ').width;
  let total = () => words.reduce((a, w) => a + c.measureText(w.t).width, 0) + sp() * (words.length - 1);
  while (total() > 1000 && size > 40) { size -= 4; c.font = font(800, size); }
  let ai = -1;
  words.forEach((w, i) => { if (t >= w.s) ai = i; });
  if (ai < 0) ai = 0;
  const cy = 1135; let x = (W - total()) / 2;
  c.save(); c.textBaseline = 'middle'; c.lineJoin = 'round';
  words.forEach((w, i) => {
    const ww = c.measureText(w.t).width;
    const active = i === ai;
    const pop = active ? 1 + .18 * (1 - clamp((t - w.s) / .09, 0, 1)) : 1;
    c.save(); c.translate(x + ww / 2, cy); c.scale(pop, pop);
    c.lineWidth = 12; c.strokeStyle = '#000'; c.strokeText(w.t, -ww / 2, 0);
    c.fillStyle = active ? (w.kw ? RED_KW : YELLOW) : (w.kw ? RED_KW : '#fff');
    c.fillText(w.t, -ww / 2, 0);
    c.restore();
    x += ww + sp();
  });
  c.restore();
}

// ---------- BLACK STYLE ----------
function drawBlack(c, S, t, dur) {
  const L = LAYOUT.black, box = L.box;
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  headlineBlack(c, S.headline || '', S);

  c.save(); rr(c, box.x, box.y, box.w, box.h, box.r); c.clip();
  const zf = zoomAt(S, t, true);
  drawVideo(c, S, box, zf.z, zf.fx, zf.fy, L.filter, zf.py);
  const cut = cutawayAt(S, t);
  if (cut) {
    const item = imgById(S, cut.img);
    if (item) drawImgCover(c, item.img, box, 1 + .04 * clamp((t - cut.start) / Math.max(.1, cut.end - cut.start), 0, 1));
  }
  const g = c.createLinearGradient(0, box.y + box.h * .78, 0, box.y + box.h);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.7)');
  c.fillStyle = g; c.fillRect(box.x, box.y + box.h * .78, box.w, box.h * .22 + 1);
  c.restore();
  watermark(c, box, S.wm || 'right', 28, .8, 600);

  for (const th of S.thirds || []) arrowName(c, S, th, t, box);

  progressBar(c, S, t, box.y + box.h + 10);
  if (!S._noSubs) captions(c, S, t);
}

function headlineBlack(c, raw, S) {
  if (!raw.trim()) return;
  const words = parseMarks(raw.toUpperCase().replace(/\s*\/\s*/g, ' '));
  const text = words.map(w => w.t).join(' ');
  const [hf, hw] = hlFont(S, 'Anton', 400);
  const size = fitSize(c, text, hw, 84, 900, hf);
  c.save(); c.font = font(hw, size, hf); c.textBaseline = 'top';
  c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 10; c.shadowOffsetY = 3;
  const sp = c.measureText(' ').width;
  const total = words.reduce((a, w) => a + c.measureText(w.t).width, 0) + sp * (words.length - 1);
  let x = (W - total) / 2; const y = 562 - size * 1.05 - 6;
  for (const w of words) { c.fillStyle = w.kw ? BLACK_RED : '#fff'; c.fillText(w.t, x, y); x += c.measureText(w.t).width + sp; }
  c.restore();
}

function subsPlain(c, ch, t, cy, size) {
  const text = ch.words.map(w => w.t).join(' ');
  const s = fitSize(c, text, 600, size, 940);
  const a = clamp((t - ch.start) / .1, 0, 1);
  c.save(); c.font = font(600, s); c.textAlign = 'center'; c.textBaseline = 'middle';
  c.globalAlpha = a; c.translate(540, cy); c.scale(.96 + .04 * a, .96 + .04 * a);
  c.shadowColor = 'rgba(0,0,0,0.85)'; c.shadowBlur = 14; c.shadowOffsetY = 2;
  c.fillStyle = '#fff'; c.fillText(text, 0, 0);
  c.restore();
}

function nameFor(S, who) { return who === 'host' ? (S.hostName || '') : (S.guestName || ''); }

function arrowName(c, S, th, t, box) {
  const name = nameFor(S, th.who).toUpperCase(); if (!name) return;
  const lt = t - th.at; if (lt < 0 || lt > 3.4) return;
  const fade = lt > 3.0 ? 1 - (lt - 3.0) / .4 : 1;
  c.save(); c.globalAlpha = clamp(fade, 0, 1);
  const nx = box.x + 56, ny = box.y + box.h - 180;
  // arrow from the name up toward the face
  const tx = box.x + box.w * .5 + (th.who === 'host' ? 120 : 0), ty = box.y + box.h * .42;
  const sx = nx + 30, sy = ny - 20;
  const p = easeOut(lt / .4);
  c.strokeStyle = '#fff'; c.lineWidth = 6; c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath(); c.moveTo(sx, sy);
  const cx1 = sx - 30, cy1 = sy - (sy - ty) * .7, ex = tx - 60, ey = ty + 60;
  c.quadraticCurveTo(cx1, cy1, ex, ey);
  const len = Math.hypot(ex - sx, ey - sy) * 1.35;
  c.setLineDash([len, len]); c.lineDashOffset = len * (1 - p); c.stroke(); c.setLineDash([]);
  if (p >= 1) {
    const ang = Math.atan2(ey - cy1, ex - cx1);
    c.beginPath();
    c.moveTo(ex - 26 * Math.cos(ang - .5), ey - 26 * Math.sin(ang - .5)); c.lineTo(ex, ey);
    c.lineTo(ex - 26 * Math.cos(ang + .5), ey - 26 * Math.sin(ang + .5)); c.stroke();
  }
  // name letter by letter, spaced capitals
  const n = Math.floor(clamp((lt - .35) / .045, 0, name.length));
  c.font = font(600, 40); c.fillStyle = '#fff'; c.textBaseline = 'top';
  c.shadowColor = 'rgba(0,0,0,0.8)'; c.shadowBlur = 10;
  let x = nx;
  for (let i = 0; i < n; i++) { c.fillText(name[i], x, ny); x += c.measureText(name[i]).width + 8; }
  c.restore();
}

function endCard(c, S, lt, endDur) {
  const bg = cached('endbg', () => {
    const cv = mk(W, H), g = cv.getContext('2d');
    g.fillStyle = '#1a0204'; g.fillRect(0, 0, W, H);
    for (let x = 0; x < W; x += 60) { // curtain folds
      const lg = g.createLinearGradient(x, 0, x + 60, 0);
      lg.addColorStop(0, 'rgba(110,8,14,0.9)'); lg.addColorStop(.5, 'rgba(60,2,6,0.9)'); lg.addColorStop(1, 'rgba(120,10,18,0.9)');
      g.fillStyle = lg; g.fillRect(x, 0, 60, H);
    }
    const sp = g.createRadialGradient(540, 780, 50, 540, 900, 900);
    sp.addColorStop(0, 'rgba(255,190,140,0.35)'); sp.addColorStop(1, 'rgba(0,0,0,0.75)');
    g.fillStyle = sp; g.fillRect(0, 0, W, H);
    for (const sx of [0, W - 54]) { // film strips
      g.fillStyle = '#080808'; g.fillRect(sx, 0, 54, H);
      g.fillStyle = 'rgba(255,255,255,0.75)';
      for (let y = 10; y < H; y += 46) { rr(g, sx + 14, y, 26, 26, 5); g.fill(); }
    }
    return cv;
  });
  const z = 1.04 - .04 * clamp(lt / endDur, 0, 1);
  c.save(); c.translate(540, 960); c.scale(z, z); c.translate(-540, -960);
  c.drawImage(bg, 0, 0);
  // photos side by side
  const photos = [imgById(S, S.endHost), imgById(S, S.endGuest)].filter(Boolean);
  const slotW = photos.length === 2 ? 440 : 620, gap = 30;
  photos.forEach((p, i) => {
    const total = photos.length * slotW + (photos.length - 1) * gap;
    const x = (W - total) / 2 + i * (slotW + gap), y = 1000, h = 640;
    const iw = p.img.naturalWidth || p.img.width, ih = p.img.naturalHeight || p.img.height;
    if (p.cut) {
      let w = slotW, hh = ih * w / iw; if (hh > h) { hh = h; w = iw * hh / ih; }
      c.save(); c.shadowColor = 'rgba(255,60,40,0.7)'; c.shadowBlur = 40;
      c.drawImage(p.img, x + (slotW - w) / 2, y + h - hh, w, hh); c.restore();
    } else {
      c.save(); rr(c, x, y, slotW, h, 24); c.clip(); drawImgCover(c, p.img, { x, y, w: slotW, h }, 1, .5, .3); c.restore();
      c.save(); rr(c, x, y, slotW, h, 24); c.lineWidth = 5; c.strokeStyle = 'rgb(214,170,70)'; c.stroke(); c.restore();
    }
  });
  c.restore();
  const a = clamp(lt / .3, 0, 1);
  c.save(); c.globalAlpha = a;
  // gold name
  const name = (S.guestName || '').toUpperCase();
  if (name) {
    const s = fitSize(c, name, 900, 130, 940, 'Cinzel');
    c.font = font(900, s, 'Cinzel'); c.textAlign = 'center'; c.textBaseline = 'top';
    const gg = c.createLinearGradient(0, 260, 0, 260 + s);
    gg.addColorStop(0, '#fff3c4'); gg.addColorStop(.45, '#f0c24f'); gg.addColorStop(.55, '#b8811f'); gg.addColorStop(1, '#ffe08a');
    c.shadowColor = 'rgba(200,0,10,0.9)'; c.shadowOffsetY = 6; c.shadowBlur = 18;
    c.fillStyle = gg; c.fillText(name, 540, 260);
  }
  c.shadowColor = 'transparent';
  // CTA
  const cta = (S.cta || "COMMENT 'LINK' FOR THE FULL EPISODE").toUpperCase();
  c.font = font(800, 54); c.textAlign = 'center'; c.textBaseline = 'top'; c.fillStyle = '#fff';
  const lines = wrapWords(c, cta.split(' ').map(t => ({ t })), 900, 2);
  lines.forEach((l, i) => {
    const t = l.map(w => w.t).join(' ');
    const s = fitSize(c, t, 800, 54, 940); c.font = font(800, s);
    c.lineWidth = 8; c.strokeStyle = 'rgba(0,0,0,0.8)'; c.lineJoin = 'round';
    c.strokeText(t, 540, 560 + i * 68); c.fillText(t, 540, 560 + i * 68);
  });
  if (S.credit) {
    const label = 'Full episode: ' + S.credit;
    c.font = font(700, 36); const tw = Math.min(c.measureText(label).width, 760);
    const pillW = 110, bw = tw + 48, total = pillW + bw, x = (W - total) / 2, y = 740;
    rr(c, x, y, pillW, 76, 20); c.fillStyle = 'rgb(230,20,30)'; c.fill();
    c.beginPath(); c.moveTo(x + 44, y + 22); c.lineTo(x + 74, y + 38); c.lineTo(x + 44, y + 54); c.closePath(); c.fillStyle = '#fff'; c.fill();
    rr(c, x + pillW + 10, y, bw - 10, 76, 14); c.fillStyle = '#fff'; c.fill();
    c.fillStyle = '#111'; c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText(label, x + pillW + 34, y + 40, tw);
  }
  c.restore();
}

// ---------- DUAL PALETTE STYLE ----------
function segAt(S, t) {
  for (const s of S.segments || []) if (t >= s.start && t < s.end) return s;
  return { start: 0, end: 1e9, layout: 'single' };
}

function drawDual(c, S, t) {
  const L = LAYOUT.dual;
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  const seg = segAt(S, t), segDur = seg.end - seg.start;
  const push = segDur > 5 && seg.end < 1e8 ? 1 + .04 * clamp((t - seg.start) / segDur, 0, 1) : 1;
  const fw = S.frameWide || { fx: .5, fy: .45, z: 1 }, ft = S.frameTight || { fx: .5, fy: .38, z: 1.25 }, fh = S.frameHost || { fx: .5, fy: .4, z: 1 };
  const g1 = trackAt(S, t, 'prim'), g2 = trackAt(S, t, 'sec');
  const at = (f, tk, py) => tk ? { z: f.z, fx: tk.fx, fy: tk.fy, py } : { z: f.z, fx: f.fx, fy: f.fy, py: .5 };
  let guestBox;
  if (seg.layout === 'dual') {
    guestBox = L.top;
    c.save(); rr(c, L.top.x, L.top.y, L.top.w, L.top.h, L.top.r); c.clip();
    const a1 = at(fw, g1, .32); drawVideo(c, S, L.top, a1.z * push, a1.fx, a1.fy, L.filter, a1.py); c.restore();
    const b = L.bottom;
    c.save(); rr(c, b.x, b.y, b.w, b.h, b.r); c.clip();
    const item = seg.bottom === 'cutaway' ? imgById(S, seg.img) : null;
    if (item) drawImgCover(c, item.img, b, 1 + .04 * clamp((t - seg.start) / Math.max(.1, segDur), 0, 1));
    else { const a2 = at(fh, g2, .4); drawVideo(c, S, b, a2.z * push, a2.fx, a2.fy, L.filter, a2.py); }
    c.restore();
    watermark(c, L.top, 'right', 34, 1, 700, 'bottom');
  } else {
    guestBox = L.single;
    const s = L.single;
    c.save(); rr(c, s.x, s.y, s.w, s.h, s.r); c.clip();
    const a3 = at(ft, g1, .3); drawVideo(c, S, s, a3.z * push, a3.fx, a3.fy, L.filter, a3.py); c.restore();
    watermark(c, s, 'right', 34);
  }

  // name lower-thirds
  for (const th of S.thirds || []) {
    const lt = t - th.at; if (lt < 0) continue;
    const thSeg = segAt(S, th.at);
    const until = Math.min(th.at + 3.4, thSeg.end);
    if (t >= until) continue;
    const y = th.who === 'host' ? 1600 : 1215;
    redBarName(c, nameFor(S, th.who), th.who === 'host' ? S.hostRole : S.guestRole, 105, y, lt);
  }

  if (S.dualSubs && !S._noSubs) captions(c, S, t);
  progressBar(c, S, t, 1835);

  topicCaption(c, S.topic || '', t, S);
}

function redBarName(c, name, role, x, y, lt) {
  if (!name) return;
  const p = easeOut(lt / .4);
  c.save();
  const bw = 60, bh = 14 + (60 - 14) * (1 - p), bx = x, by = y + 22 - bh / 2;
  c.font = font(700, 54); c.textBaseline = 'middle';
  const tw = c.measureText(name).width;
  // name slides out from behind the block
  c.save(); c.beginPath(); c.rect(bx + bw + 14, y - 40, 1000, 140); c.clip();
  const off = (1 - p) * (tw + 40);
  c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 10;
  c.fillStyle = '#fff'; c.fillText(name, bx + bw + 18 - off, y + 22);
  if (role) { c.font = font(400, 22); c.textBaseline = 'top'; c.fillText(role, bx + bw + 20 - off, y + 58); }
  c.restore();
  c.fillStyle = CRIMSON; c.fillRect(bx, by, bw, bh);
  c.restore();
}

function topicCaption(c, text, t, S) {
  if (!text.trim()) return;
  const [hf, hw] = hlFont(S, 'Poppins', 600);
  c.save(); c.font = font(hw, 40, hf); c.textBaseline = 'top';
  const lines = wrapWords(c, text.split(/\s+/).map(t => ({ t })), 860, 2).map(l => l.map(w => w.t).join(' '));
  const p = easeOut((t - .1) / .25), ta = clamp((t - .35) / .1, 0, 1);
  lines.forEach((ln, i) => {
    const tw = Math.min(c.measureText(ln).width, 880), y = 1436 + i * 57, x = 105;
    c.fillStyle = '#fff'; c.fillRect(x - 6, y - 4, (tw + 12) * p, 52);
    if (ta > 0) { c.globalAlpha = ta; c.fillStyle = '#000'; c.fillText(ln, x, y + 2, 880); c.globalAlpha = 1; }
  });
  c.restore();
}

// ---------- entry ----------
export function clipDuration(S) { return Math.max(0, (S.trimOut || 0) - (S.trimIn || 0)); }
export function totalDuration(S) {
  const d = clipDuration(S);
  return d + (S.style === 'black' && S.endDur > 0 && d > 0 ? +S.endDur : 0);
}

export function renderFrame(c, S, t, opts = {}) {
  S._noSubs = !!opts.noSubs;
  const dur = clipDuration(S);
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1; c.filter = 'none'; c.textAlign = 'left';
  if (S.style === 'black' && t >= dur && S.endDur > 0) endCard(c, S, t - dur, +S.endDur);
  else if (S.style === 'black') drawBlack(c, S, t, dur);
  else if (S.style === 'dual') drawDual(c, S, t);
  else drawRed(c, S, t, dur);
  c.restore();
}
