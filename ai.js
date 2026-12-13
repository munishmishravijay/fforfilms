// Groq client + audio + planning logic for Fforfilms Studio
export const cfg = { base: '', key: '', chatModel: 'llama-3.3-70b-versatile', sttModel: 'whisper-large-v3' };
const GROQ = 'https://api.groq.com/openai/v1';

function endpoint(kind) {
  if (cfg.key) return { url: GROQ + (kind === 'chat' ? '/chat/completions' : '/audio/transcriptions'), auth: { Authorization: 'Bearer ' + cfg.key } };
  return { url: (cfg.base || '').replace(/\/$/, '') + (kind === 'chat' ? '/api/chat' : '/api/transcribe'), auth: {} };
}

export async function health() {
  if (cfg.key) return { ok: true, hasKey: true, direct: true };
  try {
    const r = await fetch((cfg.base || '').replace(/\/$/, '') + '/api/health');
    if (!r.ok) return { ok: false };
    return await r.json();
  } catch { return { ok: false }; }
}

async function parseErr(r) {
  let t = await r.text();
  try { const j = JSON.parse(t); t = j.error?.message || j.error || t; } catch {}
  return new Error(`Groq ${r.status}: ${String(t).slice(0, 240)}`);
}

export async function chatJSON(system, user, { temperature = 0.4, max = 4096 } = {}) {
  const { url, auth } = endpoint('chat');
  const body = {
    model: cfg.chatModel, temperature, max_tokens: max,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify(body) });
    if (r.status === 429 && attempt < 2) { await new Promise(s => setTimeout(s, 2500 * (attempt + 1))); continue; }
    if (!r.ok) throw await parseErr(r);
    const j = await r.json();
    const txt = j.choices?.[0]?.message?.content || '{}';
    try { return JSON.parse(txt); } catch { const m = txt.match(/\{[\s\S]*\}/); if (m) return JSON.parse(m[0]); throw new Error('AI returned invalid JSON'); }
  }
}

// ---------- audio ----------
export async function decodeAudio(file) {
  const buf = await file.arrayBuffer();
  const ac = new OfflineAudioContext(1, 1, 44100);
  return await ac.decodeAudioData(buf);
}

async function resample(buffer, start, end, rate = 16000) {
  const len = Math.max(1, Math.ceil((end - start) * rate));
  const oc = new OfflineAudioContext(1, len, rate);
  const src = oc.createBufferSource(); src.buffer = buffer; src.connect(oc.destination);
  src.start(0, start, end - start);
  const out = await oc.startRendering();
  return out.getChannelData(0);
}

function wav(samples, rate) {
  const b = new ArrayBuffer(44 + samples.length * 2), v = new DataView(b);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Blob([b], { type: 'audio/wav' });
}

// RMS envelope (10 ms frames) for silence search, loudness and the waveform
export function envelope(buffer, start = 0, end = buffer.duration, hop = 0.01) {
  const d = buffer.getChannelData(0), sr = buffer.sampleRate, n = Math.floor((end - start) / hop), out = new Float32Array(n);
  const step = Math.floor(hop * sr);
  for (let i = 0; i < n; i++) {
    let s = 0; const o = Math.floor((start + i * hop) * sr);
    for (let j = 0; j < step; j += 4) { const x = d[o + j] || 0; s += x * x; }
    out[i] = Math.sqrt(s / (step / 4));
  }
  return out;
}

// gain (linear) that brings speech to about -14 LUFS (RMS of voiced frames as a stand-in)
export function loudnessGain(buffer, start, end) {
  const env = envelope(buffer, start, end, 0.05);
  const sorted = [...env].sort((a, b) => a - b), gate = sorted[Math.floor(sorted.length * 0.35)] || 0;
  let s = 0, n = 0; for (const x of env) if (x > gate && x > 0.003) { s += x * x; n++; }
  if (!n) return 1;
  const db = 20 * Math.log10(Math.sqrt(s / n));
  return Math.pow(10, Math.max(-12, Math.min(18, -16.5 - db)) / 20);
}

export async function transcribe(buffer, start, end, { language, prompt, onProgress } = {}) {
  // split into <=60 s pieces at the quietest point near each boundary
  const env = envelope(buffer, start, end, 0.01), cuts = [start];
  let pos = start;
  while (end - pos > 70) {
    const target = pos + 60, lo = Math.round((target - 4 - start) / .01), hi = Math.round((target + 4 - start) / .01);
    let best = lo; for (let i = lo; i < hi && i < env.length; i++) if (env[i] < env[best]) best = i;
    pos = start + best * .01; cuts.push(pos);
  }
  cuts.push(end);
  const words = [], segments = [], lowConf = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    onProgress?.(k / (cuts.length - 1), `Transcribing part ${k + 1} of ${cuts.length - 1}…`);
    const a = cuts[k], b = cuts[k + 1];
    const blob = wav(await resample(buffer, a, b), 16000);
    const fd = new FormData();
    fd.append('file', blob, 'audio.wav');
    fd.append('model', cfg.sttModel);
    fd.append('response_format', 'verbose_json');
    fd.append('timestamp_granularities[]', 'word');
    fd.append('timestamp_granularities[]', 'segment');
    fd.append('temperature', '0');
    if (language) fd.append('language', language);
    if (prompt) fd.append('prompt', prompt.slice(0, 600));
    const { url, auth } = endpoint('stt');
    const r = await fetch(url, { method: 'POST', headers: auth, body: fd });
    if (!r.ok) throw await parseErr(r);
    const j = await r.json();
    const off = a - start;
    for (const w of j.words || []) words.push({ t: String(w.word).trim(), s: w.start + off, e: w.end + off });
    for (const s of j.segments || []) {
      segments.push({ text: s.text.trim(), s: s.start + off, e: s.end + off });
      if ((s.avg_logprob ?? 0) < -0.9 && (s.no_speech_prob ?? 0) < 0.6) lowConf.push({ s: s.start + off, e: s.end + off, text: s.text.trim() });
    }
    if (!(j.words || []).length) for (const s of j.segments || []) {
      // fallback: spread segment words evenly
      const ws = s.text.trim().split(/\s+/), d = (s.end - s.start) / Math.max(1, ws.length);
      ws.forEach((t, i) => words.push({ t, s: s.start + off + i * d, e: s.start + off + (i + 1) * d }));
    }
  }
  onProgress?.(1, 'Done');
  return { words: words.filter(w => w.t), segments, lowConf };
}

// Fix names, transliterate to Roman Hinglish / translate, mark keywords. Keeps token count.
export async function cleanWords(words, { caption, script, names }) {
  if (!words.length) return words;
  const out = words.map(w => ({ ...w }));
  const BATCH = 140;
  for (let i = 0; i < words.length; i += BATCH) {
    const toks = words.slice(i, i + BATCH).map(w => w.t);
    const sys = `You clean interview subtitles for an Indian cinema Shorts channel. You get a JSON array of word tokens.
Return JSON {"tokens":[...],"keywords":[...]} where "tokens" has EXACTLY the same number of items, same order (one output item per input token).
Rules:
- Fix misheard names and film titles using the caption and names given (e.g. "prabas" -> "Prabhas").
- ${script === 'roman' ? 'Write every token in Roman script as spoken (Hinglish in Roman letters, normal sentence case, e.g. "agar", "mujhe"). Transliterate Devanagari/Telugu/Tamil script into Roman letters. Do not translate.' : script === 'english' ? 'Translate the meaning into natural English, distributing words so each output item roughly matches the timing of the input token; use "" for tokens that have no equivalent.' : 'Keep the original script and wording; only fix names and obvious spelling.'}
- Keep punctuation attached to tokens. Never merge or split tokens.
- "keywords": 0-based indexes (within this array) of names, film titles and strong emotional words (max 1 per 6 tokens).`;
    const user = JSON.stringify({ caption: caption || '', names: names || [], tokens: toks });
    try {
      const j = await chatJSON(sys, user, { temperature: 0.1 });
      if (Array.isArray(j.tokens) && j.tokens.length === toks.length) {
        j.tokens.forEach((t, k) => { out[i + k].t = String(t ?? '').trim(); });
      }
      for (const k of j.keywords || []) if (out[i + k]) out[i + k].kw = true;
    } catch (e) { console.warn('clean batch failed', e); }
  }
  return out.filter(w => w.t);
}

// 1-3 words per chunk, <=16 chars, no overlaps
export function chunkSubs(words, maxWords = 3, maxChars = 16) {
  const subs = []; let cur = [];
  const flush = () => { if (cur.length) subs.push({ start: cur[0].s, end: cur.at(-1).e, words: cur }); cur = []; };
  words.forEach((w, i) => {
    const prev = cur.at(-1);
    const len = cur.map(x => x.t).join(' ').length + (cur.length ? 1 : 0) + w.t.length;
    if (cur.length && (cur.length >= maxWords || len > maxChars || (prev && w.s - prev.e > 0.35))) flush();
    cur.push({ t: w.t, s: w.s, e: w.e, kw: !!w.kw });
    if (/[.?!,]$/.test(w.t)) flush();
  });
  flush();
  for (let i = 0; i < subs.length; i++) {
    const nx = subs[i + 1];
    subs[i].end = nx ? Math.min(nx.start, subs[i].end + 0.15) : subs[i].end + 0.3;
    if (nx && nx.start - subs[i].end < 0.3) subs[i].end = nx.start;
  }
  return subs;
}

export function sentences(words) {
  const out = []; let cur = [];
  words.forEach((w, i) => {
    cur.push(w);
    const nx = words[i + 1];
    if (/[.?!]$/.test(w.t) || !nx || nx.s - w.e > 0.6 || cur.length >= 14) {
      out.push({ s: cur[0].s, e: cur.at(-1).e, text: cur.map(x => x.t).join(' ') }); cur = [];
    }
  });
  return out;
}

const r2 = x => Math.round(x * 100) / 100;

// ---------- planning ----------
function imgList(images) { return images.map((im, i) => `${i}: ${im.name}`).join('\n') || '(none)'; }

export async function aiPlan(S, sents) {
  const dur = r2(S.trimOut - S.trimIn);
  const lines = sents.map(s => `[${r2(s.s)}-${r2(s.e)}] ${s.text}`).join('\n');
  const common = `Video length: ${dur}s. Times are seconds from the start of the edit.
Guest: ${S.guestName || 'unknown'}. Host: ${S.hostName || 'unknown'}.
User caption: ${S.caption || '(none)'}
Images the user uploaded (index: filename):
${imgList(S.images)}
Transcript:
${lines}`;
  let sys;
  if (S.style === 'red') sys = `You are the editor of Fforfilms, a Pan-India cinema Shorts channel. Plan a RED STYLE edit. Return JSON:
{"headline":"3 lines separated by ' / ', ALL CAPS, wrap 1-2 keywords in *stars*. Formula: [PERSON] ABOUT/ON/CONFIRMS [STAR/FILM] ... or a question hook. Max ~22 chars per line.",
"cards":[{"label":"RELEASE|CAST|BANNER|NEXT|DIRECTOR","text":"short"}] (2-3 cards, ONLY facts stated in the caption or transcript; [] if none),
"zooms":[{"start":s,"end":e,"scale":1.10-1.42,"fx":0.3-0.7}] (smooth punch-ins: 1.10-1.15 on questions, 1.25-1.42 on key lines; leave gaps between; cover about half the video),
"cutaways":[{"start":s,"end":e,"img":index}] (1.5-3s when a film/poster/person matching an image filename is mentioned; use each image at most twice; [] if no images)}`;
  else if (S.style === 'black') sys = `You are the editor of Fforfilms. Plan a BLACK STYLE podcast Short. Return JSON:
{"headline":"ONE line ALL CAPS, max 28 chars, wrap the person/film name + possessive in *stars* (e.g. *SOORAJ BARJATYA'S* BIGGEST LESSON)",
"zooms":[{"start":s,"end":e,"scale":1.15-1.35,"fx":0.35-0.65}] (hard-cut punch-ins: alternate wide and tight every sentence or two; tight on emotional lines),
"cutaways":[{"start":s,"end":e,"img":index}] (~3s when a film matching an image filename is named; [] if no images),
"thirds":[{"who":"guest|host","at":s}] (guest name the first time the guest speaks, ~0.5s after; host optional)}`;
  else sys = `You are the editor of Fforfilms. Plan a DUAL PALETTE ("Best Edit") interview Short. Return JSON:
{"topic":"one sentence, sentence case, max ~60 chars, e.g. '[Guest] on his admiration for [Name]'",
"segments":[{"start":s,"end":e,"layout":"dual|single","bottom":"host|cutaway","img":index_or_null}] covering 0 to the end with no gaps; switch every 2.5-6.5s; open on dual with the host asking; dual (bottom host) when host asks/reacts; dual with bottom cutaway when a film/person matching an image filename is named; single for the guest's main answer lines,
"thirds":[{"who":"host","at":1.2},{"who":"guest","at":time ~0.5s into an early single segment}]}`;
  const names = `\nAlso include "guestName" and "hostName": the speaker names ONLY if the user caption or the given names state them explicitly (people introduced in the transcript by name also count), otherwise "". Never guess from looks.`;
  const j = await chatJSON(sys + names + '\nOnly use image indexes that exist. Never invent facts.', common, { temperature: 0.35 });
  return sanitizePlan(S, j);
}

export function sanitizePlan(S, j) {
  const dur = S.trimOut - S.trimIn, n = S.images.length;
  const okImg = i => Number.isInteger(+i) && +i >= 0 && +i < n;
  const out = {};
  if (j.headline) out.headline = String(j.headline);
  if (j.topic) out.topic = String(j.topic);
  if (j.guestName) out.guestName = String(j.guestName).slice(0, 40);
  if (j.hostName) out.hostName = String(j.hostName).slice(0, 40);
  if (Array.isArray(j.cards)) out.cards = j.cards.slice(0, 3).map(c => ({ label: String(c.label || '').slice(0, 12), text: String(c.text || '').slice(0, 40) }));
  if (Array.isArray(j.zooms)) out.zooms = j.zooms.map(z => ({ start: r2(+z.start), end: r2(+z.end), scale: Math.max(1, Math.min(1.5, +z.scale || 1.2)), fx: Math.max(.2, Math.min(.8, +z.fx || .5)) }))
    .filter(z => z.end > z.start && z.start < dur).sort((a, b) => a.start - b.start);
  if (Array.isArray(j.cutaways)) out.cutaways = j.cutaways.filter(c => okImg(c.img)).map(c => ({ start: r2(+c.start), end: r2(Math.min(+c.end, dur)), img: S.images[+c.img].id }))
    .filter(c => c.end > c.start).sort((a, b) => a.start - b.start);
  if (Array.isArray(j.thirds)) out.thirds = j.thirds.map(t => ({ who: t.who === 'host' ? 'host' : 'guest', at: r2(Math.max(0, +t.at || 0)) }));
  if (Array.isArray(j.segments)) {
    const segs = j.segments.map(s => ({ start: r2(+s.start), end: r2(+s.end), layout: s.layout === 'dual' ? 'dual' : 'single',
      bottom: s.bottom === 'cutaway' && okImg(s.img) ? 'cutaway' : 'host', img: okImg(s.img) ? S.images[+s.img].id : null }))
      .filter(s => s.end > s.start).sort((a, b) => a.start - b.start);
    for (let i = 0; i < segs.length; i++) { if (i === 0) segs[i].start = 0; if (segs[i + 1]) segs[i].end = segs[i + 1].start; else segs[i].end = r2(dur); }
    out.segments = segs;
  }
  return out;
}

// Rule-based plan when no AI is available
export function quickPlan(S, sents) {
  const dur = S.trimOut - S.trimIn, imgs = S.images, out = {};
  if (!sents.length) { const n = Math.max(1, Math.round(dur / 4)); sents = Array.from({ length: n }, (_, i) => ({ s: i * dur / n, e: (i + 1) * dur / n, text: '' })); }
  const mention = (text) => {
    const low = text.toLowerCase();
    return imgs.findIndex(im => im.name.toLowerCase().replace(/\.[a-z0-9]+$/, '').split(/[^a-z0-9]+/).some(w => w.length > 3 && low.includes(w)));
  };
  if (S.style !== 'dual') {
    out.zooms = [];
    sents.forEach((s, i) => {
      if (i % 2 === 1 || /[!?]/.test(s.text)) out.zooms.push({ start: r2(s.s), end: r2(Math.min(s.e + .1, dur)), scale: S.style === 'red' ? (/\?/.test(s.text) ? 1.12 : 1.3) : 1.25, fx: .5 });
    });
    out.cutaways = []; const used = new Map();
    sents.forEach(s => {
      const k = mention(s.text);
      if (k >= 0 && (used.get(k) || 0) < 2) { used.set(k, (used.get(k) || 0) + 1); out.cutaways.push({ start: r2(s.s), end: r2(Math.min(s.s + (S.style === 'black' ? 3 : 2.5), dur)), img: imgs[k].id }); }
    });
    if (!out.cutaways.length && imgs.length) {
      const pool = imgs.filter(im => im.id !== S.heroId).slice(0, 3);
      pool.forEach((im, i) => { const st = dur * (0.25 + 0.5 * i / Math.max(1, pool.length)); out.cutaways.push({ start: r2(st), end: r2(Math.min(st + 2.5, dur)), img: im.id }); });
    }
    if (S.style === 'black') out.thirds = [{ who: 'guest', at: r2((sents[1] || sents[0]).s + .5) }];
  } else {
    const segs = []; let t = 0, i = 0;
    while (t < dur - .5) {
      const len = i === 0 ? Math.min(Math.max(2.5, (sents[0]?.e || 3)), 6.5) : (i % 2 ? 5.5 : 3);
      const end = Math.min(dur, t + len);
      const text = sents.filter(s => s.s < end && s.e > t).map(s => s.text).join(' ');
      const k = mention(text);
      segs.push({ start: r2(t), end: r2(end), layout: i % 2 ? 'single' : 'dual', bottom: i % 2 === 0 && k >= 0 && i > 0 ? 'cutaway' : 'host', img: k >= 0 ? imgs[k].id : null });
      t = end; i++;
    }
    if (segs.length && dur - segs.at(-1).end < .5) segs.at(-1).end = r2(dur);
    out.segments = segs;
    const firstSingle = segs.find(s => s.layout === 'single');
    out.thirds = [{ who: 'host', at: 1.2 }, ...(firstSingle ? [{ who: 'guest', at: r2(firstSingle.start + .5) }] : [])];
  }
  return out;
}

// ---------- SEO ----------
export async function writeSEO(S, transcript) {
  const sys = `You write SEO for Fforfilms, a Pan-India cinema (Tollywood/Bollywood) YouTube Shorts + Instagram Reels channel.
Return JSON {"ytTitle":"","ytDescription":"","igCaption":"","thumbPrompt":"","thumbHook":""}.
- thumbHook: 2-4 word hook for the thumbnail, ALL CAPS, one keyword wrapped in *stars* (e.g. "HIS *FIRST* LOVE").
- ytTitle: under 70 chars, star/film names in the first 40 chars, ends with #Shorts.
- ytDescription: start with a short quote hook from the clip. Then ALWAYS a 3-5 sentence paragraph in plain English describing what happens in the video: context, who is speaking (use the names given; if none, say "a member of the team" - never identify people by face), who they talk about, where/when (event, film, occasion), what they said in their own words, and why it matters. Use only the transcript and the checked facts. Then a facts block (release/cast/director only if given), a CTA comment question, "Subscribe to Fforfilms", and 8-10 hashtags including #fforfilms.
- igCaption: quote as the first line, facts, CTA, "Follow @fforfilms for daily Pan-India cinema updates", 12-15 hashtags including #fforfilms #ReelsInstagram.
- thumbPrompt: a prompt for an AI image editor for a 1080x1920 9:16 reel thumbnail built from the user's attached photos (keep faces exactly as they are, never generate a real face). ${S.style === 'dual' ? 'Plain black background, subject inside a rounded panel, hook as black text on white highlight boxes.' : 'Near-black background, faint grid, strong red radial glow behind the subject; subject cut out big chest-up filling the lower 55-60% with red rim light; secondary poster smaller upper-left tilted 5-8 degrees with thin white border and drop shadow.'} Hook text 2-4 words, max 2 lines, top third, huge Poppins Black ALL CAPS white with thick black stroke, 1 keyword in yellow #FFE400. Small red pill label with the film/star name and a small "Fforfilms" watermark in a top corner. Keep top 220px and bottom 380px free of key text; keep face and hook inside the centre 1080x1350. High contrast cinematic grade, crisp edges, no extra logos, no invented text, no other channels' branding.
Quote only short lines. Never reproduce song lyrics. Never invent facts.`;
  const user = `Guest: ${S.guestName || '(not named)'}; Host: ${S.hostName || '(not named)'}; Original channel: ${S.credit || '(unknown)'}
Headline on video: ${S.headline || S.topic || ''}
User caption: ${S.caption || ''}
Checked facts: ${S.facts || '(none given)'}
Transcript: ${transcript.slice(0, 6000)}`;
  return await chatJSON(sys, user, { temperature: 0.6 });
}

// Trim leftover words from a previous answer at the start and dead air at the end (like the manual workflow).
const FILLER = /^(thank(s)?|you|okay|ok|haan|han|ji|achha|acha|right|so|yeah|yes|hmm+|shukriya|dhanyavaad|dhanyavad|sure|great|bilkul)[.,!?]*$/i;
export function autoTrim(words, cuts, clipStart, clipEnd) {
  let start = clipStart, end = clipEnd, i = 0;
  while (i < words.length && i < 4 && FILLER.test(words[i].t) && words[i].s - clipStart < 3) i++;
  if (i > 0 && words[i] && words[i].s - words[i - 1].e >= 0.25) {
    const a = clipStart + words[i - 1].e, b = clipStart + words[i].s;
    const cut = (cuts || []).find(c => c > a - 0.1 && c < b + 0.1);
    start = cut ?? (a + b) / 2;
  } else i = 0;
  const last = words.at(-1);
  if (last) end = Math.min(clipEnd, clipStart + last.e + 0.45);
  return { start, end, dropped: words.slice(0, i).map(w => w.t).join(' ') };
}
export function isPosterName(name) { return /poster|still|film|movie|first ?look|title|teaser|trailer|banner|cover/i.test(name); }

// ---------- chat edits: "make the headline shorter", "no zoom at start", "use neon captions" ----------
export async function aiEdit(state, instruction, sents, images) {
  const sys = `You are the editor inside Fforfilms Studio, a Shorts editor for an Indian cinema channel. The user asks for changes to the current edit.
You get the current edit as JSON. Return JSON {"reply":"one or two short sentences telling the user what you changed (or answering their question)","changes":{...}}.
"changes" holds ONLY the keys you change, with their complete new value. Editable keys:
- style: "red" | "black" | "dual"
- headline (Red: 3 lines split with " / ", ALL CAPS; Black: one line; *stars* mark keywords), topic (Dual caption, sentence case)
- guestName, guestRole, hostName, hostRole, credit, cta, wm ("right"|"left")
- cards: [{label,text}] (Red info cards; only facts the user gave)
- zooms: [{start,end,scale(1-1.5),fx(0.2-0.8)}], cutaways: [{start,end,img}] (img = image index), segments: [{start,end,layout:"dual"|"single",bottom:"host"|"cutaway",img}], thirds: [{who:"guest"|"host",at}]
- cap: {preset:"house"|"pop"|"outline"|"box"|"neon"|"bar"|"minimal", font:"auto"|"Poppins"|"Montserrat"|"Anton"|"Bebas Neue"|"Oswald"|"Bangers"|"Archivo Black"|"Mukta"|"Noto Sans Devanagari"|"Playfair Display"|"Inter", scale(0.6-1.6), dy(-500..300 pixels, negative = higher), upper:"auto"|"on"|"off", accent:"#rrggbb", kwColor:"#rrggbb", words(1-3 words per caption)}
- hlFont: "auto" or one of the fonts above
- pbar: true|false (progress bar), dualSubs: true|false
- bgmLvl (-12..12 dB), endDur (0-8 s)
- trimIn, trimOut (seconds in the source video)
- fixWords: [{"from":"wrong","to":"right"}] to correct words in the subtitles
Times are seconds from the start of the edit. Never invent facts. If the request is unclear, change nothing and ask in "reply".`;
  const user = JSON.stringify({ instruction, current: state, images: images.map((im, i) => `${i}: ${im.name}`), transcript: sents.map(x => `[${Math.round(x.s * 10) / 10}-${Math.round(x.e * 10) / 10}] ${x.text}`).join('\n').slice(0, 6000) });
  const j = await chatJSON(sys, user, { temperature: 0.2 });
  return { reply: String(j.reply || 'Done.'), changes: j.changes && typeof j.changes === 'object' ? j.changes : {} };
}
