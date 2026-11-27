#!/usr/bin/env node
// Video, SVG and Lottie optimizer. Same rules as optimize.mjs: local only, originals never touched.
// node media.mjs [--max-width N] [--crf N] [--audio] [--no-webm] [--slug] [--prefix name] [--out dir] <folders|files...>
//   video (.mp4 .mov .m4v .webm) → name.mp4 (H.264) + name.webm (VP9) + name-poster.webp   needs ffmpeg in PATH
//   .svg                         → name.svg (svgo)
//   Lottie .json                 → name.json (minified) + name.lottie (dotLottie)
import { execFile, spawn } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { optimize as svgo } from 'svgo';
import { encode, slugify } from './optimize.mjs';

const sh = promisify(execFile);
const VIDEO = /\.(mp4|mov|m4v|webm)$/i;
const MEDIA = /\.(mp4|mov|m4v|webm|svg|json)$/i;
const kb = n => (n / 1024).toFixed(0) + 'KB';

// ---------- SVG ----------
// svgo 4 defaults keep viewBox and <title>, so scaling and accessible names survive.
export const optimizeSvg = src => svgo(src, { multipass: true }).data;

// ---------- Lottie ----------
export const isLottie = j => !!j && typeof j === 'object' && Array.isArray(j.layers) && 'fr' in j && 'v' in j;
// ponytail: 3 decimals is invisible at any real size; expose a flag if an animation ever jitters
export const minifyLottie = j => JSON.stringify(j, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = buf => { let c = ~0; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };

// Minimal zip writer (deflate, no zip64): a .lottie file is a zip of manifest.json + animations/<id>.json.
export function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), z = deflateRawSync(data, { level: 9 });
    const head = Buffer.alloc(26); // fields shared by the local and central headers
    head.writeUInt16LE(20, 0); head.writeUInt16LE(0x0800, 2); head.writeUInt16LE(8, 4); // version, utf-8 names, deflate
    head.writeUInt32LE(crc32(data), 10); head.writeUInt32LE(z.length, 14); head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(n.length, 22);
    const sig = Buffer.alloc(4); sig.writeUInt32LE(0x04034b50);
    parts.push(sig, head, n, z);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); head.copy(c, 6); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + z.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

export const dotLottie = (json, id) => zip([
  ['manifest.json', Buffer.from(JSON.stringify({ version: '1', generator: 'image-optimizer', animations: [{ id }] }))],
  [`animations/${id}.json`, Buffer.from(json)],
]);

// ---------- video ----------
// Runs one ffmpeg encode and reports 0–99 % from its -progress stream (needs the duration; 0 = no reports).
const encodeVideo = (src, args, dur, onPct) => new Promise((ok, fail) => {
  const p = spawn('ffmpeg', ['-y', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-i', src, ...args]);
  let err = '';
  p.stdout.on('data', d => { const us = /out_time_us=(\d+)/.exec(d); if (us && dur) onPct(Math.min(99, Math.round(us[1] / 1e4 / dur))); });
  p.stderr.on('data', d => (err += d));
  p.on('error', fail);
  p.on('close', code => (code ? fail(new Error(err.trim() || `ffmpeg exited with ${code}`)) : ok()));
});

// o: { maxWidth, crf, audio, webm }. onProgress(stage, pct) while encoding. Returns the written files.
export async function optimizeVideo(src, dir, name, o = {}, onProgress = () => {}) {
  const crf = Number(o.crf) || 26; // ponytail: fixed CRF, no size budget; add a two-pass --max-mb if a hard limit is ever needed
  const scale = `scale='min(${Number(o.maxWidth) || 1920},iw)':-2`; // never upscales; -2 keeps height even for H.264
  const ff = args => sh('ffmpeg', ['-y', '-v', 'error', '-i', src, ...args], { maxBuffer: 256 << 20, encoding: 'buffer' });
  const dur = Number((await sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src]).catch(() => ({ stdout: '' }))).stdout) || 0;
  const out = [];
  const mp4 = path.join(dir, name + '.mp4');
  await encodeVideo(src, ['-vf', scale, '-c:v', 'libx264', '-crf', crf, '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    ...(o.audio ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']), mp4], dur, p => onProgress('mp4', p));
  out.push(mp4);
  if (o.webm !== false) {
    const webm = path.join(dir, name + '.webm');
    await encodeVideo(src, ['-vf', scale, '-c:v', 'libvpx-vp9', '-crf', crf + 8, '-b:v', '0', '-row-mt', '1', // VP9's CRF scale sits ~8 above x264's
      ...(o.audio ? ['-c:a', 'libopus', '-b:a', '96k'] : ['-an']), webm], dur, p => onProgress('webm', p));
    out.push(webm);
  }
  const { stdout: frame } = await ff(['-frames:v', '1', '-vf', scale, '-f', 'image2pipe', '-c:v', 'png', '-']);
  const poster = path.join(dir, name + '-poster.webp');
  await writeFile(poster, await encode(frame, 'webp', 80));
  out.push(poster);
  return out;
}

// ---------- run ----------
// Lottie is the only .json we touch; any other .json in a folder is skipped.
const wanted = async f => !/\.json$/i.test(f) || isLottie(await readFile(f, 'utf8').then(JSON.parse).catch(() => null));

export async function expand(inputs, out = 'optimized') {
  const tasks = [];
  for (const input of inputs) {
    const isDir = (await stat(input).catch(() => { console.error(`not found: ${input}`); process.exit(1); })).isDirectory();
    const files = isDir ? (await readdir(input)).filter(f => MEDIA.test(f)).sort().map(f => path.join(input, f)) : [input];
    for (const src of files) if (await wanted(src)) tasks.push({ src, dir: isDir ? path.join(input, 'optimized') : out });
  }
  return tasks;
}

// log(line, isError, info) per file; info is for the UI (same contract as optimize.mjs).
// progress({ type: 'progress', src, stage, pct }) while a video encodes.
export async function run(inputs, o = {}, log = (l, err) => (err ? console.error : console.log)(l), progress = () => {}) {
  const prefix = o.prefix ? slugify(o.prefix) : '';
  const used = new Set();
  const r = { totalIn: 0, totalOut: 0, done: 0, failed: 0 };
  for (const t of await expand(inputs, o.out || 'optimized')) {
    try {
      const raw = path.parse(t.src).name;
      const base = o.slug || prefix ? [prefix, slugify(raw)].filter(Boolean).join('-') : raw;
      const ext = path.extname(t.src).toLowerCase();
      const kind = VIDEO.test(ext) ? 'video' : ext;
      let name = base;
      for (let n = 2; used.has(t.dir + name + kind); n++) name = `${base}-${n}`;
      used.add(t.dir + name + kind);
      const inBytes = (await stat(t.src)).size;
      let files = []; // [path, bytes]
      const save = async (file, data) => { await writeFile(file, data); files.push([file, data.length]); };

      if (kind === 'video') {
        await mkdir(t.dir, { recursive: true });
        for (const f of await optimizeVideo(t.src, t.dir, name, o, (stage, pct) => progress({ type: 'progress', src: t.src, stage, pct }))) files.push([f, (await stat(f)).size]);
      } else {
        const text = await readFile(t.src, 'utf8');
        if (ext === '.svg') {
          const min = optimizeSvg(text);
          await mkdir(t.dir, { recursive: true });
          await save(path.join(t.dir, name + '.svg'), Buffer.from(min.length < text.length ? min : text)); // never bigger
        } else {
          const min = minifyLottie(JSON.parse(text));
          await mkdir(t.dir, { recursive: true });
          await save(path.join(t.dir, name + '.json'), Buffer.from(min));
          await save(path.join(t.dir, name + '.lottie'), dotLottie(min, slugify(name)));
        }
      }
      const main = files.filter(([f]) => !f.endsWith('-poster.webp')).sort((a, b) => a[1] - b[1]);
      const [file, best] = main[0], pct = Math.round(100 - best / inBytes * 100);
      const poster = files.find(([f]) => f.endsWith('-poster.webp'))?.[0];
      r.totalIn += inBytes; r.totalOut += best; r.done++;
      log(`${t.src}\t${kb(inBytes)} → ` + files.map(([f, b]) => `${path.basename(f)} ${kb(b)}`).join(', ') + ` (-${pct}%)`, false,
        { type: 'file', kind: kind === 'video' ? 'video' : ext === '.svg' ? 'svg' : 'lottie', src: t.src, file, inBytes, outBytes: best, pct,
          thumb: poster || (ext === '.svg' ? file : ''), // what the UI shows in the row
          play: ext === '.json' ? path.join(t.dir, name + '.json') : file, // what the UI compares against src (browsers can't open .lottie directly)
          also: files.filter(([f]) => f !== file).map(([f]) => (f === poster ? 'poster' : path.extname(f).slice(1))) });
    } catch (e) {
      r.failed++;
      const error = e.code === 'ENOENT' && e.path === 'ffmpeg' ? 'ffmpeg not found — install it (brew install ffmpeg / winget install ffmpeg)' : (e.stderr?.toString().trim() || e.message);
      log(`FAIL ${t.src}: ${error}`, true, { type: 'fail', src: t.src, error });
    }
  }
  return r;
}

async function main() {
  let parsed;
  try { parsed = parseArgs({
    allowPositionals: true,
    options: {
      'max-width': { type: 'string', short: 'w', default: '1920' },
      crf: { type: 'string', default: '26' },
      audio: { type: 'boolean', default: false },
      'no-webm': { type: 'boolean', default: false },
      slug: { type: 'boolean', default: false },
      prefix: { type: 'string', short: 'p' },
      out: { type: 'string', short: 'o', default: 'optimized' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }); } catch (e) { console.error(`${e.message}\nRun optimize-media --help`); process.exit(1); }
  const { values: o, positionals } = parsed;
  if (o.help || !positionals.length) {
    console.error(`usage: optimize-media [--max-width N] [--crf N] [--audio] [--no-webm] [--slug] [--prefix name] [--out dir] <folders|files...>

video  → .mp4 (H.264) + .webm (VP9) + -poster.webp, muted unless --audio. Needs ffmpeg.
.svg   → svgo
Lottie → minified .json + .lottie
A folder's files go to <folder>/optimized/. Originals are never touched.`);
    process.exit(o.help ? 0 : 1);
  }
  const tty = process.stderr.isTTY;
  const r = await run(positionals, { maxWidth: o['max-width'], crf: o.crf, audio: o.audio, webm: !o['no-webm'], slug: o.slug, prefix: o.prefix, out: o.out },
    (l, err) => { if (tty) process.stderr.write('\r\x1b[K'); (err ? console.error : console.log)(l); },
    p => tty && process.stderr.write(`\r\x1b[K${path.basename(p.src)} · ${p.stage} ${p.pct}%`));
  if (!r.done && !r.failed) { console.error('no video, SVG or Lottie files found'); process.exit(1); }
  console.log(`${r.done} done${r.failed ? `, ${r.failed} failed` : ''}: ${kb(r.totalIn)} → ${kb(r.totalOut)} (-${Math.round(100 - r.totalOut / r.totalIn * 100)}%, smallest output per file)`);
  process.exit(r.failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
