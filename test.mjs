// node test.mjs — fails if --max-kb fitting breaks
import sharp from 'sharp';
import assert from 'node:assert';
import { fit } from './optimize.mjs';

const raw = Buffer.alloc(800 * 600 * 3).map(() => Math.random() * 255); // noise = hard to compress
const png = await sharp(raw, { raw: { width: 800, height: 600, channels: 3 } }).png().toBuffer();

for (const fmt of ['webp', 'jpeg', 'avif']) {
  const r = await fit(png, fmt, 90, 300 * 1024);
  assert(r.fits && r.out.length <= 300 * 1024, `${fmt} over limit`);
  console.log(fmt, 'ok', (r.out.length / 1024).toFixed(0) + 'KB', 'q' + r.q);
}
const tiny = await fit(png, 'webp', 90, 1024);
assert(!tiny.fits, 'impossible limit must report fits=false');
console.log('all ok');

import { slugify } from './optimize.mjs';
assert.equal(slugify('Hero Image@2x'), 'hero-image');
assert.equal(slugify('Café_Banner 2x'), 'cafe-banner');
assert.equal(slugify('a3f9c2e81b7d4f6a9c0e2b5d'), 'image');
assert.equal(slugify('Фото'), 'image');
console.log('slugify ok');

import { encode } from './optimize.mjs';
const w = (b) => sharp(b).metadata().then(m => m.width);
assert.equal(await w(await encode(png, 'webp', 80, { maxWidth: 400 })), 400);
assert.equal(await w(await encode(png, 'webp', 80, { maxWidth: 4000 })), 800, 'must never upscale');
console.log('max-width ok');

// media.mjs: SVG, Lottie, dotLottie zip, video
import { optimizeSvg, minifyLottie, isLottie, dotLottie, run as runMedia } from './media.mjs';
import { inflateRawSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const svg = '<?xml version="1.0"?><!-- figma --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Logo</title><g><rect x="0.0000" y="0.0000" width="10.000" height="10.000" fill="#ff0000"/></g></svg>';
const sv = optimizeSvg(svg);
assert(sv.length < svg.length && sv.includes('viewBox') && sv.includes('<title>'), 'svg must shrink and keep viewBox + title');

const lot = { v: '5.7', fr: 30, ip: 0, op: 60, w: 100, h: 100, layers: [{ ks: { p: { k: [50.123456789, 49.987654321] } } }] };
assert(isLottie(lot) && !isLottie({ name: 'package' }));
const lmin = minifyLottie(lot);
assert.deepEqual(JSON.parse(lmin).layers[0].ks.p.k, [50.123, 49.988]);
const z = dotLottie(lmin, 'anim'); // read the first zip entry back by hand
assert.equal(z.readUInt32LE(0), 0x04034b50);
const nameLen = z.readUInt16LE(26), size = z.readUInt32LE(18);
assert.equal(z.subarray(30, 30 + nameLen).toString(), 'manifest.json');
assert.equal(JSON.parse(inflateRawSync(z.subarray(30 + nameLen, 30 + nameLen + size))).animations[0].id, 'anim');
console.log('svg + lottie ok');

const dir = mkdtempSync(path.join(tmpdir(), 'media-'));
writeFileSync(path.join(dir, 'Logo Mark.svg'), svg);
writeFileSync(path.join(dir, 'spinner.json'), JSON.stringify(lot, null, 2));
writeFileSync(path.join(dir, 'package.json'), '{"name":"x"}'); // must be ignored
let hasFf = true;
try { execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=2560x1440:rate=30', '-c:v', 'libx264', '-crf', '10', path.join(dir, 'Hero Loop.mov')]); } catch { hasFf = false; }
const mr = await runMedia([dir], { prefix: 'acme' }, () => {});
assert.equal(mr.failed, 0);
assert.equal(mr.done, hasFf ? 3 : 2);
const o = f => statSync(path.join(dir, 'optimized', f)).size;
assert(o('acme-logo-mark.svg') > 0 && o('acme-spinner.json') > 0 && o('acme-spinner.lottie') > 0);
if (hasFf) {
  assert(o('acme-hero-loop.mp4') > 0 && o('acme-hero-loop.webm') > 0 && o('acme-hero-loop-poster.webp') > 0);
  const w = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width', '-of', 'csv=p=0', path.join(dir, 'optimized', 'acme-hero-loop.mp4')]).toString().trim();
  assert.equal(w, '1920', 'video capped at max width');
  assert((await sharp(readFileSync(path.join(dir, 'optimized', 'acme-hero-loop-poster.webp'))).metadata()).width === 1920);
  try { execFileSync('unzip', ['-tq', path.join(dir, 'optimized', 'acme-spinner.lottie')]); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
console.log(hasFf ? 'media ok' : 'media ok (video skipped: no ffmpeg)');
