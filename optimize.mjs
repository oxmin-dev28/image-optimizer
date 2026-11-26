#!/usr/bin/env node
// Local image optimizer. Inputs: folders, local files or URLs.
// node optimize.mjs [--format webp|avif|jpeg|png|keep] [--max-kb N] [--quality N] [--out dir] [--max-width N] [--sharpen] [--slug] [--prefix name] <folders|files|urls...>
// A folder's images go to <folder>/optimized/; files and URLs go to --out (default ./optimized).
import sharp from 'sharp';
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const FORMATS = ['webp', 'avif', 'jpeg', 'png', 'keep'];
const IMG = /\.(png|jpe?g|webp|avif|tiff?)$/i;
const MIN_Q = 30; // ponytail: below this artifacts are obvious; if still over --max-kb, use --max-width
const JOBS = 4; // ponytail: 4 parallel = libuv's default thread pool; raise UV_THREADPOOL_SIZE + this if CPU sits idle
const isUrl = s => /^https?:/.test(s);
const kb = n => (n / 1024).toFixed(0) + 'KB';

// "Hero Image@2x" → "hero-image". Figma hash names and non-latin names become "image" (duplicates get -2, -3…).
export const slugify = s => {
  if (/^[a-f0-9]{20,}$/i.test(s)) return 'image';
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[@_\s-]*[1-4]x$/i, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
};

// opts: { sharpen, maxWidth }
export async function encode(buf, format, quality, { sharpen = false, maxWidth } = {}) {
  let img = sharp(buf, { animated: false }).rotate(); // rotate() applies EXIF orientation
  if (maxWidth) img = img.resize({ width: maxWidth, withoutEnlargement: true }); // never upscales
  if (sharpen) img = img.sharpen({ sigma: 0.8 }); // ponytail: fixed mild strength; expose a value if 0.8 proves too weak/strong
  if (format === 'jpeg') img = img.flatten({ background: '#fff' }); // jpeg has no alpha
  if (format === 'png') return img.png({ palette: true, quality, effort: 10, compressionLevel: 9 }).toBuffer(); // pngquant-style, like TinyPNG
  if (format === 'jpeg') return img.jpeg({ quality, mozjpeg: true }).toBuffer();
  if (format === 'avif') return img.avif({ quality, effort: 6 }).toBuffer();
  return img.webp({ quality, effort: 6, smartSubsample: true }).toBuffer();
}

// Highest quality that fits under maxBytes (binary search, ~5 encodes).
export async function fit(buf, format, maxQ, maxBytes, opts = {}) {
  let best = null;
  let lo = MIN_Q, hi = maxQ;
  while (lo <= hi) {
    const q = (lo + hi) >> 1;
    const out = await encode(buf, format, q, opts);
    if (out.length <= maxBytes) { best = { out, q }; lo = q + 1; } else hi = q - 1;
  }
  if (best) return { ...best, fits: true };
  return { out: await encode(buf, format, MIN_Q, opts), q: MIN_Q, fits: false };
}

async function load(src) {
  if (!isUrl(src)) return readFile(src);
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Expand folders (top level only) and give every input a unique output name.
// rename: { slug, prefix } — a prefix implies slug.
export async function plan(inputs, format, out = 'optimized', rename = {}) {
  const prefix = rename.prefix ? slugify(rename.prefix) : '';
  const clean = rename.slug || !!prefix;
  const tasks = [], used = new Set();
  for (const input of inputs) {
    const isDir = !isUrl(input) && (await stat(input).catch(() => null))?.isDirectory();
    const files = isDir ? (await readdir(input)).filter(f => IMG.test(f)).sort().map(f => path.join(input, f)) : [input];
    const dir = isDir ? path.join(input, 'optimized') : out;
    for (const src of files) {
      const raw = path.parse(isUrl(src) ? new URL(src).pathname : src).name || 'image';
      const base = clean ? [prefix, slugify(raw)].filter(Boolean).join('-') : raw;
      const tail = format === 'keep' ? path.extname(src).toLowerCase() : ''; // keep: a.png + a.jpg don't clash
      let name = base;
      for (let n = 2; used.has(dir + name + tail); n++) name = `${base}-${n}`;
      used.add(dir + name + tail);
      tasks.push({ src, dir, name });
    }
  }
  return tasks;
}

// o: { format, quality, maxKb, maxWidth, sharpen }. log(line, isError, info) per image; info is for the UI.
export async function run(tasks, o, log = (l, err) => (err ? console.error : console.log)(l)) {
  const quality = Number(o.quality) || 80;
  const maxBytes = Number(o.maxKb) > 0 ? Number(o.maxKb) * 1024 : null;
  const opts = { sharpen: !!o.sharpen, maxWidth: Number(o.maxWidth) > 0 ? Number(o.maxWidth) : undefined };
  const r = { totalIn: 0, totalOut: 0, done: 0, failed: 0 };
  for (const dir of new Set(tasks.map(t => t.dir))) await mkdir(dir, { recursive: true });

  const queue = [...tasks];
  const worker = async () => { for (let t; (t = queue.shift()); ) {
    try {
      const buf = await load(t.src);
      const meta = await sharp(buf).metadata();
      const inFmt = meta.format === 'jpg' ? 'jpeg' : meta.format;
      const format = o.format === 'keep' ? inFmt : o.format;
      if (!['webp', 'avif', 'jpeg', 'png'].includes(format)) throw new Error(`unsupported input ${meta.format}`);

      let { out, q, fits } = maxBytes ? await fit(buf, format, quality, maxBytes, opts) : { out: await encode(buf, format, quality, opts), q: quality, fits: true };
      const resized = opts.maxWidth && meta.width > opts.maxWidth;
      if (!opts.sharpen && !resized && format === inFmt && out.length >= buf.length) out = buf, q = 'orig'; // never make it bigger
      const om = resized ? await sharp(out).metadata() : meta;
      const dims = `${meta.width}x${meta.height}` + (resized ? `→${om.width}x${om.height}` : '');
      const pct = Math.round(100 - out.length / buf.length * 100);

      const file = path.join(t.dir, `${t.name}.${format === 'jpeg' ? 'jpg' : format}`);
      await writeFile(file, out);
      r.totalIn += buf.length; r.totalOut += out.length; r.done++;
      log(`${file}\t${kb(buf.length)} → ${kb(out.length)} (-${pct}%, q${q}, ${dims})${fits ? '' : `\tOVER ${o.maxKb}KB at quality 30 — try a smaller --max-width or a bigger --max-kb`}`,
        false, { type: 'file', src: t.src, file, inBytes: buf.length, outBytes: out.length, pct, q, dims, over: !fits });
    } catch (e) {
      r.failed++;
      log(`FAIL ${t.src}: ${e.message}`, true, { type: 'fail', src: t.src, error: e.message });
    }
  } };
  await Promise.all(Array.from({ length: JOBS }, worker));
  return r;
}

export const summary = r => `${r.done} done${r.failed ? `, ${r.failed} failed` : ''}` +
  (r.totalIn ? `: ${kb(r.totalIn)} → ${kb(r.totalOut)} (-${Math.round(100 - r.totalOut / r.totalIn * 100)}%)` : '');

async function main() {
  let parsed;
  try { parsed = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: 'string', short: 'f', default: 'webp' },
      'max-kb': { type: 'string', short: 'm' },
      quality: { type: 'string', short: 'q', default: '80' },
      'max-width': { type: 'string', short: 'w' },
      out: { type: 'string', short: 'o', default: 'optimized' },
      sharpen: { type: 'boolean', short: 's', default: false },
      slug: { type: 'boolean', default: false },
      prefix: { type: 'string', short: 'p' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }); } catch (e) { console.error(`${e.message}\nRun optimize-images --help`); process.exit(1); }
  const { values: o, positionals } = parsed;
  if (o.help || !positionals.length || !FORMATS.includes(o.format)) {
    console.error(`usage: optimize-images [--format ${FORMATS.join('|')}] [--max-kb N] [--max-width N] [--quality 1-100]
                       [--slug] [--prefix name] [--sharpen] [--out dir] <folders|files|urls...>

A folder's images go to <folder>/optimized/. Originals are never touched.
Docs: https://github.com/oxmin-dev28/image-optimizer`);
    process.exit(o.help ? 0 : 1);
  }
  const tasks = await plan(positionals, o.format, o.out, { slug: o.slug, prefix: o.prefix });
  if (!tasks.length) { console.error('no images found'); process.exit(1); }
  const r = await run(tasks, { format: o.format, quality: o.quality, maxKb: o['max-kb'], maxWidth: o['max-width'], sharpen: o.sharpen });
  console.log(summary(r));
  process.exit(r.failed ? 1 : 0);
}

// Run main() only when executed directly (also via an npx/npm bin symlink), not when imported.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
