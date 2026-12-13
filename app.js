import { renderFrame, clipDuration, totalDuration, clearCache, parseMarks, FONTS, CAPTION_PRESETS } from './engine.js?v=4';
import * as AI from './ai.js?v=4';
// loaded only when needed, so a missing file can't freeze the whole app
const lazy = {};
async function need(name) {
  if (!lazy[name]) lazy[name] = import(`./${name}.js?v=4`).catch(e => { lazy[name] = null; throw new Error(`${name}.js could not load. Upload ${name}.js${name === 'encoder' ? ' and the vendor folder' : ''} to GitHub. (${e.message || e})`); });
  return lazy[name];
}
const analyse = async (...a) => (await need('track')).analyse(...a);
const segmentPerson = async (...a) => (await need('track')).segmentPerson(...a);
const webCodecsOK = () => typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const r2 = x => Math.round(x * 100) / 100;
const fmt = s => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return m + ':' + (s % 60).toFixed(1).padStart(4, '0'); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = { get(k, d) { try { const v = localStorage.getItem('ff_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ff_' + k, JSON.stringify(v)); } catch {} } };
const PHONE = matchMedia('(pointer: coarse)').matches;

// ======================= state =======================
const vid = $('#vid'), cv = $('#cv'), ctx = cv.getContext('2d');
vid.muted = true; // sound comes from the decoded audio track (phones allow muted playback without a tap)
const S = {
  style: store.get('style', 'red'), vid: null, vw: 0, vh: 0, file: null, dur: 0, trimIn: 0, trimOut: 0,
  crop: { t: 0, b: 0, l: 0, r: 0 }, images: [], heroId: null, endGuest: null, endHost: null,
  bgm: null, bgmLvl: 0, words: [], subs: [], caption: '', headline: '', topic: '',
  guestName: '', guestRole: '', hostName: '', hostRole: 'Host', credit: '', wm: 'right', dualSubs: false,
  cta: "COMMENT 'LINK' FOR THE FULL EPISODE", endDur: 4.5,
  cards: [], zooms: [], cutaways: [], segments: [], thirds: [],
  frame: { fx: .5, fy: .42, z: 1 }, frameWide: { fx: .5, fy: .45, z: 1 }, frameTight: { fx: .5, fy: .38, z: 1.25 }, frameHost: { fx: .5, fy: .4, z: 1 },
  cap: Object.assign({ preset: 'house', font: 'auto', scale: 1, dy: 0, upper: 'auto', accent: '#ffe400', kwColor: '#ff2d2d', words: 3 }, store.get('cap', {})),
  hlFont: store.get('hlFont', 'auto'), pbar: store.get('pbar', false), autoFrame: true,
  facts: '', audioBuf: null, voiceGain: 1, wave: null, track: null, lite: false, seo: null, lowConf: [],
};
let T = 0, playing = false, vStart = 0, exporting = false, imgSeq = 0, aiOK = false;

// ======================= helpers =======================
function toast(msg, bad) {
  const el = $('#toast'); el.textContent = msg; el.classList.toggle('bad', !!bad); el.classList.add('on');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), bad ? 6000 : 2800);
}
function prog(id, p, text) {
  const el = $(id); if (p == null) { el.classList.remove('on'); return; }
  el.classList.add('on'); el.querySelector('i').style.width = Math.round(p * 100) + '%'; el.querySelector('span').textContent = text || '';
}
async function busy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { console.error(e); toast(e.message || String(e), true); } finally { btn.disabled = false; }
}
function download(url, name) { const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); }
const baseName = () => (S.headline || S.topic || 'fforfilms short').replace(/\*/g, '').replace(/\//g, ' ').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_').slice(0, 50) || 'fforfilms_short';

// ======================= drawing =======================
let drawQueued = false, slowFrames = 0;
function requestDraw() { if (exporting || drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); }
function draw() {
  if (exporting) return;
  const t0 = performance.now();
  renderFrame(ctx, S, T);
  if (!S.lite && playing) { if (performance.now() - t0 > 28) { if (++slowFrames > 15) S.lite = true; } else slowFrames = Math.max(0, slowFrames - 1); }
  $('#tCur').textContent = fmt(T);
  const tot = totalDuration(S);
  $('#scrub').value = tot ? Math.round(T / tot * 1000) : 0;
  if (!$('#editor').hidden) { drawTimeline(); markActiveSub(); }
}

// ======================= audio =======================
let ac = null, voiceNode, bgmBus, bgmSrc = null, voiceSrc = null, voiceAt = 0, voiceT0 = 0;
function makeLimiter(c) {
  const l = c.createDynamicsCompressor();
  l.threshold.value = -2; l.knee.value = 0; l.ratio.value = 20; l.attack.value = .003; l.release.value = .12; return l;
}
function ensureAudio() {
  if (ac) { if (ac.state === 'suspended') ac.resume().catch(() => {}); return; }
  ac = new AudioContext();
  voiceNode = ac.createGain(); bgmBus = ac.createGain();
  const lim = makeLimiter(ac);
  voiceNode.connect(lim); bgmBus.connect(lim); lim.connect(ac.destination);
  voiceNode.gain.value = S.voiceGain;
}
const dbg = db => Math.pow(10, db / 20);
function bgmLevels() {
  const o = +S.bgmLvl || 0;
  if (S.style === 'black') return { gap: -22 + o, duck: -30 + o, end: -20 + o };
  if (S.style === 'dual') return { gap: -30 + o, duck: -36 + o, end: -30 + o };
  return { gap: -15 + o, duck: -24 + o, end: -15 + o };
}
function speech() {
  const iv = [];
  for (const w of S.words) { const last = iv.at(-1); if (last && w.s - last[1] < .4) last[1] = Math.max(last[1], w.e); else iv.push([w.s, w.e]); }
  return iv;
}
// BGM with ducking under speech; works for live preview and for the offline mix
function scheduleBgm(c, dest, t0, now) {
  const L = bgmLevels(), clip = clipDuration(S), total = totalDuration(S), norm = S.bgm.norm;
  const src = c.createBufferSource(); src.buffer = S.bgm.buffer; src.loop = true;
  const gn = c.createGain(); src.connect(gn); gn.connect(dest);
  src.start(now, t0 % S.bgm.buffer.duration);
  const g = gn.gain, at = t => now + Math.max(0, t - t0), lvl = db => dbg(db) * norm;
  g.setValueAtTime(t0 < .8 ? 0.0001 : lvl(L.gap), now);
  if (t0 < .8) g.linearRampToValueAtTime(lvl(L.gap), at(.8));
  for (const [a, b] of speech()) {
    if (b + .35 < t0 || a > clip) continue;
    if (a - .05 > t0) { g.setValueAtTime(lvl(L.gap), at(a - .05)); g.linearRampToValueAtTime(lvl(L.duck), at(a + .02)); }
    else g.setValueAtTime(lvl(L.duck), now);
    g.setValueAtTime(lvl(L.duck), at(Math.min(b, clip)));
    g.linearRampToValueAtTime(lvl(L.gap), at(Math.min(b, clip) + .35));
  }
  const endLvl = total > clip ? L.end : L.gap;
  if (total > clip && clip > t0) { g.setValueAtTime(lvl(L.gap), at(clip)); g.linearRampToValueAtTime(lvl(endLvl), at(clip + .6)); }
  const fo = S.style === 'black' ? 1.5 : 2;
  if (total - fo > t0) g.setValueAtTime(lvl(endLvl), at(total - fo));
  g.linearRampToValueAtTime(0.0001, at(total));
  src.stop(at(total) + .05);
  return src;
}
function startBgm(t0) { stopBgm(); if (S.bgm && ac) bgmSrc = scheduleBgm(ac, bgmBus, t0, ac.currentTime + .03); }
function stopBgm() { if (bgmSrc) { try { bgmSrc.stop(); } catch {} bgmSrc.disconnect(); bgmSrc = null; } }
function startVoice(t0) {
  stopVoice(); voiceT0 = t0;
  if (!S.audioBuf || !ac) return;
  const clip = clipDuration(S); if (t0 >= clip) return;
  voiceSrc = ac.createBufferSource(); voiceSrc.buffer = S.audioBuf; voiceSrc.connect(voiceNode);
  voiceAt = ac.currentTime + 0.02; voiceSrc.start(voiceAt, S.trimIn + t0, clip - t0);
}
function stopVoice() { if (voiceSrc) { try { voiceSrc.stop(); } catch {} voiceSrc.disconnect(); voiceSrc = null; } vid.playbackRate = 1; }
async function mixAudio(rate) {
  const total = totalDuration(S), clip = clipDuration(S);
  const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(total * rate)), rate);
  const lim = makeLimiter(oc); lim.connect(oc.destination);
  if (S.audioBuf) {
    const src = oc.createBufferSource(); src.buffer = S.audioBuf;
    const g = oc.createGain(); g.gain.value = S.voiceGain; src.connect(g); g.connect(lim);
    src.start(0, S.trimIn, clip);
  }
  if (S.bgm) scheduleBgm(oc, lim, 0, 0);
  return await oc.startRendering();
}

// ======================= playback (preview) =======================
function setIcon() { $('#playIco').innerHTML = playing ? '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>' : '<path d="M7 4l13 8-13 8z"/>'; }
function seekVideo(t) {
  return new Promise(res => {
    if (!S.file) return res();
    const target = S.trimIn + Math.min(t, Math.max(0, clipDuration(S) - 0.04));
    if (Math.abs(vid.currentTime - target) < 0.001 && vid.readyState >= 2) return res();
    let done = false;
    const fin = () => { if (done) return; done = true; vid.removeEventListener('seeked', fin); res(); };
    vid.addEventListener('seeked', fin); vid.currentTime = target; setTimeout(fin, 2500);
  });
}
async function seek(t) {
  T = Math.max(0, Math.min(t, totalDuration(S)));
  if (playing) pause();
  await seekVideo(T); requestDraw();
}
async function play() {
  if (!S.file || exporting) return false;
  ensureAudio();
  const total = totalDuration(S), clip = clipDuration(S);
  if (T >= total - .05) T = 0;
  playing = true; setIcon();
  if (ac.state === 'suspended') { try { await ac.resume(); } catch {} }
  if (T < clip) {
    await seekVideo(T);
    try { await vid.play(); } catch (e) { toast('Playback was blocked. Tap play again.', true); playing = false; setIcon(); return false; }
    startVoice(vid.currentTime - S.trimIn);
  } else vStart = performance.now() - (T - clip) * 1000;
  startBgm(T); loop();
  return true;
}
function pause() { playing = false; setIcon(); vid.pause(); stopBgm(); stopVoice(); }
function loop() {
  if (!playing) return;
  const clip = clipDuration(S), total = totalDuration(S);
  if (T < clip) {
    T = vid.currentTime - S.trimIn;
    if (voiceSrc) {
      const want = voiceT0 + Math.max(0, ac.currentTime - voiceAt), diff = T - want;
      if (Math.abs(diff) > 0.3) vid.currentTime = S.trimIn + want;
      else vid.playbackRate = Math.max(0.95, Math.min(1.05, 1 - diff * 0.6));
    }
    if (T >= clip - 0.02 || vid.ended) {
      vid.pause(); stopVoice();
      if (total > clip) { T = clip; vStart = performance.now(); } else { T = total; draw(); playing = false; setIcon(); stopBgm(); return; }
    }
  } else {
    T = clip + (performance.now() - vStart) / 1000;
    if (T >= total) { T = total; draw(); playing = false; setIcon(); stopBgm(); return; }
  }
  draw(); requestAnimationFrame(loop);
}
$('#playBtn').onclick = () => playing ? pause() : play();
$('#scrub').oninput = e => seek(e.target.value / 1000 * totalDuration(S));
document.addEventListener('keydown', e => {
  if ($('#editor').hidden || e.target.closest('input,textarea,select')) return;
  if (e.code === 'Space') { e.preventDefault(); playing ? pause() : play(); }
  if (e.code === 'ArrowLeft') seek(T - 1); if (e.code === 'ArrowRight') seek(T + 1);
});

// ======================= media loading =======================
async function loadVideo(file) {
  if (!file) return;
  pause();
  if (vid.src) URL.revokeObjectURL(vid.src);
  vid.src = URL.createObjectURL(file);
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('The video did not open. Try an MP4 (H.264) file.')), 20000);
    vid.onloadedmetadata = () => { clearTimeout(t); res(); };
    vid.onerror = () => { clearTimeout(t); rej(new Error('This browser cannot open that video. Try an MP4 (H.264) file.')); };
  });
  vid.play().then(() => vid.pause()).catch(() => {}); // wake the decoder on phones (muted, so allowed)
  S.vid = vid; S.file = file; S.lite = PHONE && Math.min(screen.width, screen.height) < 900;
  S.vw = vid.videoWidth; S.vh = vid.videoHeight; S.dur = vid.duration;
  S.trimIn = 0; S.trimOut = r2(vid.duration);
  $('#trimIn').value = 0; $('#trimOut').value = S.trimOut;
  $('#drop').classList.add('hide');
  T = 0; await seekVideo(0); onTrim();
  try {
    S.audioBuf = await AI.decodeAudio(file);
    S.voiceGain = AI.loudnessGain(S.audioBuf, S.trimIn, S.trimOut);
    if (voiceNode) voiceNode.gain.value = S.voiceGain;
    buildWave(); requestDraw();
  } catch (e) { console.warn(e); S.audioBuf = null; }
}
$('#videoIn').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) { try { await loadVideo(f); } catch (err) { toast(err.message, true); } } };
function buildWave() {
  if (!S.audioBuf || clipDuration(S) <= 0) { S.wave = null; return; }
  S.wave = AI.envelope(S.audioBuf, S.trimIn, S.trimOut, Math.max(clipDuration(S) / 600, 0.005));
}
function onTrim() {
  S.trimIn = Math.max(0, Math.min(+$('#trimIn').value || 0, S.dur));
  S.trimOut = Math.max(S.trimIn + .5, Math.min(+$('#trimOut').value || S.dur, S.dur));
  $('#tDur').textContent = fmt(totalDuration(S));
  if (S.audioBuf) { S.voiceGain = AI.loudnessGain(S.audioBuf, S.trimIn, S.trimOut); if (voiceNode) voiceNode.gain.value = S.voiceGain; }
  buildWave(); seek(Math.min(T, totalDuration(S)));
}
$('#trimIn').onchange = onTrim; $('#trimOut').onchange = onTrim;
$('#setIn').onclick = () => { $('#trimIn').value = r2(S.trimIn + Math.min(T, clipDuration(S))); T = 0; onTrim(); };
$('#setOut').onclick = () => { $('#trimOut').value = r2(S.trimIn + Math.min(T, clipDuration(S))); onTrim(); };

['T', 'B', 'L', 'R'].forEach(k => $('#crop' + k).oninput = e => { S.crop[k.toLowerCase()] = +e.target.value; requestDraw(); });
function detectBars() {
  const w = 160, h = Math.max(1, Math.round(160 * S.vh / S.vw)), c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(vid, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, lum = (x, y) => { const i = (y * w + x) * 4; return (d[i] + d[i + 1] + d[i + 2]) / 3; };
  const rowDark = y => { let s = 0; for (let x = 0; x < w; x++) s += lum(x, y); return s / w < 18; };
  const colDark = x => { let s = 0; for (let y = 0; y < h; y++) s += lum(x, y); return s / h < 18; };
  let t = 0; while (t < h / 2 && rowDark(t)) t++; let b = 0; while (b < h / 2 && rowDark(h - 1 - b)) b++;
  let l = 0; while (l < w / 2 && colDark(l)) l++; let r = 0; while (r < w / 2 && colDark(w - 1 - r)) r++;
  return { t: Math.round(t / h * 100), b: Math.round(b / h * 100), l: Math.round(l / w * 100), r: Math.round(r / w * 100) };
}
function setCrop(c) { Object.assign(S.crop, c); for (const k of ['t', 'b', 'l', 'r']) $('#crop' + k.toUpperCase()).value = S.crop[k]; clearCache(); requestDraw(); }
$('#autoCrop').onclick = () => { if (!S.file) return toast('Add a video first', true); setCrop(detectBars()); toast('Crop updated'); };

// images
function hasAlpha(img) {
  const c = document.createElement('canvas'); c.width = 48; c.height = 48;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 48, 48);
  const d = g.getImageData(0, 0, 48, 48).data; let tr = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 200) tr++;
  return tr > 48 * 48 * 0.08;
}
async function makeImage(blob, name) {
  let url = URL.createObjectURL(blob), img = new Image(); img.src = url;
  try { await img.decode(); }
  catch {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'), k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const png = await new Promise(r => c.toBlob(r, 'image/png'));
    URL.revokeObjectURL(url); url = URL.createObjectURL(png); img = new Image(); img.src = url; await img.decode();
  }
  return { id: 'i' + (++imgSeq), name, img, url, cut: hasAlpha(img) };
}
async function addImages(files) {
  const bad = [];
  for (const f of files) { try { S.images.push(await makeImage(f, f.name)); } catch { bad.push(f.name); } }
  if (bad.length) toast(`Could not open ${bad.join(', ')}. Use JPG, PNG or WebP (HEIC does not work in browsers).`, true);
  if (!S.heroId && S.images.length) S.heroId = (S.images.find(i => i.cut) || S.images[0]).id;
  refreshImages();
  return bad;
}
$('#imgIn').onchange = e => { addImages([...e.target.files]); e.target.value = ''; };
function refreshImages() {
  $('#imgList').innerHTML = S.images.map((im, i) => `
    <div class="thumb" data-id="${im.id}"><img src="${im.url}" alt="">
      <b>${i}${im.id === S.heroId ? ' · hero' : ''}${im.cut ? ' · cut-out' : ''}</b><small>${esc(im.name)}</small>
      <div class="tools"><button data-a="l" title="Move left">‹</button><button data-a="h" title="Use as hero">★</button>
      <button data-a="r" title="Move right">›</button><button data-a="x" title="Remove">✕</button></div></div>`).join('');
  const opts = (sel, none) => `${none ? '<option value="">None</option>' : ''}` + S.images.map((im, i) => `<option value="${im.id}" ${im.id === sel ? 'selected' : ''}>${i}: ${esc(im.name)}</option>`).join('');
  $('#heroSel').innerHTML = opts(S.heroId, true); $('#endGuest').innerHTML = opts(S.endGuest, true); $('#endHost').innerHTML = opts(S.endHost, true);
  renderLists(); requestDraw();
}
$('#imgList').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const id = b.closest('.thumb').dataset.id, i = S.images.findIndex(x => x.id === id), a = b.dataset.a;
  if (a === 'l' && i > 0) [S.images[i - 1], S.images[i]] = [S.images[i], S.images[i - 1]];
  if (a === 'r' && i < S.images.length - 1) [S.images[i + 1], S.images[i]] = [S.images[i], S.images[i + 1]];
  if (a === 'h') S.heroId = id;
  if (a === 'x') { S.images.splice(i, 1); if (S.heroId === id) S.heroId = null; S.cutaways = S.cutaways.filter(c => c.img !== id); }
  refreshImages();
};
$('#heroSel').onchange = e => { S.heroId = e.target.value || null; refreshImages(); };
$('#endGuest').onchange = e => { S.endGuest = e.target.value || null; requestDraw(); };
$('#endHost').onchange = e => { S.endHost = e.target.value || null; requestDraw(); };

async function cutOut(item, onMsg) {
  let out = null, firstErr = null;
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.4.5/+esm');
    const remove = mod.removeBackground || mod.default;
    const src = await (await fetch(item.url)).blob();
    out = await remove(src, { proxyToWorker: false, model: PHONE ? 'small' : 'medium', progress: (k, cur, tot) => onMsg?.(`${k} ${tot ? Math.round(cur / tot * 100) + '%' : ''}`) });
  } catch (e) { firstErr = e; console.warn('imgly failed', e); }
  if (!out) {
    onMsg?.('Trying the light person cut-out…');
    try { out = await segmentPerson(item.img); }
    catch (e) { throw new Error(`cut-out failed (${String(firstErr?.message || firstErr || '').slice(0, 80)} / ${String(e.message || e).slice(0, 80)})`); }
  }
  const fresh = await makeImage(out, item.name.replace(/\.\w+$/, '') + '-cutout.png');
  fresh.cut = true;
  S.images.splice(S.images.indexOf(item) + 1, 0, fresh);
  return fresh;
}
$('#cutHero').onclick = e => busy(e.currentTarget, async () => {
  const item = S.images.find(i => i.id === S.heroId);
  if (!item) throw new Error('Pick a hero image first');
  $('#cutMsg').textContent = 'Loading the cut-out model…';
  const fresh = await cutOut(item, m => $('#cutMsg').textContent = m);
  S.heroId = fresh.id; clearCache('hero'); $('#cutMsg').textContent = 'Done.'; refreshImages();
});

async function loadBgm(f) {
  try {
    const buf = await AI.decodeAudio(f);
    S.bgm = { buffer: buf, name: f.name, norm: AI.loudnessGain(buf, 0, Math.min(buf.duration, 60)) };
    $('#bgmName').textContent = f.name + ' · ' + fmt(buf.duration);
    return true;
  } catch { toast('Could not read that music file', true); return false; }
}
$('#bgmIn').onchange = e => loadBgm(e.target.files[0]);
$('#bgmLvl').oninput = e => { S.bgmLvl = +e.target.value; $('#bgmLvlOut').textContent = (S.bgmLvl > 0 ? '+' : '') + S.bgmLvl + ' dB'; };

// ======================= style + text =======================
function setStyle(st) {
  S.style = st; store.set('style', st);
  document.body.classList.remove('st-red', 'st-black', 'st-dual'); document.body.classList.add('st-' + st);
  $$('.sty').forEach(b => b.classList.toggle('on', b.dataset.style === st));
  renderFraming(); renderLists(); $('#tDur').textContent = fmt(totalDuration(S));
  if (T > totalDuration(S)) T = totalDuration(S);
  requestDraw();
}
$('#styles').onclick = e => { const b = e.target.closest('.sty'); if (b) setStyle(b.dataset.style); };
const textFields = { headline: 'headline', topic: 'topic', guestName: 'guestName', guestRole: 'guestRole', hostName: 'hostName', hostRole: 'hostRole',
  credit: 'credit', cta: 'cta', caption: 'caption', facts: 'facts' };
for (const [id, k] of Object.entries(textFields)) $('#' + id).addEventListener('input', e => { S[k] = e.target.value; requestDraw(); });
$('#wmCorner').onchange = e => { S.wm = e.target.value; requestDraw(); };
$('#dualSubs').onchange = e => { S.dualSubs = e.target.value === '1'; requestDraw(); };
$('#endDur').onchange = e => { S.endDur = Math.max(0, Math.min(8, +e.target.value || 0)); $('#tDur').textContent = fmt(totalDuration(S)); requestDraw(); };
$('#autoFrame').onchange = e => { S.autoFrame = e.target.checked; requestDraw(); };

function renderFraming() {
  const sets = S.style === 'dual'
    ? [['frameWide', 'Guest, wide (top panel)'], ['frameTight', 'Guest, tight (tall panel)'], ['frameHost', 'Host (bottom panel)']] : [['frame', 'Speaker']];
  $('#framing').innerHTML = sets.map(([k, label]) => `
    <div class="fr" data-k="${k}"><h3>${label}</h3><div class="grid4">
      <label>Left ↔ right<input type="range" data-p="fx" min="0" max="1" step="0.01" value="${S[k].fx}"></label>
      <label>Up ↕ down<input type="range" data-p="fy" min="0" max="1" step="0.01" value="${S[k].fy}"></label>
      <label>Zoom<input type="range" data-p="z" min="1" max="2.5" step="0.01" value="${S[k].z}"></label></div></div>`).join('');
}
$('#framing').addEventListener('input', e => {
  const k = e.target.closest('.fr')?.dataset.k, p = e.target.dataset.p; if (!k || !p) return;
  S[k][p] = +e.target.value;
  if (S.style === 'dual') {
    const want = k === 'frameTight' ? 'single' : 'dual', seg = S.segments.find(s => s.layout === want);
    if (seg && !(T >= seg.start && T < seg.end) && !playing) { T = seg.start + .01; seekVideo(T); }
  }
  requestDraw();
});

// ======================= captions panel =======================
const SWATCH = ['#ffe400', '#ff2d2d', '#22d3ee', '#4ade80', '#ffffff', '#ff8a00', '#c084fc'];
function renderCaps() {
  const demo = { house: 'House', pop: 'POP', outline: 'BOLD', box: 'BOX', neon: 'Neon', bar: 'Bar', minimal: 'Clean' };
  $('#capPresets').innerHTML = Object.entries(CAPTION_PRESETS).map(([k, label]) => {
    const st = k === 'neon' ? `text-shadow:0 0 10px ${S.cap.accent};` : k === 'box' ? `background:${S.cap.accent};color:#000;padding:2px 6px;border-radius:5px;` :
      k === 'pop' || k === 'outline' ? `-webkit-text-stroke:1px #000;color:${S.cap.accent};` : k === 'bar' ? 'background:rgba(255,255,255,.15);padding:2px 6px;border-radius:5px;' : '';
    return `<button class="capBtn ${S.cap.preset === k ? 'on' : ''}" data-p="${k}"><span class="demo" style="${st}">${demo[k]}</span><small>${label}</small></button>`;
  }).join('');
  const fontOpts = sel => `<option value="auto" ${sel === 'auto' ? 'selected' : ''}>Style default</option>` + Object.keys(FONTS).map(f => `<option value="${f}" style="font-family:'${f}'" ${sel === f ? 'selected' : ''}>${f}</option>`).join('');
  $('#capFont').innerHTML = fontOpts(S.cap.font); $('#hlFont').innerHTML = fontOpts(S.hlFont);
  $('#capUpper').value = S.cap.upper; $('#capWords').value = String(S.cap.words || 3);
  $('#capScale').value = S.cap.scale; $('#capScaleOut').textContent = Math.round(S.cap.scale * 100) + '%';
  $('#capDy').value = S.cap.dy; $('#capDyOut').textContent = S.cap.dy ? (S.cap.dy < 0 ? 'Higher ' : 'Lower ') + Math.abs(S.cap.dy) : 'Default';
  $('#capAccent').value = S.cap.accent; $('#capKw').value = S.cap.kwColor; $('#pbar').checked = !!S.pbar;
  $('#swatches').innerHTML = SWATCH.map(c => `<button style="background:${c}" data-c="${c}" aria-label="${c}"></button>`).join('');
}
function capChanged() { store.set('cap', S.cap); store.set('hlFont', S.hlFont); store.set('pbar', S.pbar); renderCaps(); loadFonts().then(requestDraw); requestDraw(); }
$('#capPresets').onclick = e => { const b = e.target.closest('.capBtn'); if (b) { S.cap.preset = b.dataset.p; capChanged(); } };
$('#capFont').onchange = e => { S.cap.font = e.target.value; capChanged(); };
$('#hlFont').onchange = e => { S.hlFont = e.target.value; capChanged(); };
$('#capUpper').onchange = e => { S.cap.upper = e.target.value; capChanged(); };
$('#capWords').onchange = e => { S.cap.words = +e.target.value; if (S.words.length) S.subs = AI.chunkSubs(S.words, S.cap.words); capChanged(); renderSubs(); };
$('#capScale').oninput = e => { S.cap.scale = +e.target.value; $('#capScaleOut').textContent = Math.round(S.cap.scale * 100) + '%'; requestDraw(); };
$('#capScale').onchange = capChanged;
$('#capDy').oninput = e => { S.cap.dy = +e.target.value; $('#capDyOut').textContent = S.cap.dy ? (S.cap.dy < 0 ? 'Higher ' : 'Lower ') + Math.abs(S.cap.dy) : 'Default'; requestDraw(); };
$('#capDy').onchange = capChanged;
$('#capAccent').oninput = e => { S.cap.accent = e.target.value; requestDraw(); }; $('#capAccent').onchange = capChanged;
$('#capKw').oninput = e => { S.cap.kwColor = e.target.value; requestDraw(); }; $('#capKw').onchange = capChanged;
$('#swatches').onclick = e => { const b = e.target.closest('button'); if (b) { S.cap.accent = b.dataset.c; capChanged(); } };
$('#pbar').onchange = e => { S.pbar = e.target.checked; capChanged(); };
async function loadFonts() {
  const fams = new Set(['Poppins', 'Anton', 'Cinzel']);
  if (S.cap.font !== 'auto') fams.add(S.cap.font); if (S.hlFont !== 'auto') fams.add(S.hlFont);
  await Promise.all([...fams].map(f => document.fonts.load(`${FONTS[f] || 700} 60px "${f}"`).catch(() => {})));
  await Promise.all(['600 50px Poppins', '700 66px Poppins', '800 92px Poppins', '400 22px Poppins', '900 120px Cinzel'].map(f => document.fonts.load(f).catch(() => {})));
}

// ======================= row editors =======================
const imgOpts = sel => S.images.map((im, i) => `<option value="${im.id}" ${im.id === sel ? 'selected' : ''}>${i}: ${esc(im.name)}</option>`).join('');
const EDITORS = {
  cards: { el: '#cardList', fields: [{ k: 'label', type: 'text', ph: 'RELEASE' }, { k: 'text', type: 'text', ph: '9 JAN 2027' }], make: () => ({ label: '', text: '' }) },
  zooms: { el: '#zoomList', fields: [{ k: 'start', type: 'num' }, { k: 'end', type: 'num' }, { k: 'scale', type: 'num', step: .01 }, { k: 'fx', type: 'num', step: .05 }],
    make: () => ({ start: r2(T), end: r2(Math.min(T + 2, clipDuration(S))), scale: S.style === 'red' ? 1.3 : 1.25, fx: S.frame.fx }) },
  cutaways: { el: '#cutList', fields: [{ k: 'start', type: 'num' }, { k: 'end', type: 'num' }, { k: 'img', type: 'img' }],
    make: () => ({ start: r2(T), end: r2(Math.min(T + (S.style === 'black' ? 3 : 2.5), clipDuration(S))), img: S.images[0]?.id }) },
  segments: { el: '#segList', fields: [{ k: 'start', type: 'num' }, { k: 'end', type: 'num' }, { k: 'layout', type: 'sel', opts: ['dual', 'single'] },
    { k: 'bottom', type: 'sel', opts: ['host', 'cutaway'] }, { k: 'img', type: 'img', none: true }],
    make: () => ({ start: r2(T), end: r2(Math.min(T + 3, clipDuration(S))), layout: 'dual', bottom: 'host', img: null }) },
  thirds: { el: '#thirdList', fields: [{ k: 'who', type: 'sel', opts: ['guest', 'host'] }, { k: 'at', type: 'num' }], make: () => ({ who: 'guest', at: r2(T) }) },
};
function renderRows(name) {
  const E = EDITORS[name], arr = S[name];
  $(E.el).innerHTML = arr.map((it, i) => `<div class="rowItem" data-i="${i}">${E.fields.map(f => {
    const v = it[f.k];
    if (f.type === 'num') return `<input type="number" step="${f.step || 0.05}" data-k="${f.k}" value="${v ?? ''}" aria-label="${f.k}" title="${f.k}">`;
    if (f.type === 'text') return `<input type="text" data-k="${f.k}" value="${esc(v)}" placeholder="${f.ph || ''}" aria-label="${f.k}">`;
    if (f.type === 'sel') return `<select data-k="${f.k}" aria-label="${f.k}">${f.opts.map(o => `<option ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    return `<select data-k="${f.k}" aria-label="image">${f.none ? '<option value="">None</option>' : ''}${imgOpts(v)}</select>`;
  }).join('')}<button class="x" aria-label="Delete">✕</button></div>`).join('') || '<p class="hint">Nothing yet.</p>';
}
function renderLists() { Object.keys(EDITORS).forEach(renderRows); renderSubs(); drawTimeline(); }
for (const [name, E] of Object.entries(EDITORS)) {
  const el = $(E.el);
  el.addEventListener('input', e => {
    const row = e.target.closest('.rowItem'); if (!row) return;
    const it = S[name][+row.dataset.i], k = e.target.dataset.k, f = E.fields.find(x => x.k === k);
    it[k] = f.type === 'num' ? +e.target.value : (e.target.value || (f.type === 'img' ? null : ''));
    requestDraw();
  });
  el.addEventListener('click', e => {
    const row = e.target.closest('.rowItem'); if (!row) return;
    if (e.target.closest('.x')) { S[name].splice(+row.dataset.i, 1); renderRows(name); requestDraw(); }
  });
  el.addEventListener('focusin', e => { const row = e.target.closest('.rowItem'); if (!row) return; const it = S[name][+row.dataset.i]; const at = it?.start ?? it?.at; if (at != null && !playing) seek(at + .02); });
}
$$('[data-add]').forEach(b => b.onclick = () => {
  const n = b.dataset.add; if (!S.file) return toast('Add a video first', true);
  S[n].push(EDITORS[n].make()); S[n].sort((a, b) => (a.start ?? a.at ?? 0) - (b.start ?? b.at ?? 0)); renderRows(n); requestDraw();
});
$('#addCard').onclick = () => { S.cards.push(EDITORS.cards.make()); renderRows('cards'); };

// subtitles
const subText = s => s.words.map(w => w.kw ? `*${w.t}*` : w.t).join(' ');
function renderSubs() {
  $('#subList').innerHTML = S.subs.map((s, i) => `<div class="rowItem wide" data-i="${i}">
    <input type="number" step="0.05" data-k="start" value="${r2(s.start)}" aria-label="start">
    <input type="number" step="0.05" data-k="end" value="${r2(s.end)}" aria-label="end">
    <input type="text" data-k="text" value="${esc(subText(s))}" aria-label="text">
    <button class="x" aria-label="Delete">✕</button></div>`).join('') || '<p class="hint">Transcribe, or add subtitles by hand at the playhead.</p>';
}
function setSubText(s, text) {
  const toks = parseMarks(text), d = (s.end - s.start) / Math.max(1, toks.length);
  s.words = toks.map((w, i) => ({ t: w.t, kw: w.kw, s: s.start + i * d, e: s.start + (i + 1) * d }));
}
$('#subList').addEventListener('input', e => {
  const row = e.target.closest('.rowItem'); if (!row) return;
  const s = S.subs[+row.dataset.i], k = e.target.dataset.k;
  if (k === 'text') setSubText(s, e.target.value); else { s[k] = +e.target.value; setSubText(s, subText(s)); }
  requestDraw();
});
$('#subList').addEventListener('click', e => { const row = e.target.closest('.rowItem'); if (row && e.target.closest('.x')) { S.subs.splice(+row.dataset.i, 1); renderSubs(); requestDraw(); } });
$('#subList').addEventListener('focusin', e => { const row = e.target.closest('.rowItem'); if (row && !playing) seek(S.subs[+row.dataset.i].start + .02); });
$('#addSub').onclick = () => {
  if (!S.file) return toast('Add a video first', true);
  const s = { start: r2(T), end: r2(Math.min(T + 1, clipDuration(S))), words: [] }; setSubText(s, 'new words');
  S.subs.push(s); S.subs.sort((a, b) => a.start - b.start); renderSubs(); requestDraw();
};
$('#rechunk').onclick = () => { if (!S.words.length) return toast('Transcribe first', true); S.subs = AI.chunkSubs(S.words, S.cap.words || 3); renderSubs(); requestDraw(); };
let lastActive = -1;
function markActiveSub() {
  const i = S.subs.findIndex(s => T >= s.start && T < s.end); if (i === lastActive) return; lastActive = i;
  $$('#subList .rowItem.active').forEach(r => r.classList.remove('active'));
  $(`#subList .rowItem[data-i="${i}"]`)?.classList.add('active');
}

// ======================= AI steps =======================
function names() { return [S.guestName, S.hostName].filter(Boolean); }
async function runTranscribe(onP) {
  if (!S.audioBuf) throw new Error('This video has no readable sound track');
  const prompt = [S.caption, ...names()].filter(Boolean).join(' · ');
  const res = await AI.transcribe(S.audioBuf, S.trimIn, S.trimOut, { language: $('#lang').value, prompt, onProgress: (p, t) => onP?.(p * .7, t) });
  let words = res.words;
  if (words.length) { onP?.(.8, 'Fixing names…'); words = await AI.cleanWords(words, { caption: S.caption, script: $('#script').value, names: names() }); }
  S.words = words; S.subs = AI.chunkSubs(words, S.cap.words || 3); S.lowConf = res.lowConf || [];
  renderSubs(); requestDraw();
  return res;
}
$('#transcribe').onclick = e => busy(e.currentTarget, async () => {
  S.caption = $('#caption').value;
  await runTranscribe((p, t) => prog('#trProg', p, t));
  prog('#trProg', 1, `${S.words.length} words`); setTimeout(() => prog('#trProg', null), 3000);
});
function applyPlan(p) {
  for (const k of ['cards', 'zooms', 'cutaways', 'segments', 'thirds']) if (p[k]) S[k] = p[k];
  if (p.headline && S.style !== 'dual') S.headline = p.headline;
  if (p.topic) S.topic = p.topic;
  if (p.guestName && !S.guestName) S.guestName = p.guestName;
  if (p.hostName && !S.hostName) S.hostName = p.hostName;
  if (!S.guestName) S.thirds = S.thirds.filter(t => t.who !== 'guest');
  if (!S.hostName) S.thirds = S.thirds.filter(t => t.who !== 'host');
  syncInputs(); renderLists(); requestDraw();
}
$('#aiPlan').onclick = e => busy(e.currentTarget, async () => {
  if (!S.file) throw new Error('Add a video first');
  prog('#planProg', .3, 'Planning…');
  applyPlan(await AI.aiPlan(S, AI.sentences(S.words))); prog('#planProg', 1, 'Plan ready'); setTimeout(() => prog('#planProg', null), 2500);
});
$('#quickPlan').onclick = () => {
  if (!S.file) return toast('Add a video first', true);
  const p = AI.quickPlan(S, AI.sentences(S.words));
  if (!S.headline && S.caption && S.style !== 'dual') p.headline = S.caption.toUpperCase().slice(0, 60);
  if (!S.topic && S.caption && S.style === 'dual') p.topic = S.caption.slice(0, 70);
  applyPlan(p); toast('Quick plan applied');
};
async function runSEO() { S.seo = await AI.writeSEO(S, S.words.map(w => w.t).join(' ')); renderSEO(); return S.seo; }
$('#seoBtn').onclick = e => busy(e.currentTarget, async () => { S.facts = $('#facts').value; prog('#seoProg', .4, 'Writing…'); await runSEO(); prog('#seoProg', null); });
function seoHTML() {
  const j = S.seo || {}; const items = [['YouTube title', j.ytTitle], ['YouTube description', j.ytDescription], ['Instagram caption', j.igCaption], ['Thumbnail prompt', j.thumbPrompt, 'code']];
  return items.filter(x => x[1]).map(([h, v, cls]) => `<div class="seoCard"><div class="head"><b>${h}</b><button class="btn sm ghost" data-copy>Copy</button></div><pre class="seo ${cls || ''}">${esc(v)}</pre></div>`).join('');
}
function renderSEO() { $('#seoOut').innerHTML = seoHTML(); }
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  const box = b.closest('.seoCard').querySelector('.seo');
  try { await navigator.clipboard.writeText(box.textContent); b.textContent = 'Copied'; setTimeout(() => b.textContent = 'Copy', 1500); }
  catch { const r = document.createRange(); r.selectNodeContents(box); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast('Text selected. Long-press to copy.'); }
});

// ======================= timeline =======================
const tl = $('#tl'), tctx = tl.getContext('2d');
function drawTimeline() {
  const dpr = window.devicePixelRatio || 1, w = tl.clientWidth, h = tl.clientHeight;
  if (!w) return;
  if (tl.width !== Math.round(w * dpr)) { tl.width = Math.round(w * dpr); tl.height = Math.round(h * dpr); }
  const c = tctx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const total = totalDuration(S) || 1, clip = clipDuration(S), L = 52, X = t => L + (w - L - 8) * t / total;
  c.font = '600 10px Inter, sans-serif'; c.textBaseline = 'middle';
  const tracks = S.style === 'dual' ? ['Audio', 'Subs', 'Layout', 'Names'] : S.style === 'black' ? ['Audio', 'Subs', 'Zoom', 'Cutaway', 'Names'] : ['Audio', 'Subs', 'Zoom', 'Cutaway'];
  const th = (h - 10) / tracks.length;
  tracks.forEach((name, i) => {
    const y = 5 + i * th;
    c.fillStyle = 'rgba(255,255,255,0.04)'; c.fillRect(L, y + 2, w - L - 8, th - 4);
    c.fillStyle = '#9a958d'; c.fillText(name, 8, y + th / 2);
    const block = (a, b, col, label) => {
      const x0 = X(a), x1 = Math.max(X(b), x0 + 2);
      c.fillStyle = col; c.beginPath(); c.roundRect(x0, y + 4, x1 - x0, th - 8, 4); c.fill();
      if (label && x1 - x0 > 26) { c.fillStyle = '#fff'; c.save(); c.beginPath(); c.rect(x0, y, x1 - x0 - 3, th); c.clip(); c.fillText(label, x0 + 4, y + th / 2); c.restore(); }
    };
    if (name === 'Audio' && S.wave) {
      const n = S.wave.length, mx = Math.max(...S.wave, .001); c.fillStyle = 'rgba(232,80,95,0.8)';
      for (let k = 0; k < n; k++) { const x = X(k / n * clip), a = S.wave[k] / mx * (th - 8) / 2; c.fillRect(x, y + th / 2 - a, Math.max(1, (w - L) / n - .3), a * 2 || 1); }
    }
    if (name === 'Subs') S.subs.forEach(s => block(s.start, s.end, 'rgba(255,228,0,0.5)', s.words.map(w => w.t).join(' ')));
    if (name === 'Zoom') S.zooms.forEach(z => block(z.start, z.end, 'rgba(120,160,255,0.6)', Math.round((z.scale - 1) * 100) + '%'));
    if (name === 'Cutaway') S.cutaways.forEach(k => block(k.start, k.end, 'rgba(70,210,140,0.6)', S.images.findIndex(i => i.id === k.img) + ''));
    if (name === 'Layout') S.segments.forEach(s => block(s.start, s.end, s.layout === 'dual' ? (s.bottom === 'cutaway' ? 'rgba(70,210,140,0.6)' : 'rgba(120,160,255,0.6)') : 'rgba(212,42,60,0.75)', s.layout));
    if (name === 'Names') S.thirds.forEach(t => block(t.at, t.at + 3, 'rgba(211,0,70,0.7)', t.who));
  });
  if (total > clip && S.style === 'black') { c.fillStyle = 'rgba(214,170,70,0.18)'; c.fillRect(X(clip), 2, X(total) - X(clip), h - 4); }
  const px = X(T); c.fillStyle = '#ff4d5e'; c.fillRect(px - 1, 0, 2, h);
}
let tlDown = false;
const tlSeek = e => { const r = tl.getBoundingClientRect(), L = 52; seek(Math.max(0, Math.min(1, (e.clientX - r.left - L) / (r.width - L - 8))) * totalDuration(S)); };
tl.addEventListener('pointerdown', e => { tlDown = true; tl.setPointerCapture(e.pointerId); tlSeek(e); });
tl.addEventListener('pointermove', e => { if (tlDown) tlSeek(e); });
tl.addEventListener('pointerup', () => tlDown = false);
new ResizeObserver(() => drawTimeline()).observe(tl);

// ======================= rendering =======================
let previewSink = null; // a small canvas in the chat that shows the render
function sinkFrom(src) { if (previewSink) previewSink.getContext('2d').drawImage(src, 0, 0, previewSink.width, previewSink.height); }

async function renderFrames(onP) {
  const total = totalDuration(S), clip = clipDuration(S), fps = 30;
  const rc = document.createElement('canvas'); rc.width = 1080; rc.height = 1920;
  const rx = rc.getContext('2d');
  const bitrate = +$('#quality').value * 1e6;
  const start = performance.now(); let shown = -1;
  const report = t => {
    const p = Math.min(1, t / total), el = (performance.now() - start) / 1000;
    onP?.(p, `Rendering ${Math.round(p * 100)}%` + (p > .03 ? ` · about ${Math.max(1, Math.round(el / p - el))}s left` : ''));
  };
  const { Mp4Writer, decodeFile } = await need('encoder');
  const newWriter = async () => { const w = await Mp4Writer.create({ width: 1080, height: 1920, fps, bitrate }); onP?.(0, 'Mixing sound…'); await w.audioBuffer(await mixAudio(w.audioRate)); return w; };
  const frameAt = async (w, src, t, sw, sh) => {
    S.vid = src; S.vw = sw; S.vh = sh;
    renderFrame(rx, S, t);
    await w.frame(rc, t, 1 / fps);
    if (t - shown >= .25) { shown = t; sinkFrom(rc); report(t); await sleep(0); }
  };
  let w = await newWriter(), method = 'decode';
  try {
    const isMp4 = /mp4|quicktime|m4v|mov|3gp/i.test((S.file.type || '') + ' ' + (S.file.name || ''));
    let decoded = false;
    if (isMp4 && typeof VideoDecoder === 'function') {
      try {
        let last = -1;
        await decodeFile(S.file, S.trimIn, S.trimOut, async (src, t) => {
          if (t <= last + 1e-4) return; last = t;
          await frameAt(w, src, t, src.displayWidth || src.width, src.displayHeight || src.height);
        });
        decoded = last >= 0;
      } catch (e) {
        console.warn('decoder path failed, falling back to seeking', e);
        w.close(); w = await newWriter(); shown = -1;
      }
    }
    if (!decoded) { // seek a muted video frame by frame
      method = 'seek';
      const n = Math.ceil(clip * fps);
      for (let i = 0; i < n; i++) {
        const t = i / fps; await seekVideo(t);
        await frameAt(w, vid, t, vid.videoWidth, vid.videoHeight);
      }
    }
    S.vid = vid; S.vw = vid.videoWidth; S.vh = vid.videoHeight;
    for (let t = Math.ceil(clip * fps) / fps; t < total - 1e-6; t += 1 / fps) await frameAt(w, vid, t, S.vw, S.vh); // end card
    onP?.(1, 'Finishing file…');
    const blob = await w.finish();
    return { blob, ext: 'mp4', codec: w.codecLabel, h264: w.v.mux === 'avc', method };
  } catch (e) { w.close(); throw e; }
}

async function renderLive(onP) { // fallback: record the preview canvas in real time
  const MIMES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  const mime = MIMES.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error('This browser cannot record video');
  ensureAudio(); if (ac.state === 'suspended') await ac.resume();
  const total = totalDuration(S);
  const dest = ac.createMediaStreamDestination(); voiceNode.connect(dest); bgmBus.connect(dest);
  const stream = cv.captureStream(30); dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: +$('#quality').value * 1e6, audioBitsPerSecond: 192000 });
  const chunks = []; rec.ondataavailable = ev => ev.data.size && chunks.push(ev.data);
  const stopped = new Promise(r => rec.onstop = r);
  T = 0; await seekVideo(0); draw(); rec.start(250);
  const ok = await play();
  if (!ok) { rec.stop(); throw new Error('Playback was blocked'); }
  let lastT = -1, still = 0;
  while (playing) {
    await sleep(250); sinkFrom(cv); onP?.(T / total, `Recording ${Math.round(T / total * 100)}%`);
    if (T > lastT + .01) { lastT = T; still = 0; } else if (++still > 32) { pause(); rec.stop(); throw new Error('The video stopped playing'); }
  }
  await sleep(300); rec.stop(); await stopped;
  voiceNode.disconnect(dest); bgmBus.disconnect(dest);
  return { blob: new Blob(chunks, { type: mime.split(';')[0] }), ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm', codec: mime, h264: mime.includes('avc1'), method: 'live' };
}

async function runRender(onP) {
  if (!S.file) throw new Error('Add a video first');
  pause(); await loadFonts();
  let out, note = '';
  if ($('#renderMode').value !== 'live' && webCodecsOK()) {
    exporting = true;
    try { out = await renderFrames(onP); }
    catch (e) { console.warn(e); note = 'Frame-by-frame rendering failed (' + String(e.message || e).slice(0, 80) + '), so it used live recording.'; }
    finally { exporting = false; S.vid = vid; S.vw = vid.videoWidth; S.vh = vid.videoHeight; }
  }
  if (!out) out = await renderLive(onP);
  out.url = URL.createObjectURL(out.blob); out.name = `${baseName()}.${out.ext}`; out.note = note;
  out.size = (out.blob.size / 1048576).toFixed(1) + ' MB';
  $('#result').innerHTML = `<video class="resVid" src="${out.url}" controls playsinline></video>
    <a class="btn red" href="${out.url}" download="${esc(out.name)}">Download ${out.ext.toUpperCase()} · ${out.size}</a>`;
  requestDraw();
  return out;
}
$('#render').onclick = e => busy(e.currentTarget, async () => {
  previewSink = null;
  try { await runRender((p, t) => prog('#rdProg', p, t)); prog('#rdProg', 1, 'Done'); }
  catch (err) { prog('#rdProg', 0, 'Stopped: ' + (err.message || err)); throw err; }
});
$('#sheetRender').onclick = () => { $('[data-tab=export]').click(); $('#render').click(); };

// ======================= thumbnail + subtitles file =======================
async function makeThumb() {
  if (!S.file) throw new Error('Add a video first');
  const clip = clipDuration(S);
  const t = S.cutaways[0] ? S.cutaways[0].start + .4 : S.zooms[0] ? S.zooms[0].start + .5 : clip * .35;
  pause(); await seekVideo(t); await loadFonts();
  const c = document.createElement('canvas'); c.width = 1080; c.height = 1920; const g = c.getContext('2d');
  renderFrame(g, S, Math.min(t, clip - .05), { noSubs: true });
  const hook = (S.seo?.thumbHook || (S.headline || S.topic || '').split('/')[0] || '').trim();
  if (hook) {
    const grad = g.createLinearGradient(0, 220, 0, 900); grad.addColorStop(0, 'rgba(0,0,0,.75)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad; g.fillRect(0, 220, 1080, 680);
    const words = parseMarks(hook.toUpperCase()), fam = S.hlFont !== 'auto' ? S.hlFont : 'Poppins', wt = S.hlFont !== 'auto' ? FONTS[fam] || 800 : 900;
    let size = 150, lines;
    for (; size > 60; size -= 6) {
      g.font = `${wt} ${size}px "${fam}", sans-serif`; lines = [[]]; let cur = 0;
      for (const w of words) { const add = g.measureText((lines.at(-1).length ? ' ' : '') + w.t).width; if (cur + add > 960 && lines.at(-1).length) { lines.push([w]); cur = g.measureText(w.t).width; } else { lines.at(-1).push(w); cur += add; } }
      if (lines.length <= 2) break;
    }
    g.textBaseline = 'top'; g.lineJoin = 'round';
    lines.forEach((l, i) => {
      const sp = g.measureText(' ').width, tw = l.reduce((a, w) => a + g.measureText(w.t).width, 0) + sp * (l.length - 1);
      let x = (1080 - tw) / 2; const y = 300 + i * size * 1.05;
      for (const w of l) { g.lineWidth = size * .14; g.strokeStyle = '#000'; g.strokeText(w.t, x, y); g.fillStyle = w.kw ? '#ffe400' : '#fff'; g.fillText(w.t, x, y); x += g.measureText(w.t).width + sp; }
    });
  }
  requestDraw();
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .92));
  return { url: URL.createObjectURL(blob), name: baseName() + '_thumbnail.jpg' };
}
$('#thumbBtn').onclick = e => busy(e.currentTarget, async () => {
  const th = await makeThumb();
  $('#thumbOut').innerHTML = `<img class="thumbImg" src="${th.url}" alt="Thumbnail"><a class="btn sm" href="${th.url}" download="${esc(th.name)}">Download thumbnail</a>`;
});
function srtText() {
  const ts = s => { const ms = Math.max(0, Math.round(s * 1000)), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, x = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  return S.subs.map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.end)}\n${s.words.map(w => w.t).join(' ')}\n`).join('\n');
}
function srtUrl() { return URL.createObjectURL(new Blob([srtText()], { type: 'text/plain' })); }
$('#srtBtn').onclick = () => { if (!S.subs.length) return toast('No subtitles yet', true); download(srtUrl(), baseName() + '.srt'); };

// ======================= project save / load =======================
const SAVE_KEYS = ['style', 'trimIn', 'trimOut', 'crop', 'bgmLvl', 'words', 'subs', 'caption', 'headline', 'topic', 'guestName', 'guestRole', 'hostName', 'hostRole',
  'credit', 'wm', 'dualSubs', 'cta', 'endDur', 'cards', 'zooms', 'cutaways', 'segments', 'thirds', 'frame', 'frameWide', 'frameTight', 'frameHost', 'facts', 'seo', 'cap', 'hlFont', 'pbar'];
$('#saveProj').onclick = () => {
  const data = Object.fromEntries(SAVE_KEYS.map(k => [k, S[k]])), nameOf = id => S.images.find(i => i.id === id)?.name || null;
  data.cutaways = S.cutaways.map(c => ({ ...c, img: nameOf(c.img) })); data.segments = S.segments.map(s => ({ ...s, img: nameOf(s.img) }));
  data.hero = nameOf(S.heroId); data.endGuestName = nameOf(S.endGuest); data.endHostName = nameOf(S.endHost);
  download(URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' })), 'fforfilms-project.json');
};
$('#loadProj').onchange = async e => {
  try {
    const data = JSON.parse(await e.target.files[0].text()), idOf = n => S.images.find(i => i.name === n)?.id || null;
    for (const k of SAVE_KEYS) if (k in data) S[k] = data[k];
    S.cutaways = (data.cutaways || []).map(c => ({ ...c, img: idOf(c.img) })).filter(c => c.img);
    S.segments = (data.segments || []).map(s => ({ ...s, img: idOf(s.img) }));
    S.heroId = idOf(data.hero) || S.heroId; S.endGuest = idOf(data.endGuestName); S.endHost = idOf(data.endHostName);
    syncInputs(); setStyle(S.style); refreshImages(); renderSEO(); renderCaps();
    if (S.file) { $('#trimIn').value = S.trimIn; $('#trimOut').value = S.trimOut; onTrim(); }
    toast('Project loaded');
  } catch { toast('Could not read that project file', true); }
  e.target.value = '';
};
function syncInputs() {
  for (const [id, k] of Object.entries(textFields)) $('#' + id).value = S[k] || '';
  $('#wmCorner').value = S.wm; $('#dualSubs').value = S.dualSubs ? '1' : '0'; $('#endDur').value = S.endDur; $('#bgmLvl').value = S.bgmLvl;
  $('#bgmLvlOut').textContent = (S.bgmLvl > 0 ? '+' : '') + S.bgmLvl + ' dB';
  for (const k of ['t', 'b', 'l', 'r']) $('#crop' + k.toUpperCase()).value = S.crop[k];
  $('#trimIn').value = S.trimIn; $('#trimOut').value = S.trimOut; $('#autoFrame').checked = S.autoFrame !== false;
}

// ======================= tabs, editor sheet, settings =======================
$('#tabs').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#tabs button').forEach(x => x.classList.toggle('on', x === b));
  $$('.panel').forEach(p => p.classList.toggle('on', p.dataset.panel === b.dataset.tab));
};
function openEditor(tab) { $('#editor').hidden = false; document.body.style.overflow = 'hidden'; if (tab) $(`[data-tab=${tab}]`)?.click(); requestAnimationFrame(() => { drawTimeline(); requestDraw(); }); }
function closeEditor() { pause(); $('#editor').hidden = true; document.body.style.overflow = ''; }
$('#openEditor').onclick = () => openEditor();
$('#closeEditor').onclick = closeEditor;

Object.assign(AI.cfg, store.get('cfg', {}));
async function checkStatus() {
  const h = await AI.health(); aiOK = !!(h.ok && h.hasKey);
  const st = $('#status'); st.classList.toggle('ok', aiOK); st.classList.toggle('off', !aiOK);
  st.querySelector('span').textContent = aiOK ? 'AI ready' : 'AI off';
  st.title = aiOK ? 'Groq connected' : 'Add your Groq key in Settings';
  return aiOK;
}
function saveKey(k) { AI.cfg.key = k; store.set('cfg', AI.cfg); return checkStatus(); }
$('#status').onclick = () => $('#openSettings').click();
$('#openSettings').onclick = () => {
  $('#cfgBase').value = AI.cfg.base; $('#cfgKey').value = AI.cfg.key; $('#cfgChat').value = AI.cfg.chatModel; $('#cfgStt').value = AI.cfg.sttModel;
  $('#settings').hidden = false;
};
$('#closeSettings').onclick = () => $('#settings').hidden = true;
$('#removeKey').onclick = async () => { $('#cfgKey').value = ''; await saveKey(''); toast('Key removed from this device'); };
$('#setForm').onsubmit = async e => {
  e.preventDefault();
  Object.assign(AI.cfg, { base: $('#cfgBase').value.trim(), key: $('#cfgKey').value.trim(), chatModel: $('#cfgChat').value.trim() || 'llama-3.3-70b-versatile', sttModel: $('#cfgStt').value.trim() || 'whisper-large-v3' });
  store.set('cfg', AI.cfg); $('#settings').hidden = true; await checkStatus(); toast('Saved');
};

// =====================================================================
// CHAT: attach clip + photos -> asks the style -> does the whole edit -> take requests
// =====================================================================
const thread = $('#thread');
const A = { video: null, images: [], bgm: null };
let busyChat = false, project = false;
const STYLE_NAME = { red: 'Red Style', black: 'Black Style', dual: 'Dual Palette' };

function scrollDown() { requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' })); }
function aiMsg(html) {
  const m = document.createElement('div'); m.className = 'msg ai';
  m.innerHTML = `<div class="av">F</div><div class="body">${html}</div>`;
  thread.appendChild(m); scrollDown(); return m.querySelector('.body');
}
function meMsg(text, files) {
  const m = document.createElement('div'); m.className = 'msg me';
  const fl = files.length ? `<div class="files">${files.map(f => f.type.startsWith('image') ? `<img src="${f._url || (f._url = URL.createObjectURL(f))}" alt="">` :
    `<span class="fileChip">${f.type.startsWith('video') ? '🎬' : '🎵'} <span>${esc(f.name)}</span></span>`).join('')}</div>` : '';
  m.innerHTML = `<div>${fl}${text ? `<div class="bubble">${esc(text)}</div>` : ''}</div>`;
  thread.appendChild(m); scrollDown();
}

function welcome() {
  thread.innerHTML = '';
  const b = aiMsg(`<div class="welcome"><h1>What are we editing today?</h1>
    <p>Send the interview clip and any photos or posters with <b>+</b>. Add your caption or names if you like. I'll ask the style, then do the whole Short: framing, trim, captions, zooms, cutaways, music, render, title and description.</p></div>
    <div class="chips"><button class="chip" data-attach="video">Attach video</button><button class="chip" data-attach="images">Add photos</button><button class="chip" data-attach="bgm">Add music</button></div>`);
  if (!AI.cfg.key && !aiOK) keyCard(b);
}
function keyCard(into) {
  const k = document.createElement('div'); k.className = 'keyCard';
  k.innerHTML = `<label for="chatKey">Groq API key <span class="hint">needed for subtitles, planning and SEO. Saved only on this device.</span></label>
    <div class="keyRow"><input type="password" id="chatKey" placeholder="gsk_…" autocomplete="off" spellcheck="false"><button class="btn hot sm" type="button" id="chatKeySave">Save key</button></div>
    <p class="hint">Free key at console.groq.com/keys</p>`;
  into.appendChild(k);
  k.querySelector('#chatKeySave').onclick = async () => {
    const v = k.querySelector('#chatKey').value.trim(); if (!v) return toast('Paste the key first', true);
    await saveKey(v); k.innerHTML = '<p class="hint">✓ Key saved on this device.</p>';
  };
}
thread.addEventListener('click', e => {
  const a = e.target.closest('[data-attach]'); if (a) ({ video: $('#cVid'), images: $('#cImg'), bgm: $('#cBgm') })[a.dataset.attach].click();
  const s = e.target.closest('[data-say]'); if (s && !busyChat) { $('#msg').value = s.dataset.say; send(); }
  const ed = e.target.closest('[data-editor]'); if (ed) openEditor(ed.dataset.editor || undefined);
});

// composer
const msg = $('#msg');
msg.addEventListener('input', () => { msg.style.height = 'auto'; msg.style.height = Math.min(160, msg.scrollHeight) + 'px'; });
msg.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !PHONE) { e.preventDefault(); send(); } });
$('#plusBtn').onclick = e => { e.stopPropagation(); $('#plusMenu').hidden = !$('#plusMenu').hidden; };
document.addEventListener('click', e => { if (!e.target.closest('#plusMenu,#plusBtn')) $('#plusMenu').hidden = true; });
$('#cVid').onchange = e => { if (e.target.files[0]) A.video = e.target.files[0]; e.target.value = ''; $('#plusMenu').hidden = true; renderAtts(); };
$('#cImg').onchange = e => { A.images.push(...e.target.files); e.target.value = ''; $('#plusMenu').hidden = true; renderAtts(); };
$('#cBgm').onchange = e => { if (e.target.files[0]) A.bgm = e.target.files[0]; e.target.value = ''; $('#plusMenu').hidden = true; renderAtts(); };
function renderAtts() {
  const items = [];
  if (A.video) items.push(['video', 0, `🎬 <span>${esc(A.video.name)}</span>`]);
  A.images.forEach((f, i) => items.push(['img', i, `<img src="${f._url || (f._url = URL.createObjectURL(f))}" alt=""><span>${esc(f.name)}</span>`]));
  if (A.bgm) items.push(['bgm', 0, `🎵 <span>${esc(A.bgm.name)}</span>`]);
  $('#atts').innerHTML = items.map(([k, i, h]) => `<span class="att">${h}<button type="button" data-rm="${k}" data-i="${i}" aria-label="Remove">✕</button></span>`).join('');
}
$('#atts').onclick = e => {
  const b = e.target.closest('[data-rm]'); if (!b) return;
  if (b.dataset.rm === 'video') A.video = null; else if (b.dataset.rm === 'bgm') A.bgm = null; else A.images.splice(+b.dataset.i, 1);
  renderAtts();
};
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => e.preventDefault()));
document.addEventListener('drop', e => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])];
  if (!$('#editor').hidden) {
    const v = files.find(f => f.type.startsWith('video')); if (v) loadVideo(v).catch(err => toast(err.message, true));
    const im = files.filter(f => f.type.startsWith('image')); if (im.length) addImages(im);
    const a = files.find(f => f.type.startsWith('audio')); if (a) loadBgm(a);
    return;
  }
  const v = files.find(f => f.type.startsWith('video')); if (v) A.video = v;
  A.images.push(...files.filter(f => f.type.startsWith('image')));
  const a = files.find(f => f.type.startsWith('audio')); if (a) A.bgm = a;
  renderAtts();
});
$('#composer').onsubmit = e => { e.preventDefault(); send(); };
$('#newChat').onclick = () => { if (busyChat) return toast('Wait for the current job to finish'); project = false; A.video = null; A.images = []; A.bgm = null; renderAtts(); welcome(); };

async function send() {
  if (busyChat) return toast('Still working on the last request');
  const text = msg.value.trim(), files = [A.video, ...A.images, A.bgm].filter(Boolean);
  if (!text && !files.length) return;
  msg.value = ''; msg.style.height = 'auto';
  meMsg(text, files);
  const pending = { video: A.video, images: [...A.images], bgm: A.bgm };
  A.video = null; A.images = []; A.bgm = null; renderAtts();

  if (pending.video) return askStyle(pending, text);
  if (!project) {
    if (pending.images.length || pending.bgm) { A.images = pending.images; A.bgm = pending.bgm; renderAtts(); aiMsg('<p>Got them. Now add the interview video with <b>+</b> and send.</p>'); return; }
    const k = /^gsk_\w+/.exec(text);
    if (k) { await saveKey(k[0]); aiMsg('<p>Key saved on this device. Now send the interview video.</p>'); return; }
    aiMsg('<p>Send the interview video first (tap <b>+</b>). Photos, posters and music are optional.</p>'); return;
  }
  return editRequest(text, pending);
}

function askStyle(pending, text) {
  const b = aiMsg(`<p>Which style should I edit this in?</p>
    <div class="choices">
      <button class="choice" data-style="red"><span class="mini red"><i class="h"></i><i class="b"></i><i class="s"></i><i class="p"></i></span><span><b>Red Style</b><small>Grid, red glow, 3-line headline, hero cut-out, word pop</small></span></button>
      <button class="choice" data-style="black"><span class="mini black"><i class="h"></i><i class="b"></i><i class="s"></i></span><span><b>Black Style</b><small>Clean podcast look, one-line headline, end card</small></span></button>
      <button class="choice" data-style="dual"><span class="mini dual"><i class="t"></i><i class="u"></i><i class="c"></i></span><span><b>Dual Palette</b><small>Best Edit: stacked panels, hard cuts, highlight caption</small></span></button>
    </div>
    <div class="sub">Caption look</div>
    <div class="chips capChips">${Object.entries(CAPTION_PRESETS).map(([k, l]) => `<button class="chip ${S.cap.preset === k ? 'on' : ''}" data-cap="${k}">${l.replace(' (style default)', '')}</button>`).join('')}</div>`);
  b.querySelector('.capChips').onclick = e => {
    const c = e.target.closest('[data-cap]'); if (!c) return;
    S.cap.preset = c.dataset.cap; store.set('cap', S.cap); renderCaps();
    b.querySelectorAll('[data-cap]').forEach(x => x.classList.toggle('on', x === c));
  };
  b.querySelector('.choices').onclick = e => {
    const c = e.target.closest('.choice'); if (!c || busyChat) return;
    b.querySelectorAll('.choice').forEach(x => { x.disabled = true; x.classList.toggle('picked', x === c); });
    ensureAudio();
    runPipeline(c.dataset.style, pending, text);
  };
}

const STEPS = [['load', 'Reading the video and photos'], ['frame', 'Cleaning the frame'], ['faces', 'Tracking faces and camera cuts'],
  ['words', 'Transcribing and fixing names'], ['trim', 'Trimming leftover words'], ['plan', 'Headline, zooms, cutaways and cuts'],
  ['cut', 'Cutting out photos'], ['render', 'Rendering 1080x1920'], ['seo', 'Title, description, captions and thumbnail']];

function progressMsg(title, steps) {
  const b = aiMsg(`<p>${esc(title)}</p><div class="runBox"><canvas width="216" height="384"></canvas><div>
    <ol class="steps">${steps.map(([id, l]) => `<li data-id="${id}"><i></i><span>${l}</span><small></small></li>`).join('')}</ol>
    <div class="bar"><i></i></div><div class="barText"></div></div></div>`);
  const cnv = b.querySelector('canvas'); previewSink = cnv;
  const api = {
    el: b,
    step(id, state, detail = '') { const li = b.querySelector(`li[data-id="${id}"]`); if (li) { li.className = state; li.querySelector('small').textContent = detail; } },
    prog(p, t) { b.querySelector('.bar i').style.width = Math.round((p || 0) * 100) + '%'; b.querySelector('.barText').textContent = t || ''; },
    snap() { sinkFrom(cv); },
  };
  return api;
}

function resetProject() {
  pause();
  Object.assign(S, { words: [], subs: [], cards: [], zooms: [], cutaways: [], segments: [], thirds: [], images: [], heroId: null, endGuest: null, endHost: null,
    bgm: null, track: null, headline: '', topic: '', seo: null, lowConf: [], crop: { t: 0, b: 0, l: 0, r: 0 }, guestName: '', hostName: '', credit: '', endDur: 4.5, autoFrame: true });
  clearCache(); syncInputs(); renderSEO();
}

async function runPipeline(style, pending, text) {
  busyChat = true;
  const P = progressMsg(`Editing in ${STYLE_NAME[style]}.`, STEPS);
  const notes = [], note = (t, warn) => notes.push({ t, warn });
  try {
    await checkStatus();
    resetProject(); setStyle(style);
    S.caption = text || ''; $('#caption').value = S.caption;
    // names typed like "guest: X" / "host: Y"
    const g = /guest\s*[:=-]\s*([^\n,;]+)/i.exec(text || ''), h = /host\s*[:=-]\s*([^\n,;]+)/i.exec(text || '');
    if (g) S.guestName = g[1].trim(); if (h) S.hostName = h[1].trim();

    P.step('load', 'run'); P.prog(0, 'Opening the video…');
    await loadVideo(pending.video);
    if (pending.images.length) { const bad = await addImages(pending.images); if (bad.length) note(`Could not open ${bad.join(', ')} (use JPG, PNG or WebP).`, true); }
    if (pending.bgm) await loadBgm(pending.bgm);
    if (!S.audioBuf) note('Could not read the sound track of this video, so there are no subtitles and no voice in the render.', true);
    P.step('load', 'done', `${S.vw}x${S.vh} · ${fmt(S.dur)}`); P.snap();

    P.step('frame', 'run');
    const found = [];
    for (const f of [.2, .5, .8]) { await seekVideo(S.dur * f); found.push(detectBars()); }
    const crop = { t: Math.min(...found.map(x => x.t)), b: Math.min(...found.map(x => x.b)), l: Math.min(...found.map(x => x.l)), r: Math.min(...found.map(x => x.r)) };
    setCrop(crop); P.step('frame', 'done', crop.t + crop.b + crop.l + crop.r ? 'Bars removed' : 'Clean');

    P.step('faces', 'run');
    try {
      const tr = await analyse(pending.video, 0, S.dur, { step: S.dur > 150 ? 0.5 : 0.25, onProgress: (p, t) => P.prog(p, t) });
      if (tr.found < tr.prim.length * 0.15) { S.track = null; P.step('faces', 'done', 'No clear face'); note('No clear face was found, so framing is centred. Adjust it in the editor if needed.', true); }
      else { S.track = tr; P.step('faces', 'done', `${tr.cuts.length} camera cut${tr.cuts.length === 1 ? '' : 's'}`); }
    } catch (e) { S.track = null; P.step('faces', 'skip', 'Skipped'); note('Face tracking could not run, so framing is centred (' + String(e?.message || e).slice(0, 120) + ').', true); }
    requestDraw(); P.snap();

    if (aiOK && S.audioBuf) {
      P.step('words', 'run');
      try {
        await runTranscribe((p, t) => P.prog(p, t)); P.step('words', 'done', `${S.words.length} words`);
        for (const l of (S.lowConf || []).slice(0, 3)) note(`Unclear speech at ${fmt(l.s)}–${fmt(l.e)}. Check those subtitles.`, true);
      } catch (e) { P.step('words', 'fail', 'Failed'); note('Transcription failed: ' + e.message, true); }
    } else { P.step('words', 'skip', aiOK ? 'No sound' : 'AI off'); if (!aiOK) note('AI is off (no Groq key), so there are no subtitles and the plan uses simple rules.', true); }

    P.step('trim', 'run');
    if (S.words.length) {
      const tr = AI.autoTrim(S.words, S.track?.cuts, S.trimIn, S.trimOut), d = tr.start - S.trimIn;
      if (d > 0.01 || tr.end < S.trimOut - 0.05) {
        S.words = S.words.map(w => ({ ...w, s: w.s - d, e: w.e - d })).filter(w => w.s >= -0.05);
        $('#trimIn').value = r2(tr.start); $('#trimOut').value = r2(tr.end); onTrim();
        S.subs = AI.chunkSubs(S.words, S.cap.words || 3); renderSubs();
      }
      P.step('trim', 'done', tr.dropped ? `Cut “${tr.dropped}”` : 'Clean start');
      if (tr.dropped) note(`Cut the leftover words “${tr.dropped}” from the start.`);
    } else P.step('trim', 'skip', 'No transcript');

    const people = S.images.filter(i => !AI.isPosterName(i.name));
    S.heroId = (people.find(i => i.cut) || people[0] || S.images[0])?.id || null;
    if (style === 'black') { S.endGuest = people[0]?.id || null; S.endHost = people[1]?.id || null; }
    refreshImages();

    P.step('plan', 'run'); P.prog(.3, 'Planning…');
    let plan = null;
    if (aiOK) { try { plan = await AI.aiPlan(S, AI.sentences(S.words)); } catch (e) { note('AI planning failed, used simple rules: ' + e.message, true); } }
    if (!plan) plan = AI.quickPlan(S, AI.sentences(S.words));
    if (style !== 'dual' && !plan.headline && !S.headline) plan.headline = (S.caption || (S.guestName ? S.guestName + "'S INTERVIEW" : '')).toUpperCase().slice(0, 60);
    if (style === 'dual' && !plan.topic && !S.topic) plan.topic = S.caption.slice(0, 70) || (S.guestName ? `${S.guestName} in conversation` : '');
    applyPlan(plan);
    if (style === 'black' && !S.guestName && !people.length) { S.endDur = 0; $('#endDur').value = 0; onTrim(); }
    if ((style === 'black' || style === 'dual') && !S.guestName) note('No guest name was given, so there is no name caption. Tell me the name and I will add it.');
    P.step('plan', 'done', style === 'dual' ? `${S.segments.length} layout cuts` : `${S.zooms.length} zooms · ${S.cutaways.length} cutaways`);
    T = Math.min(1, clipDuration(S) / 3); await seekVideo(T); requestDraw(); await sleep(50); P.snap();

    P.step('cut', 'run');
    const toCut = style === 'red' ? [S.images.find(i => i.id === S.heroId)] : style === 'black' ? [S.endGuest, S.endHost].map(id => S.images.find(i => i.id === id)) : [];
    const need = toCut.filter(i => i && !i.cut);
    if (need.length) {
      try {
        for (const it of need) {
          const fresh = await cutOut(it, m => P.prog(.5, 'Cut-out: ' + m));
          if (S.heroId === it.id) S.heroId = fresh.id; if (S.endGuest === it.id) S.endGuest = fresh.id; if (S.endHost === it.id) S.endHost = fresh.id;
        }
        clearCache('hero'); refreshImages(); P.step('cut', 'done', `${need.length} photo${need.length > 1 ? 's' : ''}`);
      } catch (e) { P.step('cut', 'skip', 'Used as they are'); note('Background removal could not run, so photos are used as they are (' + String(e?.message || e).slice(0, 140) + ').', true); }
    } else P.step('cut', 'skip', style === 'dual' ? 'Not needed' : toCut.some(Boolean) ? 'Already cut out' : 'No photos');
    if (style === 'red' && !S.heroId) note('No photo for the bottom hero area. Send one and say "use this as the hero".', true);
    if (S.images.length > 1) note(`Images are used in the order you sent them${style === 'black' && S.endGuest ? ' (first person photo = guest, second = host on the end card)' : ''}.`);
    if (!pending.bgm && style !== 'dual') note('No background music was sent. Attach music and say "add this music" if you want it.');

    P.step('render', 'run');
    const out = await runRender((p, t) => P.prog(p, t));
    P.step('render', 'done', out.method === 'live' ? 'Live recording' : out.codec);
    if (out.note) note(out.note, true);
    if (!out.h264) note('This browser could not make H.264. For Instagram use Chrome on a recent phone or computer.', true);

    let thumb = null;
    P.step('seo', 'run');
    if (aiOK) { try { await runSEO(); } catch (e) { note('SEO writing failed: ' + e.message, true); } }
    try { thumb = await makeThumb(); } catch (e) { console.warn(e); }
    P.step('seo', aiOK ? 'done' : 'skip', aiOK ? '' : 'AI off'); P.prog(1, 'Done');
    project = true;
    resultMsg(out, thumb, notes, `Here's your ${STYLE_NAME[style]} Short.`);
  } catch (e) {
    console.error(e);
    const cur = P.el.querySelector('li.run'); if (cur) { cur.className = 'fail'; cur.querySelector('small').textContent = 'Failed'; }
    P.prog(0, '');
    aiMsg(`<p>That stopped: ${esc(e.message || e)}</p><p>Try again, or open the editor to finish it by hand.</p><div class="chips"><button class="chip" data-editor="">Open editor</button></div>`);
  } finally { busyChat = false; previewSink = null; }
}

function resultMsg(out, thumb, notes, intro) {
  const srt = S.subs.length ? srtUrl() : null;
  const b = aiMsg(`<p>${esc(intro)}</p>
    <video class="resVid" src="${out.url}" controls playsinline></video>
    <div class="actions">
      <a class="btn red" href="${out.url}" download="${esc(out.name)}">Download video · ${out.size}</a>
      ${thumb ? `<a class="btn" href="${thumb.url}" download="${esc(thumb.name)}">Thumbnail</a>` : ''}
      ${srt ? `<a class="btn" href="${srt}" download="${esc(baseName())}.srt">Subtitles .srt</a>` : ''}
      <button class="btn" data-editor="">Open editor</button>
    </div>
    ${thumb ? `<img class="thumbImg" src="${thumb.url}" alt="Thumbnail">` : ''}
    ${notes.length ? `<ul class="notes">${notes.map(n => `<li class="${n.warn ? 'warn' : ''}">${esc(n.t)}</li>`).join('')}</ul>` : ''}
    ${S.seo ? `<details class="more" open><summary>Title, description and captions</summary>${seoHTML()}</details>` : ''}
    <p>Want any changes? Just tell me, for example:</p>
    <div class="chips">
      <button class="chip" data-say="Make the headline shorter and punchier">Shorter headline</button>
      <button class="chip" data-say="Use karaoke box captions with a yellow highlight">Karaoke captions</button>
      <button class="chip" data-say="Use neon glow captions in cyan">Neon captions</button>
      <button class="chip" data-say="Make the captions bigger and move them a bit higher">Bigger captions</button>
      <button class="chip" data-say="Switch to ${S.style === 'dual' ? 'Red Style' : 'Dual Palette'}">Try ${S.style === 'dual' ? 'Red' : 'Dual Palette'}</button>
      <button class="chip" data-say="Add a progress bar">Progress bar</button>
    </div>`);
  return b;
}

// ---------- requests after the first edit ----------
function editableState() {
  const idx = id => S.images.findIndex(i => i.id === id);
  return { style: S.style, headline: S.headline, topic: S.topic, guestName: S.guestName, guestRole: S.guestRole, hostName: S.hostName, hostRole: S.hostRole,
    credit: S.credit, cta: S.cta, wm: S.wm, cards: S.cards, zooms: S.zooms, cutaways: S.cutaways.map(c => ({ ...c, img: idx(c.img) })),
    segments: S.segments.map(s => ({ ...s, img: s.img ? idx(s.img) : null })), thirds: S.thirds, cap: S.cap, hlFont: S.hlFont, pbar: S.pbar, dualSubs: S.dualSubs,
    bgmLvl: S.bgmLvl, endDur: S.endDur, trimIn: S.trimIn, trimOut: S.trimOut, editLength: r2(clipDuration(S)), sourceLength: r2(S.dur), hasMusic: !!S.bgm };
}
const FONT_LIST = Object.keys(FONTS);
function applyChanges(ch) {
  const done = [];
  if (ch.style && ['red', 'black', 'dual'].includes(ch.style) && ch.style !== S.style) { setStyle(ch.style); done.push('style'); }
  for (const k of ['headline', 'topic', 'guestName', 'guestRole', 'hostName', 'hostRole', 'credit', 'cta']) if (typeof ch[k] === 'string') { S[k] = ch[k]; done.push(k); }
  if (ch.wm === 'left' || ch.wm === 'right') S.wm = ch.wm;
  const plan = AI.sanitizePlan(S, { cards: ch.cards, zooms: ch.zooms, cutaways: ch.cutaways, segments: ch.segments, thirds: ch.thirds });
  for (const k of ['cards', 'zooms', 'cutaways', 'segments', 'thirds']) if (plan[k] && Array.isArray(ch[k])) { S[k] = plan[k]; done.push(k); }
  if (ch.cap && typeof ch.cap === 'object') {
    const c = ch.cap, cap = S.cap;
    if (CAPTION_PRESETS[c.preset]) cap.preset = c.preset;
    if (c.font === 'auto' || FONT_LIST.includes(c.font)) cap.font = c.font;
    if (+c.scale) cap.scale = Math.max(.6, Math.min(1.6, +c.scale));
    if (c.dy != null && !isNaN(+c.dy)) cap.dy = Math.max(-500, Math.min(300, +c.dy));
    if (['auto', 'on', 'off'].includes(c.upper)) cap.upper = c.upper;
    if (/^#[0-9a-f]{6}$/i.test(c.accent || '')) cap.accent = c.accent;
    if (/^#[0-9a-f]{6}$/i.test(c.kwColor || '')) cap.kwColor = c.kwColor;
    if ([1, 2, 3].includes(+c.words) && +c.words !== cap.words) { cap.words = +c.words; if (S.words.length) S.subs = AI.chunkSubs(S.words, cap.words); }
    store.set('cap', cap); done.push('captions');
  }
  if (ch.hlFont === 'auto' || FONT_LIST.includes(ch.hlFont)) { S.hlFont = ch.hlFont; done.push('headline font'); }
  if (typeof ch.pbar === 'boolean') S.pbar = ch.pbar;
  if (typeof ch.dualSubs === 'boolean') S.dualSubs = ch.dualSubs;
  if (ch.bgmLvl != null && !isNaN(+ch.bgmLvl)) S.bgmLvl = Math.max(-12, Math.min(12, +ch.bgmLvl));
  if (ch.endDur != null && !isNaN(+ch.endDur)) S.endDur = Math.max(0, Math.min(8, +ch.endDur));
  if (ch.trimIn != null || ch.trimOut != null) {
    const ni = Math.max(0, Math.min(+(ch.trimIn ?? S.trimIn), S.dur - .5)), no = Math.max(ni + .5, Math.min(+(ch.trimOut ?? S.trimOut), S.dur)), d = ni - S.trimIn;
    S.words = S.words.map(w => ({ ...w, s: w.s - d, e: w.e - d })).filter(w => w.s >= -0.05 && w.e <= no - ni + .2);
    S.subs = AI.chunkSubs(S.words, S.cap.words || 3);
    const shift = a => a.map(x => ({ ...x, ...(x.start != null ? { start: r2(x.start - d), end: r2(x.end - d) } : {}), ...(x.at != null ? { at: r2(x.at - d) } : {}) })).filter(x => (x.end ?? x.at + 1) > 0);
    for (const k of ['zooms', 'cutaways', 'segments', 'thirds']) S[k] = shift(S[k]);
    $('#trimIn').value = r2(ni); $('#trimOut').value = r2(no); onTrim(); done.push('trim');
  }
  if (Array.isArray(ch.fixWords) && ch.fixWords.length) {
    const clean = s => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
    for (const { from, to } of ch.fixWords) {
      if (!from || to == null) continue;
      for (const w of S.words) if (clean(w.t) === clean(from)) w.t = w.t.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), to) || to;
      for (const s of S.subs) for (const w of s.words) if (clean(w.t) === clean(from)) w.t = w.t.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), to) || to;
    }
    done.push('subtitle words');
  }
  if (!S.guestName) S.thirds = S.thirds.filter(t => t.who !== 'guest');
  syncInputs(); renderCaps(); renderLists(); clearCache(); requestDraw();
  return done;
}

async function editRequest(text, pending) {
  busyChat = true;
  try {
    let added = [];
    if (pending.images.length) { await addImages(pending.images); added.push(`${pending.images.length} image${pending.images.length > 1 ? 's' : ''}`); }
    if (pending.bgm) { if (await loadBgm(pending.bgm)) added.push('the music'); }
    if (!text && added.length) text = pending.bgm ? 'Add this background music.' : 'Use the new images as cutaways where they fit.';
    if (!aiOK) {
      if (added.length) { aiMsg(`<p>Added ${added.join(' and ')}. AI is off, so open the editor to place them, then render.</p><div class="chips"><button class="chip" data-editor="edit">Open editor</button></div>`); }
      else aiMsg('<p>Changes by message need the Groq key. Add it in Settings, or make the change in the editor.</p><div class="chips"><button class="chip" data-editor="">Open editor</button></div>');
      return;
    }
    const P = progressMsg('On it.', [['think', 'Working out the changes'], ['render', 'Rendering 1080x1920']]);
    P.step('think', 'run'); P.prog(.2, 'Thinking…');
    const { reply, changes } = await AI.aiEdit(editableState(), text + (added.length ? ` (User just attached ${added.join(' and ')}; image indexes ${S.images.length - pending.images.length}-${S.images.length - 1} are new.)` : ''), AI.sentences(S.words), S.images);
    const done = applyChanges(changes);
    if (pending.bgm && S.bgm) done.push('music');
    if (!done.length && !added.length) { P.step('think', 'done', 'No changes'); P.step('render', 'skip', ''); P.prog(1, ''); aiMsg(`<p>${esc(reply)}</p>`); previewSink = null; return; }
    if (done.includes('style') && aiOK) { try { applyPlan(await AI.aiPlan(S, AI.sentences(S.words))); } catch {} }
    P.step('think', 'done', done.slice(0, 3).join(', ')); requestDraw(); P.snap();
    P.step('render', 'run');
    const out = await runRender((p, t) => P.prog(p, t));
    P.step('render', 'done', out.codec); P.prog(1, 'Done');
    if (done.includes('style') || done.includes('headline') || done.includes('topic')) { try { await runSEO(); } catch {} }
    let thumb = null; try { thumb = await makeThumb(); } catch {}
    resultMsg(out, thumb, out.note ? [{ t: out.note, warn: true }] : [], reply);
  } catch (e) {
    console.error(e); aiMsg(`<p>That didn't work: ${esc(e.message || e)}</p>`);
  } finally { busyChat = false; previewSink = null; }
}

// ======================= boot =======================
(async () => {
  renderCaps(); setStyle(S.style); syncInputs(); refreshImages();
  window.__ffBoot = true; document.getElementById('bootErr')?.remove();
  await checkStatus();
  welcome();
  await loadFonts(); draw();
})();
window.addEventListener('error', e => { if (window.__ffBoot && e.message) toast('Error: ' + e.message, true); });
window.addEventListener('unhandledrejection', e => { if (window.__ffBoot) toast('Error: ' + (e.reason?.message || e.reason), true); });
