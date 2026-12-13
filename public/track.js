// Face tracking + camera-cut detection (MediaPipe face detector, runs in the browser).
// Produces S.track = { step, t0, prim:[{x,y,s}|null], sec:[...], cuts:[abs seconds] } in source-normalized coords.
const VER = '0.10.14';
let detector = null;

async function getDetector() {
  if (detector) return detector;
  const { FaceDetector, FilesetResolver } = await import(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/wasm`);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite', delegate },
    runningMode: 'IMAGE', minDetectionConfidence: 0.45,
  });
  try { detector = await FaceDetector.createFromOptions(files, opts('GPU')); }
  catch { detector = await FaceDetector.createFromOptions(files, opts('CPU')); }
  return detector;
}

function seekTo(v, t) {
  return new Promise(res => {
    const done = () => { v.removeEventListener('seeked', done); res(); };
    v.addEventListener('seeked', done); v.currentTime = t; setTimeout(done, 2000);
  });
}

// Samples the clip every `step` seconds. Returns track (faces may be null if the model can't load).
export async function analyse(file, t0, t1, { step = 0.25, onProgress } = {}) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = URL.createObjectURL(file);
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; });
  const W = 640, H = Math.round(640 * v.videoHeight / v.videoWidth);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const th = document.createElement('canvas'); th.width = 32; th.height = 18;
  const tg = th.getContext('2d', { willReadFrequently: true });
  let det = null;
  try { det = await getDetector(); } catch (e) { console.warn('Face model unavailable', e); }
  const n = Math.max(1, Math.floor((t1 - t0) / step)), prim = [], sec = [], diffs = [];
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const t = Math.min(t1 - 0.01, t0 + i * step);
    await seekTo(v, t);
    g.drawImage(v, 0, 0, W, H);
    tg.drawImage(v, 0, 0, 32, 18);
    const d = tg.getImageData(0, 0, 32, 18).data, gray = new Float32Array(576);
    for (let k = 0; k < 576; k++) gray[k] = (d[k * 4] + d[k * 4 + 1] + d[k * 4 + 2]) / 3;
    let diff = 0; if (prev) { for (let k = 0; k < 576; k++) diff += Math.abs(gray[k] - prev[k]); diff /= 576; }
    diffs.push(diff); prev = gray;
    let faces = [];
    if (det) {
      try {
        const r = det.detect(cv);
        faces = (r.detections || []).map(f => { const b = f.boundingBox; return { x: (b.originX + b.width / 2) / W, y: (b.originY + b.height / 2) / H, s: b.width / W }; })
          .sort((a, b) => b.s - a.s);
      } catch {}
    }
    prim.push(faces[0] || null); sec.push(faces[1] || null);
    if (i % 8 === 0) onProgress?.(i / n, `Tracking faces ${Math.round(i / n * 100)}%`);
  }
  URL.revokeObjectURL(v.src);
  // camera cuts: frame difference far above the local average
  const cuts = [];
  for (let i = 1; i < diffs.length; i++) {
    const win = diffs.slice(Math.max(1, i - 8), i), avg = win.reduce((a, b) => a + b, 0) / Math.max(1, win.length);
    if (diffs[i] > 28 && diffs[i] > avg * 2.5) cuts.push(t0 + i * step - step / 2);
  }
  const track = { step, t0, prim: smooth(fill(prim), cuts, t0, step), sec: smooth(fill(sec, 4), cuts, t0, step), cuts, found: prim.filter(Boolean).length };
  return track;
}

// fill short gaps with the neighbouring detection
function fill(arr, maxGap = 12) {
  const out = arr.slice();
  let last = null, gap = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i]) { last = out[i]; gap = 0; } else if (last && ++gap <= maxGap) out[i] = last;
  }
  last = null; gap = 0;
  for (let i = out.length - 1; i >= 0; i--) {
    if (arr[i]) { last = arr[i]; gap = 0; } else if (!out[i] && last && ++gap <= maxGap) out[i] = last;
  }
  return out;
}

// moving average (about 1 s) that never crosses a camera cut, so framing snaps on cuts and glides inside a shot
function smooth(arr, cuts, t0, step) {
  const shot = i => cuts.filter(c => c < t0 + i * step).length, R = Math.round(0.5 / step);
  return arr.map((p, i) => {
    if (!p) return null;
    const sh = shot(i); let x = 0, y = 0, s = 0, n = 0;
    for (let k = i - R; k <= i + R; k++) {
      const q = arr[k]; if (!q || shot(k) !== sh) continue;
      x += q.x; y += q.y; s += q.s; n++;
    }
    return { x: x / n, y: y / n, s: s / n };
  });
}
