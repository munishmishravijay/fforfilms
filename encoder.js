// Frame-by-frame MP4 rendering with WebCodecs (no live playback needed, so phones can't stop it).
// Video in: decoded straight from the MP4/MOV file (mp4box.js + VideoDecoder), or by seeking a muted <video> as a fallback.
// Video out: VideoEncoder (H.264 first) + mp4-muxer. Audio out: AudioEncoder (AAC first, then Opus).
import { Muxer, ArrayBufferTarget } from './vendor/mp4-muxer.js?v=4';

const sleep = ms => new Promise(r => setTimeout(r, ms));
export const webCodecsOK = () => typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';

async function pickVideo(w, h, fps, bitrate) {
  const list = [['avc', 'avc1.640028'], ['avc', 'avc1.4d0028'], ['avc', 'avc1.42e028'], ['avc', 'avc1.640032'], ['avc', 'avc1.4d0032'],
    ['vp9', 'vp09.00.40.08'], ['av1', 'av01.0.08M.08']];
  for (const [mux, codec] of list) for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software']) {
    const cfg = { codec, width: w, height: h, bitrate, framerate: fps, hardwareAcceleration: hw, latencyMode: 'quality', ...(mux === 'avc' ? { avc: { format: 'avc' } } : {}) };
    try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return { mux, cfg: r.config || cfg }; } catch {}
  }
  return null;
}
async function pickAudio() {
  if (typeof AudioEncoder !== 'function') return null;
  for (const [mux, codec, rate] of [['aac', 'mp4a.40.2', 48000], ['aac', 'mp4a.40.2', 44100], ['opus', 'opus', 48000]]) {
    const cfg = { codec, sampleRate: rate, numberOfChannels: 2, bitrate: 192000 };
    try { const r = await AudioEncoder.isConfigSupported(cfg); if (r.supported) return { mux, cfg: r.config || cfg }; } catch {}
  }
  return null;
}

export class Mp4Writer {
  static async create({ width, height, fps = 30, bitrate = 10e6, audio = true }) {
    const v = await pickVideo(width, height, fps, bitrate);
    if (!v) throw new Error('this browser cannot encode video');
    const a = audio ? await pickAudio() : null;
    const w = new Mp4Writer();
    w.v = v; w.a = a; w.err = null; w.target = new ArrayBufferTarget();
    w.muxer = new Muxer({
      target: w.target,
      video: { codec: v.mux, width, height },
      ...(a ? { audio: { codec: a.mux, numberOfChannels: 2, sampleRate: a.cfg.sampleRate } } : {}),
      fastStart: 'in-memory', firstTimestampBehavior: 'cross-track-offset',
    });
    w.venc = new VideoEncoder({ output: (c, m) => w.muxer.addVideoChunk(c, m), error: e => w.err = e });
    w.venc.configure(v.cfg);
    if (a) {
      w.aenc = new AudioEncoder({ output: (c, m) => w.muxer.addAudioChunk(c, m), error: e => w.err = e });
      w.aenc.configure(a.cfg);
    }
    w.lastKey = -1e9;
    return w;
  }
  get audioRate() { return this.a?.cfg.sampleRate || 48000; }
  get codecLabel() { return (this.v.mux === 'avc' ? 'H.264' : this.v.mux.toUpperCase()) + (this.a ? ' + ' + (this.a.mux === 'aac' ? 'AAC' : 'Opus') : ' (no sound)'); }
  async frame(canvas, t, dur) {
    if (this.err) throw this.err;
    while (this.venc.encodeQueueSize > 4) { await sleep(3); if (this.err) throw this.err; }
    const key = t - this.lastKey >= 2;
    if (key) this.lastKey = t;
    const f = new VideoFrame(canvas, { timestamp: Math.round(t * 1e6), duration: Math.round(dur * 1e6) });
    this.venc.encode(f, { keyFrame: key }); f.close();
  }
  async audioBuffer(buf) {
    if (!this.aenc || !buf) return;
    const sr = buf.sampleRate, n = buf.length, ch = 2, L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    const step = 4096;
    for (let i = 0; i < n; i += step) {
      const k = Math.min(step, n - i), data = new Float32Array(k * ch);
      data.set(L.subarray(i, i + k), 0); data.set(R.subarray(i, i + k), k);
      while (this.aenc.encodeQueueSize > 16) await sleep(2);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: k, numberOfChannels: ch, timestamp: Math.round(i / sr * 1e6), data });
      this.aenc.encode(ad); ad.close();
      if (this.err) throw this.err;
    }
  }
  async finish() {
    await this.venc.flush(); if (this.aenc) await this.aenc.flush();
    if (this.err) throw this.err;
    this.muxer.finalize();
    this.venc.close(); this.aenc?.close();
    return new Blob([this.target.buffer], { type: 'video/mp4' });
  }
  close() { try { this.venc.close(); } catch {} try { this.aenc?.close(); } catch {} }
}

// ---------- read frames straight from an MP4 / MOV file ----------
function mp4Description(file, trackId) {
  const trak = file.getTrackById(trackId);
  for (const e of trak.mdia.minf.stbl.stsd.entries) {
    const box = e.avcC || e.hvcC || e.vpcC || e.av1C;
    if (box) { const s = new DataStream(undefined, 0, DataStream.BIG_ENDIAN); box.write(s); return new Uint8Array(s.buffer, 8); }
  }
  return undefined;
}

async function demux(blob) {
  if (typeof MP4Box === 'undefined') throw new Error('MP4 reader not loaded');
  const file = MP4Box.createFile(); const samples = []; let info = null;
  const ready = new Promise((res, rej) => {
    file.onError = e => rej(new Error('MP4 read error: ' + e));
    file.onReady = i => { info = i; const t = i.videoTracks[0]; if (!t) return rej(new Error('no video track')); file.setExtractionOptions(t.id, null, { nbSamples: 1e9 }); file.start(); res(); };
  });
  file.onSamples = (id, u, s) => { for (const x of s) samples.push(x); };
  const CH = 4 << 20;
  for (let off = 0; off < blob.size; off += CH) {
    const buf = await blob.slice(off, off + CH).arrayBuffer(); buf.fileStart = off; file.appendBuffer(buf);
  }
  file.flush();
  await Promise.race([ready, sleep(15000).then(() => { throw new Error('MP4 header not found'); })]);
  const track = info.videoTracks[0];
  const m = track.matrix || [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824];
  const rot = ((Math.round(Math.atan2(m[1], m[0]) * 180 / Math.PI) % 360) + 360) % 360;
  return { file, track, samples, rot, description: mp4Description(file, track.id) };
}

// Calls onFrame(source, tSeconds) for every source frame in [start, end). Source is a canvas-drawable image.
export async function decodeFile(blob, start, end, onFrame, { onStatus } = {}) {
  if (typeof VideoDecoder !== 'function') throw new Error('no VideoDecoder');
  const d = await demux(blob);
  const tr = d.track, codec = tr.codec.startsWith('vp08') ? 'vp8' : tr.codec;
  const cfg = { codec, codedWidth: tr.video.width, codedHeight: tr.video.height, description: d.description, optimizeForLatency: false };
  let ok = false;
  for (const hw of ['no-preference', 'prefer-software']) {
    try { const r = await VideoDecoder.isConfigSupported({ ...cfg, hardwareAcceleration: hw }); if (r.supported) { cfg.hardwareAcceleration = hw; ok = true; break; } } catch {}
  }
  if (!ok) throw new Error('this video codec (' + codec + ') cannot be decoded here');
  // rotation (phone recordings)
  const swap = d.rot === 90 || d.rot === 270;
  const rc = document.createElement('canvas'); rc.width = swap ? tr.video.height : tr.video.width; rc.height = swap ? tr.video.width : tr.video.height;
  const rg = rc.getContext('2d');
  const queue = []; let err = null;
  const dec = new VideoDecoder({ output: f => queue.push(f), error: e => err = e });
  dec.configure(cfg);
  let base = Infinity; for (const x of d.samples) base = Math.min(base, x.cts / x.timescale);
  if (!isFinite(base)) throw new Error('no video frames found');
  const ts = s => s.cts / s.timescale - base;
  let i0 = 0;
  for (let i = 0; i < d.samples.length; i++) { if (ts(d.samples[i]) > start) break; if (d.samples[i].is_sync) i0 = i; }
  const drain = async () => {
    while (queue.length) {
      const f = queue.shift(), t = f.timestamp / 1e6 - base;
      try {
        if (t >= start - 1e-3 && t < end) {
          let src = f;
          if (d.rot) {
            rg.save(); rg.translate(rc.width / 2, rc.height / 2); rg.rotate(d.rot * Math.PI / 180);
            rg.drawImage(f, -tr.video.width / 2, -tr.video.height / 2); rg.restore(); src = rc;
          }
          await onFrame(src, t - start);
        }
      } finally { f.close(); }
    }
  };
  const total = d.samples.length;
  for (let i = i0; i < total; i++) {
    const s = d.samples[i];
    if (ts(s) > end + 1) break;
    while (dec.decodeQueueSize > 6 || queue.length > 2) { await drain(); await sleep(1); if (err) throw err; }
    dec.decode(new EncodedVideoChunk({ type: s.is_sync ? 'key' : 'delta', timestamp: Math.round(1e6 * s.cts / s.timescale), duration: Math.round(1e6 * s.duration / s.timescale), data: s.data }));
    s.data = null; // free memory as we go
    await drain();
    if (err) throw err;
    if (i % 30 === 0) onStatus?.(i / total);
  }
  await dec.flush(); await drain(); dec.close();
  if (err) throw err;
  return { width: rc.width, height: rc.height };
}
