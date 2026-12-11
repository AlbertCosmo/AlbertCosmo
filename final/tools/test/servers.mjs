/* Two local servers for the tests: the website (the repository, with the test build of the exam and a test
 * config.js) and, on another port so that it is cross-origin like script.google.com, the exam server
 * (final-exam.gs running on the stand-in services of gas-mock.mjs).
 */
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json',
                '.mp3': 'audio/mpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.bin': 'application/octet-stream' };

export async function startServers({ root, examsDir, gas, syncMs = 3000, latency = [60, 250] }) {
  const opts = { postBroken: false, down: false, log: [] };

  const site = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);
    if (p === '/final/config.js') {
      res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
      res.end(`window.FINAL_CONFIG = { api: ${JSON.stringify(apiUrl)}, syncMs: ${syncMs} };`);
      return;
    }
    let file;
    if (p.startsWith('/final/exams/')) file = join(examsDir, normalize(p.slice('/final/exams/'.length)).replace(/^(\.\.[/\\])+/, ''));
    else file = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });

  const api = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const wait = latency[0] + Math.random() * (latency[1] - latency[0]);
    const send = (text, cors = true) => setTimeout(() => {
      const h = { 'Content-Type': 'application/json' };
      if (cors) h['Access-Control-Allow-Origin'] = '*';
      res.writeHead(200, h); res.end(text);
    }, wait);
    if (opts.down) { req.destroy(); return; }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const out = gas.post(body);
        opts.log.push({ m: 'POST', a: safeAction(body), ok: out.ok, error: out.error });
        send(JSON.stringify(out), !opts.postBroken);
      });
      return;
    }
    if (req.method === 'GET') {
      const p = url.searchParams.get('p');
      const out = gas.get(p ? { p } : {});
      opts.log.push({ m: 'GET', a: safeAction(p) });
      send(out);
      return;
    }
    res.writeHead(405); res.end();
  });

  const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  const sitePort = await listen(site), apiPort = await listen(api);
  const apiUrl = `http://127.0.0.1:${apiPort}/exec`;
  return {
    siteUrl: `http://127.0.0.1:${sitePort}`, apiUrl, opts,
    close: () => Promise.all([site, api].map((s) => new Promise((r) => { s.closeAllConnections && s.closeAllConnections(); s.close(r); })))
  };
}
function safeAction(t) { try { return JSON.parse(t).a; } catch (e) { return '?'; } }
