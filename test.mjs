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
