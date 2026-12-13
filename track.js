// Face tracking + camera-cut detection (MediaPipe face detector, runs in the browser).
// Produces S.track = { step, t0, prim:[{x,y,s}|null], sec:[...], cuts:[abs seconds] } in source-normalized coords.
const VER = '0.10.14';
let detector = null, lib = null, files = null;
async function vision() {
  if (!lib) {
    try { lib = await import(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/vision_bundle.mjs`); }
    catch (e) { throw new Error('could not download the vision library (check internet / cdn.jsdelivr.net)'); }
    files = await lib.FilesetResolver.forVisionTasks(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/wasm`);
  }
  return lib;
}

async function getDetector() {
  if (detector) return detector;
  const { FaceDetector } = await vision();
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite', delegate },
    runningMode: 'IMAGE', minDetectionConfidence: 0.45,
  });
  try { detector = await FaceDetector.createFromOptions(files, opts('GPU')); }
  catch (e1) {
    try { detector = await FaceDetector.createFromOptions(files, opts('CPU')); }
    catch (e2) { throw new Error('face model failed to start: ' + String(e2?.message || e2).slice(0, 100)); }
  }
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
  v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto'; v.src = URL.createObjectURL(file);
  // phones only load frames once the video is in the page and has played a moment
  Object.assign(v.style, { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0.01', pointerEvents: 'none' });
  document.body.appendChild(v);
  try {
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('the video frames could not be read on this device')), 12000);
      v.onloadeddata = () => { clearTimeout(t); res(); }; v.onerror = () => { clearTimeout(t); rej(new Error('the video could not be decoded for tracking')); };
      v.play().then(() => v.pause()).catch(() => {});
    });
  } catch (e) { v.remove(); throw e; }
  const W = 640, H = Math.round(640 * v.videoHeight / v.videoWidth);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const th = document.createElement('canvas'); th.width = 32; th.height = 18;
  const tg = th.getContext('2d', { willReadFrequently: true });
  let det = null, detErr = '';
  try { det = await getDetector(); } catch (e) { console.warn('Face model unavailable', e); detErr = String(e?.message || e); }
  if (!det) { URL.revokeObjectURL(v.src); v.remove(); throw new Error(detErr || 'face model unavailable'); }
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
  URL.revokeObjectURL(v.src); v.remove();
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

// Light person cut-out (MediaPipe selfie segmenter, ~250 KB). Returns a PNG blob with a transparent background.
let segmenter = null;
export async function segmentPerson(img) {
  const { ImageSegmenter } = await vision();
  if (!segmenter) {
    const o = d => ({ baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite', delegate: d },
      runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false });
    try { segmenter = await ImageSegmenter.createFromOptions(files, o('GPU')); }
    catch { segmenter = await ImageSegmenter.createFromOptions(files, o('CPU')); }
  }
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, k = Math.min(1, 1600 / Math.max(iw, ih));
  const W = Math.round(iw * k), H = Math.round(ih * k);
  const src = document.createElement('canvas'); src.width = W; src.height = H; src.getContext('2d').drawImage(img, 0, 0, W, H);
  const res = segmenter.segment(src);
  const mask = res.confidenceMasks[res.confidenceMasks.length - 1];
  const mw = mask.width, mh = mask.height, conf = mask.getAsFloat32Array();
  // make sure "person" is the bright part: the centre should be more confident than the corners
  const at = (x, y) => conf[Math.floor(y * (mh - 1)) * mw + Math.floor(x * (mw - 1))];
  const centre = (at(.5, .4) + at(.5, .6) + at(.4, .5) + at(.6, .5)) / 4, corners = (at(0, 0) + at(1, 0) + at(0, .02) + at(1, .02)) / 4;
  const inv = centre < corners;
  const m = document.createElement('canvas'); m.width = mw; m.height = mh;
  const mg = m.getContext('2d'), id = mg.createImageData(mw, mh);
  for (let i = 0; i < conf.length; i++) {
    let a = inv ? 1 - conf[i] : conf[i];
    a = Math.max(0, Math.min(1, (a - 0.35) / 0.3)); // tighten the edge
    id.data[i * 4 + 3] = a * 255;
  }
  mg.putImageData(id, 0, 0);
  for (const mk of res.confidenceMasks) mk.close?.();
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const g = out.getContext('2d'); g.drawImage(src, 0, 0);
  g.globalCompositeOperation = 'destination-in'; g.filter = 'blur(1.5px)'; g.drawImage(m, 0, 0, W, H);
  return await new Promise(r => out.toBlob(r, 'image/png'));
}
