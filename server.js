// Local static server and model bridge. The browser talks only to localhost:3000.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = 3000;
const TARGETS = [
  { provider: 'ollama', baseUrl: 'http://localhost:11434', label: 'Ollama · 11434', path: '/api/tags' },
  { provider: 'ollama', baseUrl: 'http://127.0.0.1:8790', label: 'Ollama · 8790', path: '/api/tags' },
  { provider: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', label: 'OpenAI-style · 8000', path: '/models' },
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
async function discover() {
  const servers = await Promise.all(TARGETS.map(async (target) => {
    try {
      const response = await fetch(`${target.baseUrl}${target.path}`, { signal: AbortSignal.timeout(1500) });
      if (!response.ok) return { ...target, ok: false, error: `HTTP ${response.status}`, models: [] };
      const data = await response.json();
      const models = target.provider === 'ollama' ? (data.models || []).map((m) => m.name).filter(Boolean) : (data.data || data.models || []).map((m) => typeof m === 'string' ? m : m.id).filter(Boolean);
      return { ...target, ok: true, models: [...new Set(models)].sort((a, b) => a.localeCompare(b)) };
    } catch (error) {
      return { ...target, ok: false, error: error.name === 'TimeoutError' ? 'timed out' : 'not reachable', models: [] };
    }
  }));
  const models = servers.flatMap((server) => server.models.map((name) => ({
    id: `${server.provider}|${server.baseUrl}|${name}`,
    provider: server.provider,
    baseUrl: server.baseUrl,
    label: server.label,
    name,
  })));
  return { servers, models };
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/_local/discover') return json(res, 200, await discover());
    if (req.method === 'POST' && url.pathname === '/_local/chat') {
      const input = await readBody(req);
      const target = TARGETS.find((t) => t.provider === input.provider && t.baseUrl === input.baseUrl);
      if (!target || !input.body || typeof input.body !== 'object') return json(res, 400, { error: 'Unknown local model server.' });
      if (target.provider === 'ollama') {
        const upstream = await fetch(`${target.baseUrl}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input.body), signal: AbortSignal.timeout(240000) });
        res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/x-ndjson', 'Cache-Control': 'no-store' });
        if (upstream.body) for await (const chunk of upstream.body) res.write(chunk);
        return res.end();
      }
      const { think, format, options, ...requestBody } = input.body;
      const upstream = await fetch(`${target.baseUrl}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...requestBody, ...(options?.temperature != null ? { temperature: options.temperature } : {}), ...(options?.top_p != null ? { top_p: options.top_p } : {}), stream: false }), signal: AbortSignal.timeout(240000) });
      const text = await upstream.text();
      if (!upstream.ok) return json(res, upstream.status, { error: text.slice(0, 1000) });
      let data;
      try { data = JSON.parse(text); } catch { return json(res, 502, { error: 'OpenAI-style server returned invalid JSON.' }); }
      const message = data.choices?.[0]?.message || {};
      const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content || '');
      if (input.body.stream === false) return json(res, 200, { message: { content, thinking: message.reasoning_content || message.reasoning || '' } });
      const packet = JSON.stringify({ message: { content, thinking: message.reasoning_content || message.reasoning || '' }, done: true }) + '\n';
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
      return res.end(packet);
    }

    if (req.method !== 'GET') return res.writeHead(405).end('Method not allowed');
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT)) return res.writeHead(403).end('Forbidden');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch (error) {
    if (!res.headersSent) json(res, 502, { error: String(error.message || error) });
    else res.end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`AI Hold'em is running at http://localhost:${PORT}`));
