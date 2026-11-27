<div align="center">

# Image Optimizer

**Pick a folder, set a size budget, get web-ready assets. Locally, in seconds.**

Compress, resize and rename whole folders of images, video, SVG and Lottie.
No uploads, no quota, no account. Originals are never touched.

![Node](https://img.shields.io/badge/node-%E2%89%A518.17-3c873a?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-d7ff3d?style=flat-square&labelColor=0b0b0a)
![Runs locally](https://img.shields.io/badge/runs-100%25%20local-0b0b0a?style=flat-square)

<img src="docs/ui.png" alt="Image Optimizer interface: settings with Images, Video and SVG · Lottie tabs on the left; 97% saved and a list of optimized images, a video, SVGs and a Lottie file on the right" width="100%">

**106.2 MB → 3.0 MB. Five 2x images, a 4K video, two SVGs and a Lottie file, in 21 seconds.**

</div>

---

## Why

Design exports are heavy. A full-width hero exported from Figma at 2x is 5760 px wide and often 15–20 MB as PNG. Shipping it as is kills LCP. Fixing it by hand eats your afternoon.

The usual options all have a catch:

| | Catch |
|---|---|
| TinyPNG and other online compressors | Monthly limits. Client images, often under NDA, get uploaded to someone else's server. |
| Photoshop / Squoosh | One image at a time. |
| Webflow's built-in conversion | Replaces the asset in place. The original is gone. |

Image Optimizer runs the same encoders those tools use (libwebp, mozjpeg, libimagequant, AVIF) on your own machine, on a whole folder at once, and hits the size limit you set.

## Features

- **Size budget.** Set a max size in KB. Each image gets the highest quality that still fits.
- **Max width.** Caps width without ever upscaling. Usually saves more than lowering quality does.
- **Five output modes.** WebP (default), AVIF, JPEG, PNG, or keep each file's format.
- **Clean names.** `Hero Image@2x.png` becomes `acme-hero-image.webp`. Optional project prefix, live preview before you run.
- **Video, SVG and Lottie too.** Video becomes MP4 + WebM + a poster, SVG goes through svgo, Lottie is minified and packed as `.lottie`. Same folder, same button.
- **Before / after compare.** Click any result to drag a slider between the original and the output, at fit size or 100 %. Works for images, SVG, playing video and playing Lottie.
- **Never bigger.** In "keep" mode, a file that can't get smaller is copied as is.
- **Fast.** Four images in parallel. About 0.5 s per 1080p image.
- **Two interfaces.** A browser UI for people, a CLI for scripts and AI agents.
- **Private by design.** The server binds to `127.0.0.1` only. Nothing leaves your machine.

## Quick start

You need [Node.js](https://nodejs.org) 18.17 or newer. Video also needs [ffmpeg](https://ffmpeg.org) in your PATH (`brew install ffmpeg` or `winget install ffmpeg`); everything else works without it.

**Open the UI** (no install, runs straight from GitHub):

```bash
npx github:oxmin-dev28/image-optimizer
```

The page opens in your browser at `http://127.0.0.1:4747`. Stop it with `Ctrl+C` in the terminal.

**Or install it once and keep it:**

```bash
git clone https://github.com/oxmin-dev28/image-optimizer.git
cd image-optimizer
npm install
npm start
```

## Using the UI

1. **Choose a folder.** A native folder dialog opens. Images (PNG, JPG, WebP, AVIF, TIFF), video (MP4, MOV, M4V, WebM), SVG and Lottie JSON at the top level of that folder are picked up.
2. **Check the settings.** One tab per file type, each showing how many such files the folder has:
   - **Images.** Format (WebP is the right default), max size in KB, max width in px, quality, optional sharpening.
   - **Video.** Sharp, Balanced or Small, max width (1920 unless you change it), whether to make a WebM copy, whether to keep audio.
   - **SVG · Lottie.** Nothing to set.
3. **Clean up names** (optional). Add a project prefix and check the preview of the new names.
4. **Optimize.** One run handles every type. Results stream in with thumbnails and per-file savings; video shows live encoding progress. Files land in `<your folder>/optimized/`.

Click any file name to compare it with the original. Video and Lottie play on both sides of the slider:

<img src="docs/compare.png" alt="Before and after compare dialog with a draggable slider between the original 21.4 MB PNG and the optimized 496 KB WebP" width="100%">

Settings are remembered between sessions. The page works on any screen size and follows your system's light or dark theme.

<details>
<summary><b>Mobile and light theme</b></summary>
<br>
<img src="docs/mobile.png" alt="The interface on a phone-sized screen in light theme, with the Video tab open" width="320">
</details>

## Using the CLI

```bash
npx -p github:oxmin-dev28/image-optimizer optimize-images [options] <folders | files | urls...>
```

Inside a cloned repo, `node optimize.mjs` does the same.

```bash
# A whole folder → ~/Desktop/hero-images/optimized/
optimize-images ~/Desktop/hero-images

# Full-width section images: cap width, keep each under 300 KB
optimize-images --max-width 2560 --max-kb 300 ./exports

# Rename for a project while you're at it
optimize-images --prefix acme ./exports

# Specific files, AVIF, custom output folder
optimize-images -f avif -o ./dist hero.png team.jpg

# Straight from URLs (for example a Figma export link)
optimize-images "https://example.com/photo.png"
```

Sample output:

```
optimized/acme-hero-mountains.webp   17615KB → 396KB (-98%, q80, 3840x2400→1920x1200)
optimized/acme-team-offsite.webp      2960KB → 495KB (-83%, q71, 3840x2400→1920x1200)
8 done: 105405KB → 2804KB (-97%)
```

| Option | Short | Default | What it does |
|---|---|---|---|
| `--format` | `-f` | `webp` | `webp`, `avif`, `jpeg`, `png` or `keep` |
| `--max-kb` | `-m` | none | Size budget per image. Finds the highest quality ≥ 30 that fits. |
| `--max-width` | `-w` | none | Max width in px. Never upscales. |
| `--quality` | `-q` | `80` | Fixed quality, or the upper bound when `--max-kb` is set |
| `--prefix` | `-p` | none | Prefix plus clean names: `acme-hero-image.webp` |
| `--slug` | | off | Clean names without a prefix: `hero-image.webp` |
| `--sharpen` | `-s` | off | Mild sharpening against softness after downscaling |
| `--out` | `-o` | `./optimized` | Output folder for files and URLs. A folder input always goes to `<folder>/optimized/`. |
| `--help` | `-h` | | Show usage |

The exit code is `1` if any image failed, so it works in scripts and CI.

## Video, SVG and Lottie

The same idea for the rest of a page's weight. The UI picks these files up from the same folder automatically, with video quality, WebM and audio switches, live encoding progress, and the same before / after compare: two synced videos, two SVGs or two playing Lottie animations. The CLI is a separate command.

```bash
npx -p github:oxmin-dev28/image-optimizer optimize-media [options] <folders | files...>
```

| Input | Output | Notes |
|---|---|---|
| `.mp4` `.mov` `.m4v` `.webm` | `name.mp4` (H.264) + `name.webm` (VP9) + `name-poster.webp` | Capped at 1920 px wide, muted, `faststart` so it plays before it finishes loading. Needs [ffmpeg](https://ffmpeg.org) in your PATH. |
| `.svg` | `name.svg` | [svgo](https://svgo.dev) defaults. `viewBox` and `<title>` are kept. |
| Lottie `.json` | `name.json` + `name.lottie` | Numbers rounded to 3 decimals and minified, then packed as dotLottie. Other `.json` files are ignored. |

```bash
# Everything in a folder → <folder>/optimized/
optimize-media --prefix acme ./exports

# A background video at 1280 px, stronger compression, MP4 only
optimize-media --max-width 1280 --crf 30 --no-webm hero.mov
```

Sample output, a 15 s 4K hero loop:

```
hero.mp4   3911KB → hero.mp4 1119KB, hero.webm 1072KB, hero-poster.webp 103KB (-73%)
```

| Option | Default | What it does |
|---|---|---|
| `--max-width`, `-w` | `1920` | Max video width in px. Never upscales. |
| `--crf` | `26` | Video quality: lower is better and bigger. 23–30 is the useful range. |
| `--audio` | off | Keep the audio track. Background videos don't need one. |
| `--no-webm` | off | Skip the WebM. VP9 is the slow half of the job. |
| `--prefix`, `-p` / `--slug` | none | Clean names, same as for images |
| `--out`, `-o` | `./optimized` | Output folder for single files |

In Webflow's Background Video element, upload the `.mp4`. For a custom `<video>` embed, list the `.webm` source first and set the poster.

## Use cases

### Figma → Webflow (or any site builder)
Export at 2x, point the tool at the export folder, use **WebP · 500 KB · 2560 px · prefix = project name**. Upload the `optimized/` folder. Names are already clean and consistent for the asset library and the CMS.

### Client sent 40 photos straight from a phone
12 MP JPEGs, 4–8 MB each, names like `IMG_4821.JPG`. Use **WebP · 1920 px · 300 KB · prefix = page name**. Done in under a minute, and nothing went through a third-party service.

### Fixing a Lighthouse "Properly size images" warning
Download the flagged images, run them with a strict budget such as **200 KB · 1920 px**, replace them on the site. The size budget does the guessing for you.

### Grainy or film-look photography
Grain is noise, and noise is the first thing an encoder throws away. At quality 80 the picture comes out visibly smoother. Use **quality 90 · max width 2560**: on a 3840 px film photo that's 720 KB instead of 1.1 MB at full width, with the grain intact. Check it in the compare view at 100 %.

### Logos, UI screenshots, flat illustrations
Use **PNG**. It's palette-quantized like TinyPNG, so it stays sharp with transparency and usually ends up 60–80 % smaller.

### Projects under NDA
The whole point: images never leave your laptop. No upload, no third-party retention policy to explain to a client.

### Background video for a hero
A 15 s 4K loop from the designer is 4 MB at best and often 40. Drop it in the folder: you get a 1920 px MP4 and WebM at about a quarter of the size, muted, plus a poster image to show while it loads.

### SVG and Lottie straight from Figma or After Effects
Exports carry editor metadata and ten-digit coordinates. The same run strips them: 30–40 % off a typical illustration SVG, about 45 % off a Lottie file as `.lottie`.

### AI agents and automation
The CLI is plain arguments in, one line per image out, and a non-zero exit code on failure. Claude, Cursor or a CI job can call it directly.

## Recommended settings

| Content | Format | Max width | Max size |
|---|---|---|---|
| Full-width hero or section background | WebP | 2560 | 300–500 KB |
| Content image, card, blog cover | WebP | 1600–1920 | 150–250 KB |
| Thumbnail or avatar | WebP | 800 | 50–100 KB |
| Logo, icon, UI screenshot | PNG | as is | none |
| Smallest possible, modern browsers only | AVIF | as needed | as needed |

If a file reports **over the size limit even at quality 30**, the limit is too tight for that width. Lower the max width or raise the budget.

## How it works

- Built on [sharp](https://sharp.pixelplumbing.com), which wraps the libvips C library. It's the same family of encoders as TinyPNG and Squoosh: libwebp, mozjpeg, libimagequant for PNG, and AVIF.
- **Size budget:** a binary search over quality, from 30 up to your quality setting, about 5 encodes per image. It keeps the highest quality that fits.
- **Pipeline per image:** EXIF orientation fix → optional resize → optional sharpen → encode → write.
- **Parallel:** 4 images at a time, which matches Node's default thread pool.
- **Video** goes through your local ffmpeg: H.264 (`-preset slow`, `faststart`) and VP9, constant quality instead of a bitrate. **SVG** goes through [svgo](https://svgo.dev). **Lottie** numbers are rounded to 3 decimals, and the result is zipped into a `.lottie` container.
- **The UI** is a tiny local server (Node's built-in `http`, no frameworks) plus one HTML page with no build step and no external requests.

**Benchmarks** on a 12-core Mac:

| Job | Time |
|---|---|
| 8 photos, 3840 × 2400 PNG, 102.9 MB total → WebP, 1920 px, 500 KB budget | 6.8 s |
| 100 images, 1920 × 1080 → WebP, 200 KB budget | 47 s |
| One 2880 × 1600 image → AVIF with a budget | ~18 s (AVIF is slow and uses all cores) |
| One 15 s 4K video → 1920 px MP4 + WebM + poster | ~8 s |

## Privacy and security

- The server listens on `127.0.0.1` only. Nothing on your network can reach it.
- Each launch generates a random token. Other websites open in your browser can't call the local API.
- Requests with a foreign `Host` header are rejected, which blocks DNS rebinding.
- The preview endpoint only serves files from the folder you picked and its `optimized/` subfolder, with a sandbox policy so an SVG can't run scripts.
- "Open folder" can only open a folder named `optimized`.

## Limitations

- Only the top level of a folder is processed. Subfolders are skipped.
- The native folder dialog works on macOS and Windows. On Linux, use the CLI.
- Browsers can't display TIFF, so TIFF sources have no compare view. They still get optimized. The same goes for video codecs your browser can't play, such as ProRes `.mov`: the compare shows only the optimized side.
- Video has no size budget yet, only `--crf`. Images embedded inside a Lottie file are not recompressed.
- No AI upscaling. If a source is too small, ask for a bigger one.
- Port `4747` is used so your settings persist. If it's busy, a random port is used and settings won't carry over for that session.

## Development

```bash
npm install
npm test      # size budget, max width, naming, media
npm start     # UI
```

The project is four files: `optimize.mjs` (image engine and CLI), `media.mjs` (video, SVG and Lottie CLI), `ui.mjs` (local server) and `page.html` (the interface). Dependencies: sharp, svgo and lottie-web (only for Lottie previews in the UI).

## License

[MIT](LICENSE). Demo photos in the screenshots are from [Unsplash](https://unsplash.com) via [Lorem Picsum](https://picsum.photos).

<div align="center">
<br>
Built by <b>Vlad Lypystii</b>
</div>
