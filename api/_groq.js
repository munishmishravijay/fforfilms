// Shared Groq proxy logic. The API key stays on the server (env GROQ_API_KEY).
const GROQ = 'https://api.groq.com/openai/v1';

async function readRaw(req) {
  if (req.rawBody) return req.rawBody;
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

function key() {
  return process.env.GROQ_API_KEY || '';
}

export async function health(req, res) {
  send(res, 200, { ok: true, hasKey: !!key() });
}

// Audio transcription: the browser sends multipart/form-data (WAV + fields); we forward it as is.
export async function transcribe(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!key()) return send(res, 500, { error: 'GROQ_API_KEY is not set on the server' });
  try {
    const body = await readRaw(req);
    const r = await fetch(GROQ + '/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key(), 'Content-Type': req.headers['content-type'] },
      body,
    });
    send(res, r.status, await r.text());
  } catch (e) {
    send(res, 502, { error: String(e.message || e) });
  }
}

// Chat completions (headline, edit plan, transliteration, SEO).
export async function chat(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  if (!key()) return send(res, 500, { error: 'GROQ_API_KEY is not set on the server' });
  try {
    const body = await readRaw(req);
    const r = await fetch(GROQ + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key(), 'Content-Type': 'application/json' },
      body,
    });
    send(res, r.status, await r.text());
  } catch (e) {
    send(res, 502, { error: String(e.message || e) });
  }
}
