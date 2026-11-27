#!/usr/bin/env node
// Local UI for optimize.mjs: `node ui.mjs` opens a page in the browser. Ctrl+C to stop.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { readFileSync, createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { plan, run, FORMATS } from './optimize.mjs';
import { expand as planMedia, run as runMedia } from './media.mjs';

const sh = promisify(execFile);
const PAGE = readFileSync(new URL('./page.html', import.meta.url), 'utf8');
const IMG_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif' }; // tiff: browsers can't show it
let picked = ''; // the one folder /img may serve from (plus its optimized/)
const token = randomBytes(16).toString('hex'); // other sites in the browser can't call the API without it

// Browsers never reveal a folder's real path, so the server opens the OS dialog itself.
async function pickFolder() {
  if (process.platform === 'darwin') {
    const { stdout } = await sh('osascript', ['-e', 'POSIX path of (choose folder with prompt "Folder with images")']);
    return stdout.trim().replace(/\/$/, '');
  }
  if (process.platform === 'win32') {
    const ps = "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; if($d.ShowDialog() -eq 'OK'){$d.SelectedPath}";
    const { stdout } = await sh('powershell', ['-NoProfile', '-STA', '-Command', ps]);
    return stdout.trim();
  }
  throw new Error('folder dialog is macOS/Windows only — use the terminal version');
}

const body = req => new Promise((ok, fail) => { let s = ''; req.on('data', c => (s += c)).on('end', () => ok(s)).on('error', fail); });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.headers.host !== `127.0.0.1:${port}`) { res.writeHead(403); return res.end(); } // blocks DNS rebinding
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(PAGE.replace('__TOKEN__', token));
  }
  if (req.method === 'GET' && url.pathname === '/img' && url.searchParams.get('t') === token) { // for the before/after compare
    const file = path.resolve(url.searchParams.get('p') || '');
    const ext = path.extname(file).toLowerCase();
    const ok = [picked, path.join(picked, 'optimized')].includes(path.dirname(file))
      && (IMG_TYPES[ext] || (ext === '.svg' && url.searchParams.has('thumb'))); // svg only ever leaves as a rasterized thumb
    if (!picked || !ok) { res.writeHead(403); return res.end(); }
    if (url.searchParams.has('thumb')) { // 96px preview for list rows instead of the full image
      return sharp(file).rotate().resize(96, 96, { fit: 'cover' }).webp({ quality: 70 }).toBuffer()
        .then(b => { res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'no-store' }); res.end(b); })
        .catch(() => { res.writeHead(404); res.end(); });
    }
    return createReadStream(file).on('error', () => { res.writeHead(404); res.end(); })
      .once('open', () => res.writeHead(200, { 'content-type': ok, 'cache-control': 'no-store' })).pipe(res);
  }
  if (req.method !== 'POST' || req.headers['x-token'] !== token) { res.writeHead(403); return res.end(); }
  try {
    if (url.pathname === '/pick') {
      const dir = await pickFolder().catch(e => { if (/-128|cancel/i.test(e.message)) return ''; throw e; });
      const count = dir ? (await plan([dir], 'webp')).length + (await planMedia([dir])).length : 0;
      if (dir) picked = path.resolve(dir);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ dir, count }));
    }
    if (url.pathname === '/preview') { // exact names the run will produce, from the same plan()
      const o = JSON.parse(await body(req));
      const ext = { jpeg: '.jpg', keep: null }[o.format] ?? '.' + o.format;
      const names = (await plan([o.dir], o.format, undefined, o)).slice(0, 3)
        .map(t => [path.basename(t.src), t.name + (ext ?? path.extname(t.src).toLowerCase())]);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(names));
    }
    if (url.pathname === '/reveal') { // only ever opens an "optimized" folder, never an arbitrary path/app
      const { dir } = JSON.parse(await body(req));
      if (path.basename(dir || '') !== 'optimized' || !(await stat(dir).catch(() => null))?.isDirectory()) throw new Error('bad folder');
      execFile(process.platform === 'win32' ? 'explorer' : 'open', [dir]);
      res.writeHead(204); return res.end();
    }
    if (url.pathname === '/run') {
      const o = JSON.parse(await body(req));
      if (!o.dir || !FORMATS.includes(o.format)) throw new Error('bad request');
      picked = path.resolve(o.dir);
      const tasks = await plan([o.dir], o.format, undefined, o);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' }); // one JSON object per line
      const send = (line, err, info) => res.write(JSON.stringify(info) + '\n');
      await run(tasks, o, send);
      await runMedia([o.dir], { maxWidth: o.maxWidth, slug: o.slug, prefix: o.prefix }, send); // video, SVG, Lottie; width defaults to 1920
      return res.end(JSON.stringify({ type: 'done', outDir: path.join(picked, 'optimized') }) + '\n');
    }
    res.writeHead(404); res.end();
  } catch (e) {
    if (res.headersSent) return res.end(JSON.stringify({ type: 'error', error: e.message }) + '\n');
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(e.message);
  }
});

let port;
// Fixed port so the browser keeps remembered settings (localStorage is per origin); random if taken.
server.once('error', e => { if (e.code === 'EADDRINUSE') server.listen(0, '127.0.0.1'); else throw e; });
server.listen(4747, '127.0.0.1');
server.on('listening', () => {
  port = server.address().port;
  const link = `http://127.0.0.1:${port}/`;
  console.log(`Image optimizer: ${link}  (Ctrl+C to stop)`);
  if (process.env.NO_OPEN) return;
  if (process.platform === 'darwin') execFile('open', [link]);
  else if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '', link]);
});
