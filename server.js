// Fforfilms Studio - zero-dependency Node server (Node 18+).
// Serves ./public and proxies Groq at /api/*.  Run:  GROQ_API_KEY=gsk_... node server.js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { health, transcribe, chat } from './api/_groq.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const pub = dir; // site files live at the repo root (works on GitHub Pages too)

// Load .env if present (KEY=value lines)
try {
  for (const line of fs.readFileSync(path.join(dir, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.jpeg': 'image/jpeg', '.mp4': 'video/mp4',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp',
};

const routes = { '/api/health': health, '/api/transcribe': transcribe, '/api/chat': chat };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = routes[url.pathname];
  if (route) return route(req, res);
  let p = path.normalize(path.join(pub, decodeURIComponent(url.pathname)));
  const rel = path.relative(pub, p);
  if (rel.startsWith('..') || /(^|[\\/])\./.test(rel) || /^(server\.js|package\.json|api)([\\/]|$)/.test(rel)) { res.statusCode = 403; return res.end(); }
  if (p.endsWith(path.sep)) p = path.join(p, 'index.html');
  fs.readFile(p, (err, data) => {
    if (err) { res.statusCode = 404; return res.end('Not found'); }
    res.setHeader('Content-Type', types[path.extname(p)] || 'application/octet-stream');
    res.end(data);
  });
}).listen(process.env.PORT || 3000, () => {
  console.log('Fforfilms Studio on http://localhost:' + (process.env.PORT || 3000),
    process.env.GROQ_API_KEY ? '(Groq key loaded)' : '(no GROQ_API_KEY - AI features off)');
});
