import { renderFrame, clipDuration, totalDuration, clearCache, parseMarks } from './engine.js';
import * as AI from './ai.js';
import { analyse, segmentPerson } from './track.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const r2 = x => Math.round(x * 100) / 100;
const fmt = s => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return m + ':' + (s % 60).toFixed(1).padStart(4, '0'); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k, d) { try { const v = localStorage.getItem('ff_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ff_' + k, JSON.stringify(v)); } catch {} } };

// ---------------- state ----------------
const vid = $('#vid'), cv = $('#cv'), ctx = cv.getContext('2d');
const S = {
  style: store.get('style', 'red'), vid: null, vw: 0, vh: 0, file: null, dur: 0, trimIn: 0, trimOut: 0,
  crop: { t: 0, b: 0, l: 0, r: 0 }, images: [], heroId: null, endGuest: null, endHost: null,
  bgm: null, bgmLvl: 0, words: [], subs: [], caption: '', headline: '', topic: '',
  guestName: '', guestRole: '', hostName: '', hostRole: '', credit: '', wm: 'right', dualSubs: false,
  cta: "COMMENT 'LINK' FOR THE FULL EPISODE", endDur: 4.5,
  cards: [], zooms: [], cutaways: [], segments: [], thirds: [],
  frame: { fx: .5, fy: .42, z: 1 }, frameWide: { fx: .5, fy: .45, z: 1 }, frameTight: { fx: .5, fy: .38, z: 1.25 }, frameHost: { fx: .5, fy: .4, z: 1 },
  facts: '', audioBuf: null, voiceGain: 1, wave: null,
};
let T = 0, playing = false, vStart = 0, exporting = false, imgSeq = 0;

// ---------------- helpers ----------------
function toast(msg, bad) {
  const el = $('#toast'); el.textContent = msg; el.classList.toggle('bad', !!bad); el.classList.add('on');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), bad ? 6000 : 3200);
}
function prog(id, p, text) {
  const el = $(id); if (p == null) { el.classList.remove('on'); return; }
  el.classList.add('on'); el.querySelector('i').style.width = Math.round(p * 100) + '%'; el.querySelector('span').textContent = text || '';
}
async function busy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { console.error(e); toast(e.message || String(e), true); } finally { btn.disabled = false; }
}

// ---------------- drawing ----------------
let drawQueued = false;
function requestDraw() { if (drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); }
let slowFrames = 0;
function draw() {
  const t0 = performance.now();
  renderFrame(ctx, S, T);
  if (!S.lite && playing) { if (performance.now() - t0 > 28) { if (++slowFrames > 15) { S.lite = true; console.info('Lite drawing on: device is slow'); } } else slowFrames = Math.max(0, slowFrames - 1); }
  $('#tCur').textContent = fmt(T);
  const tot = totalDuration(S);
  $('#scrub').value = tot ? Math.round(T / tot * 1000) : 0;
  drawTimeline();
  markActiveSub();
}

// ---------------- audio graph ----------------
let ac = null, voiceNode, bgmGain, recDest, bgmSrc = null, voiceSrc = null, voiceAt = 0, voiceT0 = 0;
vid.muted = true; // sound comes from the decoded audio track through Web Audio
function ensureAudio() {
  if (ac) { if (ac.state === 'suspended') ac.resume().catch(() => {}); return; }
  ac = new AudioContext();
  voiceNode = ac.createGain(); bgmGain = ac.createGain(); bgmGain.gain.value = 0;
  const lim = ac.createDynamicsCompressor();
  lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = .003; lim.release.value = .12;
  voiceNode.connect(lim); bgmGain.connect(lim);
  lim.connect(ac.destination);
  recDest = ac.createMediaStreamDestination(); lim.connect(recDest);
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
  for (const w of S.words) {
    const last = iv.at(-1);
    if (last && w.s - last[1] < .4) last[1] = Math.max(last[1], w.e); else iv.push([w.s, w.e]);
  }
  return iv;
}
function startBgm(t0) {
  stopBgm(); if (!S.bgm || !ac) return;
  const L = bgmLevels(), clip = clipDuration(S), total = totalDuration(S), now = ac.currentTime + .03, norm = S.bgm.norm;
  bgmSrc = ac.createBufferSource(); bgmSrc.buffer = S.bgm.buffer; bgmSrc.loop = true; bgmSrc.connect(bgmGain);
  bgmSrc.start(now, t0 % S.bgm.buffer.duration);
  const g = bgmGain.gain; g.cancelScheduledValues(0);
  const at = t => now + Math.max(0, t - t0);
  const lvl = db => dbg(db) * norm;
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
  if (total - fo > t0) { g.setValueAtTime(lvl(endLvl), at(total - fo)); }
  g.linearRampToValueAtTime(0.0001, at(total));
}
function startVoice(t0) {
  stopVoice(); voiceT0 = t0;
  if (!S.audioBuf || !ac) return;
  const clip = clipDuration(S); if (t0 >= clip) return;
  voiceSrc = ac.createBufferSource(); voiceSrc.buffer = S.audioBuf; voiceSrc.connect(voiceNode);
  voiceAt = ac.currentTime + 0.02;
  voiceSrc.start(voiceAt, S.trimIn + t0, clip - t0);
}
function stopVoice() { if (voiceSrc) { try { voiceSrc.stop(); } catch {} voiceSrc.disconnect(); voiceSrc = null; } vid.playbackRate = 1; }
function stopBgm() { if (bgmSrc) { try { bgmSrc.stop(); } catch {} bgmSrc.disconnect(); bgmSrc = null; } if (bgmGain) { bgmGain.gain.cancelScheduledValues(0); bgmGain.gain.value = 0; } }

// ---------------- playback ----------------
function setIcon() { $('#playIco').innerHTML = playing ? '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>' : '<path d="M7 4l13 8-13 8z"/>'; }
function seekVideo(t) {
  return new Promise(res => {
    if (!S.vid) return res();
    const target = S.trimIn + Math.min(t, Math.max(0, clipDuration(S) - 0.04));
    if (Math.abs(vid.currentTime - target) < 0.001) return res();
    const done = () => { vid.removeEventListener('seeked', done); res(); };
    vid.addEventListener('seeked', done); vid.currentTime = target;
    setTimeout(done, 1500);
  });
}
async function seek(t) {
  T = Math.max(0, Math.min(t, totalDuration(S)));
  if (playing) pause();
  await seekVideo(T); requestDraw();
}
async function play() {
  if (!S.vid || exporting && !play.allow) return;
  ensureAudio();
  const total = totalDuration(S), clip = clipDuration(S);
  if (T >= total - .05) T = 0;
  playing = true; setIcon();
  if (ac.state === 'suspended') { try { await ac.resume(); } catch {} }
  if (T < clip) {
    await seekVideo(T);
    vid.muted = true;
    try { await vid.play(); }
    catch (e) { console.warn(e); toast('The browser blocked playback. Tap play again.', true); playing = false; setIcon(); return false; }
    startVoice(vid.currentTime - S.trimIn);
  }
  else vStart = performance.now() - (T - clip) * 1000;
  startBgm(T);
  loop();
  return true;
}
function pause() {
  playing = false; setIcon(); vid.pause(); stopBgm(); stopVoice();
}
function loop() {
  if (!playing) return;
  const clip = clipDuration(S), total = totalDuration(S);
  if (T < clip) {
    T = vid.currentTime - S.trimIn;
    if (voiceSrc) { // keep picture locked to the voice
      const want = voiceT0 + Math.max(0, ac.currentTime - voiceAt), diff = T - want;
      if (Math.abs(diff) > 0.3) vid.currentTime = S.trimIn + want;
      else vid.playbackRate = Math.max(0.95, Math.min(1.05, 1 - diff * 0.6));
    }
    if (T >= clip - 0.02 || vid.ended) {
      stopVoice();
      vid.pause();
      if (total > clip) { T = clip; vStart = performance.now(); } else { T = total; draw(); return finish(); }
    }
  } else {
    T = clip + (performance.now() - vStart) / 1000;
    if (T >= total) { T = total; draw(); return finish(); }
  }
  draw();
  requestAnimationFrame(loop);
}
function finish() { playing = false; setIcon(); stopBgm(); stopVoice(); onEnded?.(); }
let onEnded = null;

$('#playBtn').onclick = () => playing ? pause() : play();
$('#scrub').oninput = e => seek(e.target.value / 1000 * totalDuration(S));
document.addEventListener('keydown', e => {
  if (e.target.closest('input,textarea,select')) return;
  if (e.code === 'Space') { e.preventDefault(); playing ? pause() : play(); }
  if (e.code === 'ArrowLeft') seek(T - 1); if (e.code === 'ArrowRight') seek(T + 1);
});

// ---------------- loading video ----------------
async function loadVideo(file) {
  if (!file || !file.type.startsWith('video')) return toast('Choose a video file', true);
  pause();
  if (vid.src) URL.revokeObjectURL(vid.src);
  vid.src = URL.createObjectURL(file);
  await new Promise((res, rej) => { vid.onloadedmetadata = res; vid.onerror = () => rej(new Error('This browser cannot play that video. Try an MP4 (H.264).')); });
  S.vid = vid; S.file = file; S.lite = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900; S.vw = vid.videoWidth; S.vh = vid.videoHeight; S.dur = vid.duration;
  S.trimIn = 0; S.trimOut = r2(vid.duration);
  $('#trimIn').value = 0; $('#trimOut').value = S.trimOut;
  $('#drop').classList.add('hide');
  T = 0; await seekVideo(0); onTrim();
  toast(`Loaded ${file.name} · ${S.vw}x${S.vh} · ${fmt(S.dur)}`);
  try {
    S.audioBuf = await AI.decodeAudio(file);
    S.voiceGain = AI.loudnessGain(S.audioBuf, S.trimIn, S.trimOut);
    if (voiceNode) voiceNode.gain.value = S.voiceGain;
    buildWave(); requestDraw();
  } catch (e) { console.warn(e); toast('Could not read the audio track; transcription will not work for this file.', true); }
}
$('#videoIn').onchange = e => loadVideo(e.target.files[0]);
const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
document.addEventListener('drop', e => {
  const files = [...(e.dataTransfer?.files || [])];
  if (!$('#auto').hidden) return autoFiles(files);
  const v = files.find(f => f.type.startsWith('video')); if (v) loadVideo(v);
  const imgs = files.filter(f => f.type.startsWith('image')); if (imgs.length) addImages(imgs);
  const a = files.find(f => f.type.startsWith('audio')); if (a) loadBgm(a);
});

function buildWave() {
  if (!S.audioBuf || clipDuration(S) <= 0) { S.wave = null; return; }
  const n = 600, hop = clipDuration(S) / n;
  S.wave = AI.envelope(S.audioBuf, S.trimIn, S.trimOut, Math.max(hop, 0.005));
}

function onTrim() {
  S.trimIn = Math.max(0, Math.min(+$('#trimIn').value || 0, S.dur));
  S.trimOut = Math.max(S.trimIn + .5, Math.min(+$('#trimOut').value || S.dur, S.dur));
  $('#tDur').textContent = fmt(totalDuration(S));
  if (S.audioBuf) { S.voiceGain = AI.loudnessGain(S.audioBuf, S.trimIn, S.trimOut); if (voiceNode) voiceNode.gain.value = S.voiceGain; }
  buildWave(); seek(Math.min(T, totalDuration(S)));
}
$('#trimIn').onchange = onTrim; $('#trimOut').onchange = onTrim;
$('#setIn').onclick = () => { const abs = S.trimIn + Math.min(T, clipDuration(S)); $('#trimIn').value = r2(abs); T = 0; onTrim(); };
$('#setOut').onclick = () => { $('#trimOut').value = r2(S.trimIn + Math.min(T, clipDuration(S))); onTrim(); };

['T', 'B', 'L', 'R'].forEach(k => $('#crop' + k).oninput = e => { S.crop[k.toLowerCase()] = +e.target.value; requestDraw(); });
function detectBars() {
  const w = 160, h = Math.round(160 * S.vh / S.vw), c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(vid, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, lum = (x, y) => { const i = (y * w + x) * 4; return (d[i] + d[i + 1] + d[i + 2]) / 3; };
  const rowDark = y => { let s = 0; for (let x = 0; x < w; x++) s += lum(x, y); return s / w < 18; };
  const colDark = x => { let s = 0; for (let y = 0; y < h; y++) s += lum(x, y); return s / h < 18; };
  let t = 0; while (t < h / 2 && rowDark(t)) t++; let b = 0; while (b < h / 2 && rowDark(h - 1 - b)) b++;
  let l = 0; while (l < w / 2 && colDark(l)) l++; let r = 0; while (r < w / 2 && colDark(w - 1 - r)) r++;
  return { t: Math.round(t / h * 100), b: Math.round(b / h * 100), l: Math.round(l / w * 100), r: Math.round(r / w * 100) };
}
function setCrop(c) {
  Object.assign(S.crop, c);
  for (const k of ['t', 'b', 'l', 'r']) $('#crop' + k.toUpperCase()).value = S.crop[k];
  clearCache(); requestDraw();
}
$('#autoCrop').onclick = () => {
  if (!S.vid) return toast('Load a video first', true);
  setCrop(detectBars());
  toast(`Crop set: top ${S.crop.t}%, bottom ${S.crop.b}%, left ${S.crop.l}%, right ${S.crop.r}%`);
};

// ---------------- images ----------------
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
    // fallback: decode through ImageBitmap and re-encode as PNG
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'), k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const png = await new Promise(r => c.toBlob(r, 'image/png'));
    URL.revokeObjectURL(url); url = URL.createObjectURL(png); img = new Image(); img.src = url; await img.decode();
  }
  return { id: 'i' + (++imgSeq), name, img, url, cut: hasAlpha(img) };
}
async function addImages(files) {
  for (const f of files) {
    try { S.images.push(await makeImage(f, f.name)); } catch { toast(`Could not open ${f.name}. Use a JPG, PNG or WebP photo (HEIC is not supported in browsers).`, true); }
  }
  if (!S.heroId && S.images.length) S.heroId = (S.images.find(i => i.cut) || S.images[0]).id;
  refreshImages();
}
$('#imgIn').onchange = e => { addImages([...e.target.files]); e.target.value = ''; };
function refreshImages() {
  $('#imgList').innerHTML = S.images.map((im, i) => `
    <div class="thumb" data-id="${im.id}"><img src="${im.url}" alt="">
      <b>${i}${im.id === S.heroId ? ' · hero' : ''}${im.cut ? ' · cut-out' : ''}</b><small>${esc(im.name)}</small>
      <div class="tools"><button data-a="l" title="Move left">‹</button><button data-a="h" title="Use as hero">★</button>
      <button data-a="r" title="Move right">›</button><button data-a="x" title="Remove">✕</button></div></div>`).join('');
  const opts = (sel, none) => `${none ? '<option value="">None</option>' : ''}` + S.images.map((im, i) => `<option value="${im.id}" ${im.id === sel ? 'selected' : ''}>${i}: ${esc(im.name)}</option>`).join('');
  $('#heroSel').innerHTML = opts(S.heroId, true);
  $('#endGuest').innerHTML = opts(S.endGuest, true);
  $('#endHost').innerHTML = opts(S.endHost, true);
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
  const phone = matchMedia('(pointer: coarse)').matches;
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.4.5/+esm');
    const remove = mod.removeBackground || mod.default;
    const src = await (await fetch(item.url)).blob();
    out = await remove(src, { proxyToWorker: false, model: phone ? 'small' : 'medium', progress: (k, cur, tot) => onMsg?.(`${k} ${tot ? Math.round(cur / tot * 100) + '%' : ''}`) });
  } catch (e) { firstErr = e; console.warn('imgly failed', e); }
  if (!out) {
    onMsg?.('Trying the light person cut-out…');
    try { out = await segmentPerson(item.img); }
    catch (e) { throw new Error(`cut-out failed (${(firstErr?.message || firstErr || '').toString().slice(0, 80)} / ${String(e.message || e).slice(0, 80)})`); }
  }
  const fresh = await makeImage(out, item.name.replace(/\.\w+$/, '') + '-cutout.png');
  fresh.cut = true;
  const i = S.images.indexOf(item); S.images.splice(i + 1, 0, fresh);
  return fresh;
}
$('#cutHero').onclick = e => busy(e.currentTarget, async () => {
  const item = S.images.find(i => i.id === S.heroId);
  if (!item) throw new Error('Pick a hero image first');
  $('#cutMsg').textContent = 'Loading the cut-out model (first time takes a while)…';
  const fresh = await cutOut(item, m => $('#cutMsg').textContent = m);
  S.heroId = fresh.id; clearCache('hero'); $('#cutMsg').textContent = 'Done. Cut-out added and set as hero.'; refreshImages();
});

// ---------------- BGM ----------------
async function loadBgm(f) {
  try {
    const buf = await AI.decodeAudio(f);
    S.bgm = { buffer: buf, name: f.name, norm: AI.loudnessGain(buf, 0, Math.min(buf.duration, 60)) };
    $('#bgmName').textContent = f.name + ' · ' + fmt(buf.duration);
  } catch { toast('Could not read that audio file', true); }
}
$('#bgmIn').onchange = e => loadBgm(e.target.files[0]);
$('#bgmLvl').oninput = e => { S.bgmLvl = +e.target.value; $('#bgmLvlOut').textContent = (S.bgmLvl > 0 ? '+' : '') + S.bgmLvl + ' dB'; };

// ---------------- style + text fields ----------------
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

function renderFraming() {
  const sets = S.style === 'dual'
    ? [['frameWide', 'Guest, wide (top panel)'], ['frameTight', 'Guest, tight (tall panel)'], ['frameHost', 'Host (bottom panel)']]
    : [['frame', 'Speaker']];
  $('#framing').innerHTML = sets.map(([k, label]) => `
    <div class="fr" data-k="${k}"><h3>${label}</h3><div class="grid4">
      <label>Left ↔ right<input type="range" data-p="fx" min="0" max="1" step="0.01" value="${S[k].fx}"></label>
      <label>Up ↕ down<input type="range" data-p="fy" min="0" max="1" step="0.01" value="${S[k].fy}"></label>
      <label>Zoom<input type="range" data-p="z" min="1" max="2.5" step="0.01" value="${S[k].z}"></label></div></div>`).join('');
}
$('#framing').addEventListener('input', e => {
  const k = e.target.closest('.fr')?.dataset.k, p = e.target.dataset.p; if (!k || !p) return;
  S[k][p] = +e.target.value;
  if (S.style === 'dual') { // show the layout that uses this framing
    const want = k === 'frameTight' ? 'single' : 'dual';
    const seg = S.segments.find(s => s.layout === want);
    if (seg && !(T >= seg.start && T < seg.end) && !playing) { T = seg.start + .01; seekVideo(T); }
  }
  requestDraw();
});

// ---------------- generic row editors ----------------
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
    if (f.type === 'img') return `<select data-k="${f.k}" aria-label="image">${f.none ? '<option value="">None</option>' : ''}${imgOpts(v)}</select>`;
  }).join('')}<button class="x" aria-label="Delete">✕</button></div>`).join('') || '<p class="hint">Nothing yet.</p>';
}
function renderLists() { Object.keys(EDITORS).forEach(renderRows); renderSubs(); drawTimeline(); }
for (const [name, E] of Object.entries(EDITORS)) {
  const el = $(E.el);
  el.addEventListener('input', e => {
    const row = e.target.closest('.rowItem'); if (!row) return;
    const it = S[name][+row.dataset.i], k = e.target.dataset.k;
    const f = E.fields.find(x => x.k === k);
    it[k] = f.type === 'num' ? +e.target.value : (e.target.value || (f.type === 'img' ? null : ''));
    requestDraw();
  });
  el.addEventListener('click', e => {
    const row = e.target.closest('.rowItem'); if (!row) return;
    const i = +row.dataset.i;
    if (e.target.closest('.x')) { S[name].splice(i, 1); renderRows(name); requestDraw(); return; }
    const it = S[name][i]; const at = it.start ?? it.at;
    if (at != null && e.target.tagName !== 'INPUT' && e.target.tagName !== 'SELECT') seek(at + .02);
  });
  el.addEventListener('focusin', e => { const row = e.target.closest('.rowItem'); if (!row) return; const it = S[name][+row.dataset.i]; const at = it?.start ?? it?.at; if (at != null && !playing) seek(at + .02); });
}
$$('[data-add]').forEach(b => b.onclick = () => {
  const n = b.dataset.add; if (!S.vid && n !== 'cards') return toast('Load a video first', true);
  S[n].push(EDITORS[n].make()); S[n].sort((a, b) => (a.start ?? a.at ?? 0) - (b.start ?? b.at ?? 0)); renderRows(n); requestDraw();
});
$('#addCard').onclick = () => { S.cards.push(EDITORS.cards.make()); renderRows('cards'); };

// ---------------- subtitles editor ----------------
const subText = s => s.words.map(w => w.kw ? `*${w.t}*` : w.t).join(' ');
function renderSubs() {
  $('#subList').innerHTML = S.subs.map((s, i) => `<div class="rowItem wide" data-i="${i}">
    <input type="number" step="0.05" data-k="start" value="${r2(s.start)}" aria-label="start">
    <input type="number" step="0.05" data-k="end" value="${r2(s.end)}" aria-label="end">
    <input type="text" data-k="text" value="${esc(subText(s))}" aria-label="text">
    <button class="x" aria-label="Delete">✕</button></div>`).join('') || '<p class="hint">Transcribe, or add chunks by hand at the playhead.</p>';
}
function setSubText(s, text) {
  const toks = parseMarks(text); const d = (s.end - s.start) / Math.max(1, toks.length);
  s.words = toks.map((w, i) => ({ t: w.t, kw: w.kw, s: s.start + i * d, e: s.start + (i + 1) * d }));
}
$('#subList').addEventListener('input', e => {
  const row = e.target.closest('.rowItem'); if (!row) return;
  const s = S.subs[+row.dataset.i], k = e.target.dataset.k;
  if (k === 'text') setSubText(s, e.target.value);
  else { s[k] = +e.target.value; setSubText(s, subText(s)); }
  requestDraw();
});
$('#subList').addEventListener('click', e => {
  const row = e.target.closest('.rowItem'); if (!row) return;
  const i = +row.dataset.i;
  if (e.target.closest('.x')) { S.subs.splice(i, 1); renderSubs(); requestDraw(); return; }
});
$('#subList').addEventListener('focusin', e => { const row = e.target.closest('.rowItem'); if (row && !playing) seek(S.subs[+row.dataset.i].start + .02); });
$('#addSub').onclick = () => {
  if (!S.vid) return toast('Load a video first', true);
  const s = { start: r2(T), end: r2(Math.min(T + 1, clipDuration(S))), words: [] }; setSubText(s, 'new words');
  S.subs.push(s); S.subs.sort((a, b) => a.start - b.start); renderSubs(); requestDraw();
};
$('#rechunk').onclick = () => {
  if (!S.words.length) return toast('Transcribe first', true);
  S.subs = AI.chunkSubs(S.words); renderSubs(); requestDraw(); toast(`${S.subs.length} chunks`);
};
let lastActive = -1;
function markActiveSub() {
  const i = S.subs.findIndex(s => T >= s.start && T < s.end);
  if (i === lastActive) return; lastActive = i;
  $$('#subList .rowItem.active').forEach(r => r.classList.remove('active'));
  const row = $(`#subList .rowItem[data-i="${i}"]`); if (row) row.classList.add('active');
}

// ---------------- transcription ----------------
function names() { return [S.guestName, S.hostName].filter(Boolean); }
async function runTranscribe(onP) {
  if (!S.audioBuf) throw new Error('Load a video with an audio track first');
  const prompt = [S.caption, ...names()].filter(Boolean).join(' · ');
  const res = await AI.transcribe(S.audioBuf, S.trimIn, S.trimOut, { language: $('#lang').value, prompt, onProgress: (p, t) => onP?.(p * .7, t) });
  let words = res.words;
  if (words.length) {
    onP?.(.8, 'Fixing names and script…');
    words = await AI.cleanWords(words, { caption: S.caption, script: $('#script').value, names: names() });
  }
  S.words = words; S.subs = AI.chunkSubs(words); S.lowConf = res.lowConf || [];
  renderSubs(); requestDraw();
  return res;
}
$('#transcribe').onclick = e => busy(e.currentTarget, async () => {
  S.caption = $('#caption').value;
  await runTranscribe((p, t) => prog('#trProg', p, t));
  prog('#trProg', 1, `${S.words.length} words · ${S.subs.length} subtitle chunks`);
  setTimeout(() => prog('#trProg', null), 4000);
});

// ---------------- planning ----------------
function applyPlan(p) {
  for (const k of ['cards', 'zooms', 'cutaways', 'segments', 'thirds']) if (p[k]) S[k] = p[k];
  if (p.headline && S.style !== 'dual') { S.headline = p.headline; $('#headline').value = p.headline; }
  if (p.topic) { S.topic = p.topic; $('#topic').value = p.topic; }
  if (p.guestName && !S.guestName) { S.guestName = p.guestName; $('#guestName').value = p.guestName; }
  if (p.hostName && !S.hostName) { S.hostName = p.hostName; $('#hostName').value = p.hostName; }
  if (!S.guestName) S.thirds = S.thirds.filter(t => t.who !== 'guest');
  if (!S.hostName) S.thirds = S.thirds.filter(t => t.who !== 'host');
  renderLists(); requestDraw();
}
$('#aiPlan').onclick = e => busy(e.currentTarget, async () => {
  if (!S.vid) throw new Error('Load a video first');
  if (!S.words.length) toast('No transcript yet; planning from the caption only');
  S.caption = $('#caption').value;
  prog('#planProg', .3, 'AI is planning the edit…');
  const plan = await AI.aiPlan(S, AI.sentences(S.words));
  applyPlan(plan); prog('#planProg', 1, 'Plan ready. Check it in the preview.');
  setTimeout(() => prog('#planProg', null), 3000);
});
$('#quickPlan').onclick = () => {
  if (!S.vid) return toast('Load a video first', true);
  const p = AI.quickPlan(S, AI.sentences(S.words));
  if (!S.headline && S.caption && S.style !== 'dual') p.headline = S.caption.toUpperCase().slice(0, 60);
  if (!S.topic && S.caption && S.style === 'dual') p.topic = S.caption.slice(0, 70);
  applyPlan(p); toast('Quick plan applied');
};

// ---------------- SEO ----------------
$('#seoBtn').onclick = e => busy(e.currentTarget, async () => {
  S.facts = $('#facts').value; S.caption = $('#caption').value;
  prog('#seoProg', .4, 'Writing…');
  await runSEO(); prog('#seoProg', null);
});
async function runSEO() { S.seo = await AI.writeSEO(S, S.words.map(w => w.t).join(' ')); renderSEO(); return S.seo; }
function seoHTML() {
  const j = S.seo || {}; const items = [['YouTube title', j.ytTitle], ['YouTube description', j.ytDescription], ['Instagram caption', j.igCaption], ['Reel thumbnail prompt', j.thumbPrompt, 'code']];
  return items.filter(x => x[1]).map(([h, v, cls], i) => `<div class="card"><div class="cardHead"><h3>${h}</h3>
    <button class="btn sm" data-copy="${i}">Copy</button></div><div class="seo ${cls || ''}">${esc(v)}</div></div>`).join('');
}
function renderSEO() { $('#seoOut').innerHTML = seoHTML(); }
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  const box = b.closest('.card').querySelector('.seo');
  try { await navigator.clipboard.writeText(box.textContent); toast('Copied'); } catch { toast('Copy blocked: select the text and copy it', true); }
});

// ---------------- timeline ----------------
const tl = $('#tl'), tctx = tl.getContext('2d');
function drawTimeline() {
  const dpr = window.devicePixelRatio || 1, w = tl.clientWidth, h = tl.clientHeight;
  if (!w) return;
  if (tl.width !== Math.round(w * dpr)) { tl.width = Math.round(w * dpr); tl.height = Math.round(h * dpr); }
  const c = tctx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const total = totalDuration(S) || 1, clip = clipDuration(S), L = 54, X = t => L + (w - L - 8) * t / total;
  c.font = '600 10px Poppins, sans-serif'; c.textBaseline = 'middle';
  const tracks = S.style === 'dual' ? ['Audio', 'Subs', 'Layout', 'Names'] : S.style === 'black' ? ['Audio', 'Subs', 'Zoom', 'Cutaway', 'Names'] : ['Audio', 'Subs', 'Zoom', 'Cutaway'];
  const th = (h - 10) / tracks.length;
  tracks.forEach((name, i) => {
    const y = 5 + i * th;
    c.fillStyle = 'rgba(255,255,255,0.035)'; c.fillRect(L, y + 2, w - L - 8, th - 4);
    c.fillStyle = '#8f8996'; c.fillText(name, 8, y + th / 2);
    const block = (a, b, col, label) => {
      const x0 = X(a), x1 = Math.max(X(b), x0 + 2);
      c.fillStyle = col; c.beginPath(); c.roundRect(x0, y + 4, x1 - x0, th - 8, 4); c.fill();
      if (label && x1 - x0 > 26) { c.fillStyle = '#fff'; c.save(); c.beginPath(); c.rect(x0, y, x1 - x0 - 3, th); c.clip(); c.fillText(label, x0 + 4, y + th / 2); c.restore(); }
    };
    if (name === 'Audio' && S.wave) {
      const n = S.wave.length, mx = Math.max(...S.wave, .001);
      c.fillStyle = 'rgba(255,70,85,0.75)';
      for (let k = 0; k < n; k++) { const x = X(k / n * clip), a = S.wave[k] / mx * (th - 8) / 2; c.fillRect(x, y + th / 2 - a, Math.max(1, (w - L) / n - .3), a * 2 || 1); }
    }
    if (name === 'Subs') S.subs.forEach(s => block(s.start, s.end, 'rgba(255,228,0,0.55)', s.words.map(w => w.t).join(' ')));
    if (name === 'Zoom') S.zooms.forEach(z => block(z.start, z.end, 'rgba(120,160,255,0.6)', Math.round((z.scale - 1) * 100) + '%'));
    if (name === 'Cutaway') S.cutaways.forEach(k => block(k.start, k.end, 'rgba(70,210,140,0.6)', S.images.findIndex(i => i.id === k.img) + ''));
    if (name === 'Layout') S.segments.forEach(s => block(s.start, s.end, s.layout === 'dual' ? (s.bottom === 'cutaway' ? 'rgba(70,210,140,0.6)' : 'rgba(120,160,255,0.6)') : 'rgba(227,18,42,0.7)', s.layout + (s.bottom === 'cutaway' && s.layout === 'dual' ? ' + img' : '')));
    if (name === 'Names') S.thirds.forEach(t => block(t.at, t.at + 3, 'rgba(211,0,70,0.7)', t.who));
  });
  if (total > clip && S.style === 'black') { c.fillStyle = 'rgba(214,170,70,0.18)'; c.fillRect(X(clip), 2, X(total) - X(clip), h - 4); c.fillStyle = '#d6aa46'; c.fillText('End card', X(clip) + 4, 10); }
  const px = X(T); c.fillStyle = '#ff3348'; c.fillRect(px - 1, 0, 2, h);
  c.beginPath(); c.moveTo(px - 6, 0); c.lineTo(px + 6, 0); c.lineTo(px, 8); c.fill();
}
let tlDown = false;
const tlSeek = e => { const r = tl.getBoundingClientRect(), L = 54; const p = (e.clientX - r.left - L) / (r.width - L - 8); seek(Math.max(0, Math.min(1, p)) * totalDuration(S)); };
tl.addEventListener('pointerdown', e => { tlDown = true; tl.setPointerCapture(e.pointerId); tlSeek(e); });
tl.addEventListener('pointermove', e => { if (tlDown) tlSeek(e); });
tl.addEventListener('pointerup', () => tlDown = false);
new ResizeObserver(() => drawTimeline()).observe(tl);

// ---------------- export ----------------
const MIMES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.4d0028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4',
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
const supported = MIMES.filter(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
$('#format').innerHTML = supported.length ? supported.map(m => `<option value="${m}">${m.startsWith('video/mp4') ? (m.includes('avc1') ? 'MP4 · H.264 (Instagram/YouTube ready)' : 'MP4 · browser default codec') : 'WebM · ' + (m.split('codecs=')[1] || 'default')}</option>`).join('') : '<option>Not supported in this browser</option>';

async function runRender(onP) {
  if (!S.vid) throw new Error('Load a video first');
  if (!supported.length) throw new Error('This browser cannot record video. Use Chrome or Edge on a computer.');
  ensureAudio(); if (ac.state === 'suspended') await ac.resume();
  pause(); exporting = true; $('#result').innerHTML = '';
  const mime = $('#format').value, total = totalDuration(S);
  const stream = cv.captureStream(30);
  recDest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: +$('#quality').value * 1e6, audioBitsPerSecond: 192000 });
  const chunks = []; rec.ondataavailable = ev => ev.data.size && chunks.push(ev.data);
  T = 0; await seekVideo(0);
  if (vid.readyState < 2) await new Promise(res => { const ok = () => { vid.removeEventListener('loadeddata', ok); res(); }; vid.addEventListener('loadeddata', ok); vid.load(); setTimeout(ok, 4000); });
  draw();
  const t0 = performance.now();
  const tick = setInterval(() => { const p = T / total, el = (performance.now() - t0) / 1000; onP?.(p, `Rendering ${Math.round(p * 100)}% · ${Math.max(0, Math.round(el / Math.max(p, .01) - el))}s left`); }, 250);
  const stopped = new Promise(res => rec.onstop = res);
  let watchdog;
  const finished = new Promise((res, rej) => {
    onEnded = res; rec.start(250); play.allow = true;
    play().then(ok => { if (ok === false) rej(new Error('The phone blocked video playback. Tap Render video again.')); });
    // stop if the video does not move for 8 seconds
    let lastT = -1, still = 0;
    watchdog = setInterval(() => {
      if (T > lastT + 0.01) { lastT = T; still = 0; return; }
      if (++still >= 8) rej(new Error('The video is not playing in this browser, so nothing can be recorded. Try Chrome on a computer, or a shorter / MP4 (H.264) clip.'));
    }, 1000);
  });
  try { await finished; }
  catch (err) {
    clearInterval(watchdog); clearInterval(tick); onEnded = null; play.allow = false;
    pause(); try { rec.stop(); } catch {} exporting = false;
    stream.getVideoTracks().forEach(t => t.stop());
    throw err;
  }
  clearInterval(watchdog); onEnded = null; play.allow = false;
  await new Promise(r => setTimeout(r, 300)); rec.stop(); await stopped;
  clearInterval(tick); exporting = false;
  stream.getVideoTracks().forEach(t => t.stop());
  const blob = new Blob(chunks, { type: mime.split(';')[0] });
  const url = URL.createObjectURL(blob), ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  const base = (S.headline || S.topic || 'fforfilms-short').replace(/\*/g, '').replace(/\//g, ' ').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_').slice(0, 50) || 'fforfilms_short';
  const html = `<video src="${url}" controls playsinline></video>
    <div class="row"><a class="btn hot" href="${url}" download="${base}.${ext}">Download ${ext.toUpperCase()} · ${(blob.size / 1048576).toFixed(1)} MB</a></div>`;
  $('#result').innerHTML = html;
  if (ext === 'webm' || !mime.includes('avc1')) toast('This browser could not record H.264. Use desktop Chrome or Edge for Instagram-ready MP4.');
  return { url, ext, html, h264: mime.includes('avc1') };
}
$('#render').onclick = e => busy(e.currentTarget, async () => {
  try { await runRender((p, t) => prog('#rdProg', p, t)); prog('#rdProg', 1, 'Done'); }
  catch (err) { prog('#rdProg', 0, 'Stopped: ' + (err.message || err)); throw err; }
});

// ---------------- project save / load ----------------
const SAVE_KEYS = ['style', 'trimIn', 'trimOut', 'crop', 'bgmLvl', 'words', 'subs', 'caption', 'headline', 'topic', 'guestName', 'guestRole', 'hostName', 'hostRole',
  'credit', 'wm', 'dualSubs', 'cta', 'endDur', 'cards', 'zooms', 'cutaways', 'segments', 'thirds', 'frame', 'frameWide', 'frameTight', 'frameHost', 'facts', 'seo'];
$('#saveProj').onclick = () => {
  const data = Object.fromEntries(SAVE_KEYS.map(k => [k, S[k]]));
  const nameOf = id => S.images.find(i => i.id === id)?.name || null;
  data.imageNames = S.images.map(i => i.name);
  data.cutaways = S.cutaways.map(c => ({ ...c, img: nameOf(c.img) }));
  data.segments = S.segments.map(s => ({ ...s, img: nameOf(s.img) }));
  data.hero = nameOf(S.heroId); data.endGuestName = nameOf(S.endGuest); data.endHostName = nameOf(S.endHost);
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = 'fforfilms-project.json'; a.click();
};
$('#loadProj').onchange = async e => {
  try {
    const data = JSON.parse(await e.target.files[0].text());
    const idOf = n => S.images.find(i => i.name === n)?.id || null;
    for (const k of SAVE_KEYS) if (k in data) S[k] = data[k];
    S.cutaways = (data.cutaways || []).map(c => ({ ...c, img: idOf(c.img) })).filter(c => c.img);
    S.segments = (data.segments || []).map(s => ({ ...s, img: idOf(s.img) }));
    S.heroId = idOf(data.hero) || S.heroId; S.endGuest = idOf(data.endGuestName); S.endHost = idOf(data.endHostName);
    syncInputs(); setStyle(S.style); refreshImages(); renderSEO();
    if (S.vid) { $('#trimIn').value = S.trimIn; $('#trimOut').value = S.trimOut; onTrim(); }
    toast('Project loaded. Add the video and images again if they are missing.');
  } catch (err) { toast('Could not read that project file', true); }
  e.target.value = '';
};
function syncInputs() {
  for (const [id, k] of Object.entries(textFields)) $('#' + id).value = S[k] || '';
  $('#wmCorner').value = S.wm; $('#dualSubs').value = S.dualSubs ? '1' : '0'; $('#endDur').value = S.endDur; $('#bgmLvl').value = S.bgmLvl;
  for (const k of ['t', 'b', 'l', 'r']) $('#crop' + k.toUpperCase()).value = S.crop[k];
}

// ---------------- tabs, settings, status ----------------
$('#tabs').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#tabs button').forEach(x => x.classList.toggle('on', x === b));
  $$('.panel').forEach(p => p.classList.toggle('on', p.dataset.panel === b.dataset.tab));
};
Object.assign(AI.cfg, store.get('cfg', {}));
async function checkStatus() {
  const h = await AI.health(); aiOK = !!(h.ok && h.hasKey);
  for (const st of [$('#status'), $('#status2')]) {
    st.classList.toggle('ok', aiOK); st.classList.toggle('off', !aiOK);
    st.querySelector('span').textContent = aiOK ? (h.direct ? 'AI ready (browser key)' : 'AI ready') : h.ok ? 'AI off: set GROQ_API_KEY' : 'AI off: add your Groq key';
  }
  if (!aiOK && !h.ok && !AI.cfg.key && !checkStatus.asked) { checkStatus.asked = true; setTimeout(() => toast('Paste your Groq key in the box at the top to turn on AI.'), 1200); }
  return aiOK;
}
$('#openSettings').onclick = () => {
  $('#cfgBase').value = AI.cfg.base; $('#cfgKey').value = AI.cfg.key; $('#cfgChat').value = AI.cfg.chatModel; $('#cfgStt').value = AI.cfg.sttModel;
  $('#settings').hidden = false;
};
$('#closeSettings').onclick = () => $('#settings').hidden = true;
$('#setForm').onsubmit = e => {
  e.preventDefault();
  Object.assign(AI.cfg, { base: $('#cfgBase').value.trim(), key: $('#cfgKey').value.trim(), chatModel: $('#cfgChat').value.trim() || 'llama-3.3-70b-versatile', sttModel: $('#cfgStt').value.trim() || 'whisper-large-v3' });
  store.set('cfg', AI.cfg); $('#settings').hidden = true; checkStatus(); keyUI(); toast('Settings saved');
};

// 3D phone parallax
const pw = $('#phoneWrap'), phone = $('#phone');
pw.addEventListener('pointermove', e => {
  const r = pw.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
  phone.style.setProperty('--ry', (x * 22).toFixed(1) + 'deg'); phone.style.setProperty('--rx', (-y * 14).toFixed(1) + 'deg');
});
pw.addEventListener('pointerleave', () => { phone.style.removeProperty('--ry'); phone.style.removeProperty('--rx'); });

// ---------------- boot ----------------
(async () => {
  await Promise.all(['700 66px Poppins', '800 92px Poppins', '600 50px Poppins', '400 22px Poppins', '400 84px Anton', '900 120px Cinzel'].map(f => document.fonts.load(f).catch(() => {})));
  clearCache(); setStyle(S.style); syncInputs(); refreshImages(); draw(); checkStatus();
  showAuto(true);
})();

// =====================================================================
// AUTOPILOT: video + photos in -> ask style -> whole edit done automatically
// =====================================================================
let aiOK = false;
const A = { video: null, images: [], bgm: null };
const actx = $('#aCv').getContext('2d');
function showAuto(on) {
  $('#auto').hidden = !on; document.body.classList.toggle('autoOn', on);
  if (on) mirror();
}
function screen(n) { $$('#auto .scr').forEach(x => x.classList.toggle('on', x.dataset.s === n)); $('#auto').scrollTop = 0; }
function mirror() {
  if ($('#auto').hidden) return;
  if ($('#auto .scr.on')?.dataset.s === 'run') actx.drawImage(cv, 0, 0, 360, 640);
  requestAnimationFrame(mirror);
}
function autoFiles(files) {
  const v = files.find(f => f.type.startsWith('video')); if (v) { A.video = v; }
  A.images.push(...files.filter(f => f.type.startsWith('image')));
  const a = files.find(f => f.type.startsWith('audio')); if (a) A.bgm = a;
  autoRefresh();
}
function autoRefresh() {
  $('#aVidName').textContent = A.video ? A.video.name : 'Required';
  $('#upVid').classList.toggle('has', !!A.video);
  $('#aImgName').textContent = A.images.length ? `${A.images.length} image${A.images.length > 1 ? 's' : ''}` : 'Optional · cutaway order';
  $('#upImg').classList.toggle('has', A.images.length > 0);
  $('#aBgmName').textContent = A.bgm ? A.bgm.name : 'Optional';
  $('#upBgm').classList.toggle('has', !!A.bgm);
  $('#aNext').disabled = !A.video;
  for (const f of A.images) if (!f._url) f._url = URL.createObjectURL(f);
  $('#aThumbs').innerHTML = A.images.map((f, i) => `<figure><img src="${f._url}" alt=""><figcaption>${i + 1}</figcaption><button data-i="${i}" aria-label="Remove">✕</button></figure>`).join('');
}
$('#aVid').onchange = e => { if (e.target.files[0]) A.video = e.target.files[0]; autoRefresh(); e.target.value = ''; };
$('#aImg').onchange = e => { A.images.push(...e.target.files); autoRefresh(); e.target.value = ''; };
$('#aBgm').onchange = e => { if (e.target.files[0]) A.bgm = e.target.files[0]; autoRefresh(); e.target.value = ''; };
$('#aThumbs').onclick = e => { const b = e.target.closest('button'); if (b) { A.images.splice(+b.dataset.i, 1); autoRefresh(); } };
$('#aNext').onclick = () => screen('style');
$('#aBack').onclick = () => screen('upload');
$('#toEditor').onclick = () => showAuto(false);
$('#aSettings').onclick = () => $('#openSettings').click();
$('#openAuto').onclick = () => { pause(); showAuto(true); screen(A.video ? 'upload' : 'upload'); };
$('#aTweak').onclick = () => { showAuto(false); $('[data-tab=edit]').click(); };
$('#aNew').onclick = () => { A.video = null; A.images = []; A.bgm = null; autoRefresh(); screen('upload'); };
$('#aStyles').onclick = e => {
  const b = e.target.closest('.sty'); if (!b) return;
  ensureAudio(); runAuto(b.dataset.style);
};

const STEPS = [
  ['load', 'Reading the video and photos'],
  ['frame', 'Cleaning the frame'],
  ['faces', 'Tracking faces and camera cuts'],
  ['words', 'Transcribing and fixing names'],
  ['trim', 'Trimming leftover words'],
  ['plan', 'Headline, zooms, cutaways and cuts'],
  ['cut', 'Cutting out photos'],
  ['render', 'Rendering 1080x1920'],
  ['seo', 'Title, description and captions'],
];
function step(id, state, detail = '') {
  const li = $(`#aSteps li[data-id="${id}"]`); if (!li) return;
  li.className = state; li.querySelector('small').textContent = detail;
}
const aprog = (p, t) => { $('#aProg i').style.width = Math.round((p || 0) * 100) + '%'; $('#aProg span').textContent = t || ''; };
const STYLE_NAME = { red: 'Red Style', black: 'Black Style', dual: 'Dual Palette' };

function resetProject() {
  pause();
  Object.assign(S, { words: [], subs: [], cards: [], zooms: [], cutaways: [], segments: [], thirds: [], images: [], heroId: null, endGuest: null, endHost: null,
    bgm: null, track: null, headline: '', topic: '', seo: null, lowConf: [], crop: { t: 0, b: 0, l: 0, r: 0 } });
  S.caption = $('#aCaption').value.trim(); S.guestName = $('#aGuest').value.trim(); S.hostName = $('#aHost').value.trim();
  S.credit = $('#aCredit').value.trim(); S.facts = $('#aFacts').value.trim();
  S.guestRole = S.guestRole || ''; S.hostRole = S.hostRole || 'Host'; S.endDur = 4.5;
  $('#lang').value = $('#aLang').value; $('#caption').value = S.caption;
  clearCache(); syncInputs(); renderSEO();
}

async function runAuto(style) {
  screen('run');
  $('#runTitle').textContent = `Editing in ${STYLE_NAME[style]}…`;
  $('#aSteps').innerHTML = STEPS.map(([id, label], i) => `<li data-id="${id}"><i></i><span>${label}</span><small></small></li>`).join('');
  const notes = [];
  const note = (t, warn) => notes.push({ t, warn });
  await checkStatus();
  resetProject(); setStyle(style);
  try {
    // 1. load
    step('load', 'run'); aprog(0, 'Loading…');
    await loadVideo(A.video);
    if (!S.vid) throw new Error('The video could not be opened');
    await addImages(A.images);
    if (A.bgm) await loadBgm(A.bgm);
    step('load', 'done', `${S.vw}x${S.vh} · ${fmt(S.dur)}`);

    // 2. frame: black bars at three points, keep the smallest crop per side
    step('frame', 'run');
    const found = [];
    for (const f of [.2, .5, .8]) { await seekVideo(S.dur * f); found.push(detectBars()); }
    const crop = { t: Math.min(...found.map(x => x.t)), b: Math.min(...found.map(x => x.b)), l: Math.min(...found.map(x => x.l)), r: Math.min(...found.map(x => x.r)) };
    setCrop(crop);
    step('frame', 'done', crop.t + crop.b + crop.l + crop.r ? 'Black bars removed' : 'No bars');

    // 3. faces + camera cuts
    step('faces', 'run');
    try {
      const tr = await analyse(A.video, 0, S.dur, { step: S.dur > 150 ? 0.5 : 0.25, onProgress: aprog });
      const total = tr.prim.length;
      if (tr.found < total * 0.15) { S.track = null; note('No clear face was found, so the framing stays centred. Adjust it in the editor if needed.', true); step('faces', 'done', 'No face found'); }
      else { S.track = tr; step('faces', 'done', `${tr.cuts.length} camera cut${tr.cuts.length === 1 ? '' : 's'}`); }
    } catch (e) { console.warn(e); S.track = null; step('faces', 'skip', 'Face model unavailable'); note('Face tracking could not run, so framing is centred. Reason: ' + String(e?.message || e).slice(0, 160), true); }

    // 4. words
    if (aiOK) {
      step('words', 'run');
      try {
        await runTranscribe(aprog);
        step('words', 'done', `${S.words.length} words`);
        for (const l of (S.lowConf || []).slice(0, 4)) note(`Unclear speech at ${fmt(l.s)}–${fmt(l.e)}. Check those subtitles.`, true);
      } catch (e) { step('words', 'fail', 'Failed'); note('Transcription failed: ' + e.message, true); }
    } else { step('words', 'skip', 'AI off'); note('AI is off (no GROQ_API_KEY), so there are no subtitles and the plan uses rules.', true); }

    // 5. trim leftover words at the start, dead air at the end
    step('trim', 'run');
    if (S.words.length) {
      const tr = AI.autoTrim(S.words, S.track?.cuts, S.trimIn, S.trimOut);
      const d = tr.start - S.trimIn;
      if (d > 0.01 || tr.end < S.trimOut - 0.05) {
        S.words = S.words.map(w => ({ ...w, s: w.s - d, e: w.e - d })).filter(w => w.s >= -0.05);
        $('#trimIn').value = r2(tr.start); $('#trimOut').value = r2(tr.end); onTrim();
        S.subs = AI.chunkSubs(S.words); renderSubs();
      }
      step('trim', 'done', tr.dropped ? `Cut “${tr.dropped}”` : 'Clean start');
      if (tr.dropped) note(`Cut the leftover words “${tr.dropped}” from the start.`);
    } else step('trim', 'skip', 'No transcript');

    // image roles (upload order; never identify people by face)
    const people = S.images.filter(i => !AI.isPosterName(i.name));
    const hero = people.find(i => i.cut) || people[0] || S.images[0];
    S.heroId = hero?.id || null;
    if (style === 'black') { S.endGuest = people[0]?.id || null; S.endHost = people[1]?.id || null; }
    refreshImages();

    // 6. plan
    step('plan', 'run'); aprog(.3, 'Planning…');
    let plan = null;
    if (aiOK) { try { plan = await AI.aiPlan(S, AI.sentences(S.words)); } catch (e) { note('AI planning failed, used the rule-based plan: ' + e.message, true); } }
    if (!plan) plan = AI.quickPlan(S, AI.sentences(S.words));
    if (style !== 'dual' && !plan.headline && !S.headline) plan.headline = (S.caption || (S.guestName ? S.guestName + "'S INTERVIEW" : '')).toUpperCase().slice(0, 60);
    if (style === 'dual' && !plan.topic && !S.topic) plan.topic = S.caption.slice(0, 70) || (S.guestName ? `${S.guestName} in conversation` : '');
    applyPlan(plan);
    if (style === 'red' && !S.cards.length) note('No info cards: add release date or cast facts in the caption or facts box to get them.');
    if (style === 'black' && !S.guestName && !people.length) { S.endDur = 0; $('#endDur').value = 0; onTrim(); }
    if ((style === 'black' || style === 'dual') && !S.guestName) note('No guest name given, so there is no name lower-third. Add the name in the editor and re-render.', true);
    step('plan', 'done', S.style === 'dual' ? `${S.segments.length} layout cuts` : `${S.zooms.length} zooms · ${S.cutaways.length} cutaways`);

    // 7. cut-outs
    step('cut', 'run');
    const toCut = style === 'red' ? [S.images.find(i => i.id === S.heroId)] : style === 'black' ? [S.endGuest, S.endHost].map(id => S.images.find(i => i.id === id)) : [];
    const need = toCut.filter(i => i && !i.cut);
    if (need.length) {
      try {
        for (const it of need) {
          const fresh = await cutOut(it, m => aprog(.5, 'Cut-out: ' + m));
          if (S.heroId === it.id) S.heroId = fresh.id;
          if (S.endGuest === it.id) S.endGuest = fresh.id;
          if (S.endHost === it.id) S.endHost = fresh.id;
        }
        clearCache('hero'); refreshImages(); step('cut', 'done', `${need.length} photo${need.length > 1 ? 's' : ''}`);
      } catch (e) { console.warn(e); step('cut', 'skip', 'Used photos as they are'); note('Background removal could not run, so photos are used as they are. Reason: ' + String(e?.message || e).slice(0, 200), true); }
    } else step('cut', 'skip', style === 'dual' ? 'Not needed' : toCut.some(Boolean) ? 'Already cut out' : 'No photos');
    if (style === 'red' && !S.heroId) note('No photo was given for the bottom hero area. Add one and re-render for the full Red Style look.', true);
    if (S.images.length) note(`Images were placed in upload order${style === 'black' && S.endGuest ? ' (first person photo = guest, second = host on the end card)' : ''}. Swap them in the editor if needed.`);
    if (!A.bgm && style !== 'dual') note('No background music was attached. Add it and re-render if you want BGM.');

    // 8. render
    step('render', 'run');
    let out;
    try { out = await runRender(aprog); }
    catch (e) {
      // a phone may still want a fresh tap: wait for one instead of failing
      console.warn(e); step('render', 'run', 'Tap the button');
      aprog(0, 'Tap “Start rendering” to continue');
      out = await new Promise((res, rej) => {
        const b = $('#aTapRender'); b.hidden = false;
        b.onclick = async () => { b.hidden = true; ensureAudio(); try { res(await runRender(aprog)); } catch (err) { rej(err); } };
      });
    }
    step('render', 'done', out.ext.toUpperCase());
    if (!out.h264) note('This browser saved the video without H.264. Use desktop Chrome or Edge for an Instagram-ready MP4.', true);

    // 9. SEO
    if (aiOK) {
      step('seo', 'run'); aprog(.5, 'Writing…');
      try { await runSEO(); step('seo', 'done'); } catch (e) { step('seo', 'fail', 'Failed'); note('SEO writing failed: ' + e.message, true); }
    } else step('seo', 'skip', 'AI off');

    aprog(1, 'Done');
    $('#aResult').innerHTML = out.html;
    $('#aNotes').innerHTML = notes.map(n => `<p class="${n.warn ? 'warn' : ''}">${esc(n.t)}</p>`).join('');
    $('#aSeo').innerHTML = seoHTML();
    screen('done');
  } catch (e) {
    console.error(e);
    const cur = $('#aSteps li.run'); if (cur) { cur.className = 'fail'; cur.querySelector('small').textContent = 'Failed'; }
    aprog(0, e.message || String(e));
    toast(e.message || String(e), true);
  }
}

// ---------- Groq key on the start page (saved on this device) ----------
function keyUI() {
  const k = AI.cfg.key;
  $('#keyEdit').hidden = !!k; $('#keySaved').hidden = !k;
  $('#keyBox').classList.toggle('ok', !!k);
  $('#aKeyMask').textContent = k ? k.slice(0, 4) + '••••' + k.slice(-4) : '';
}
function saveKey(k) {
  AI.cfg.key = k; store.set('cfg', AI.cfg); keyUI(); checkStatus();
}
$('#aKeySave').onclick = () => {
  const k = $('#aKey').value.trim();
  if (!k) return toast('Paste your Groq key first', true);
  if (!/^gsk_/.test(k)) toast('Groq keys usually start with gsk_. Saved anyway.', true); else toast('Key saved on this device');
  $('#aKey').value = ''; saveKey(k);
};
$('#aKey').addEventListener('keydown', e => { if (e.key === 'Enter') $('#aKeySave').click(); });
$('#aKeyShow').onclick = () => { const i = $('#aKey'); i.type = i.type === 'password' ? 'text' : 'password'; $('#aKeyShow').textContent = i.type === 'password' ? 'Show' : 'Hide'; };
$('#aKeyChange').onclick = () => { $('#keyEdit').hidden = false; $('#keySaved').hidden = true; $('#aKey').focus(); };
$('#aKeyRemove').onclick = () => { saveKey(''); toast('Key removed from this device'); };
keyUI();
