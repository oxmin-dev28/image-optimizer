#!/usr/bin/env node
// Local UI for optimize.mjs: `node ui.mjs` opens a page in the browser. Ctrl+C to stop.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { plan, run, FORMATS } from './optimize.mjs';
import { expand as planMedia, run as runMedia } from './media.mjs';

const sh = promisify(execFile);
const PAGE = readFileSync(new URL('./page.html', import.meta.url), 'utf8');
const LOTTIE_JS = createRequire(import.meta.url).resolve('lottie-web/build/player/lottie.min.js'); // player for Lottie previews, served locally
const IMG_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', // tiff: browsers can't show it
  '.svg': 'image/svg+xml', '.json': 'application/json', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };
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
  if (req.method === 'GET' && url.pathname === '/lottie.js') {
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=86400' });
    return createReadStream(LOTTIE_JS).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/img' && url.searchParams.get('t') === token) { // for the before/after compare
    const file = path.resolve(url.searchParams.get('p') || '');
    const ok = [picked, path.join(picked, 'optimized')].includes(path.dirname(file)) && IMG_TYPES[path.extname(file).toLowerCase()];
    if (!picked || !ok) { res.writeHead(403); return res.end(); }
    if (url.searchParams.has('thumb')) { // 96px preview for list rows instead of the full image
      return sharp(file).rotate().resize(96, 96, { fit: 'cover' }).webp({ quality: 70 }).toBuffer()
        .then(b => { res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'no-store' }); res.end(b); })
        .catch(() => { res.writeHead(404); res.end(); });
    }
    const size = (await stat(file).catch(() => null))?.size;
    if (size == null) { res.writeHead(404); return res.end(); }
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ''); // <video> needs ranges to seek and loop
    let start = 0, end = size - 1;
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      if (range[1] && range[2]) end = Math.min(Number(range[2]), size - 1);
      if (start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    }
    res.writeHead(range ? 206 : 200, { 'content-type': ok, 'cache-control': 'no-store', 'accept-ranges': 'bytes', 'content-length': end - start + 1,
      'content-security-policy': 'sandbox', // an SVG opened directly can't run scripts on this origin
      ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }) });
    return createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  if (req.method !== 'POST' || req.headers['x-token'] !== token) { res.writeHead(403); return res.end(); }
  try {
    if (url.pathname === '/pick') {
      const dir = await pickFolder().catch(e => { if (/-128|cancel/i.test(e.message)) return ''; throw e; });
      const media = dir ? await planMedia([dir]) : [];
      const counts = { img: dir ? (await plan([dir], 'webp')).length : 0, vid: media.filter(t => /\.(mp4|mov|m4v|webm)$/i.test(t.src)).length };
      counts.vec = media.length - counts.vid; // SVG + Lottie
      const count = counts.img + media.length;
      if (dir) picked = path.resolve(dir);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ dir, count, counts }));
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
      await runMedia([o.dir], { maxWidth: o.vidWidth, slug: o.slug, prefix: o.prefix, crf: o.crf, audio: !!o.audio, webm: o.webm !== false }, // video, SVG, Lottie; video width defaults to 1920
        send, p => res.write(JSON.stringify(p) + '\n'));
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
