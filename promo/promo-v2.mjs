// Headless 3D motion-design promo v2 for Kestrel Inspector v0.2.1
// 1920x1080 @ 60fps, 15 bars (28.125s) @ 128 BPM, rail tool selection, spotlight highlights, 2x spring zooms, CSS 3D tilt.
// Run: systemd-run --user --scope --slice=ai-tasks.slice -- node promo/promo-v2.mjs

import { chromium } from 'playwright';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = join(import.meta.dirname, '..');
const WORK = join(import.meta.dirname, 'work-v2');
const OUT = join(import.meta.dirname, 'out');
const EXT = join(WORK, 'ext');
const FRAMES = join(WORK, 'frames');

const VW = 1600, VH = 900, DSF = 1.5; // 2400x1350 capture — crisp even at 2.15x zoom
const OW = 1920, OH = 1080, FPS = 60;
const BPM = 128;
const BAR_S = (60 / BPM) * 4; // 1.875s
const TOTAL_S = 15 * BAR_S;   // 28.125s
const TOTAL_FRAMES = Math.round(TOTAL_S * FPS); // 1688 frames

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 0. Local HTTP Server for Demo Site ----------

function startDemoServer() {
  const html = readFileSync(join(import.meta.dirname, 'demo-site.html'));
  const font = readFileSync(join(ROOT, 'assets', 'fonts', 'Unbounded.ttf'));
  const server = createServer((req, res) => {
    if (req.url === '/Unbounded.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf', 'Cache-Control': 'no-store' });
      res.end(font);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

// ---------- 1. Prepare Chromium recording copy of extension ----------

async function prepareExtension(browser) {
  if (!existsSync(join(ROOT, 'dist', 'firefox', 'manifest.json'))) {
    throw new Error('dist/firefox missing — run `npm run build` first');
  }
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  mkdirSync(OUT, { recursive: true });
  cpSync(join(ROOT, 'dist', 'firefox'), EXT, { recursive: true });

  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const svg = readFileSync(join(ROOT, 'assets', 'icons', 'logo.svg'), 'utf8');
  for (const size of [16, 48, 128]) {
    await page.setContent(`<body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
    await page.locator('svg').screenshot({ path: join(EXT, 'icons', `logo-${size}.png`), omitBackground: true });
  }
  await page.close();

  const mf = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
  mf.icons = { 16: 'icons/logo-16.png', 48: 'icons/logo-48.png', 128: 'icons/logo-128.png' };
  mf.action.default_icon = mf.icons;
  mf.host_permissions = ['<all_urls>'];
  delete mf.browser_specific_settings;
  mf.background = { service_worker: 'js/background.js' };
  mf.web_accessible_resources = [{ resources: ['fonts/*'], matches: ['<all_urls>'], use_dynamic_url: true }];
  writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(mf, null, 2));

  const panelJs = join(EXT, 'js', 'content', 'panel.js');
  writeFileSync(panelJs, readFileSync(panelJs, 'utf8').replace("mode: 'closed'", "mode: 'open'"));

  // Pin all 6 showcase tools on the narrow rail in the recording copy only
  const storeJs = join(EXT, 'js', 'content', 'store.js');
  const storeSrc = readFileSync(storeJs, 'utf8');
  const oldFavs = "favs: ['css', 'pipette', 'ruler', 'fonts', 'shot', 'images', 'device', 'cookies'],";
  const newFavs = "favs: ['css', 'pipette', 'ruler', 'tokens', 'outline', 'device', 'fonts', 'shot'],";
  if (!storeSrc.includes(oldFavs)) {
    throw new Error('Could not patch favs in store.js');
  }
  writeFileSync(storeJs, storeSrc.replace(oldFavs, newFavs));
}

// ---------- 2. Record 6 fast scenes with real rail tool selection ----------

const log = { start: 0, mouse: [], clicks: [], cam: [], highlights: [], scenes: [] };
let mouse = { x: VW * 0.55, y: VH * 0.45 };
const now = () => Date.now() - log.start;

function cam(z, cx = VW / 2, cy = VH / 2, dur = 420) {
  log.cam.push({ t: now(), z, cx, cy, dur });
}

function highlight(rect, dur = 900) {
  if (!rect) return;
  log.highlights.push({ t: now(), dur, x: rect.x, y: rect.y, w: rect.width, h: rect.height });
}

async function moveTo(page, x, y, ms = 360) {
  const from = { ...mouse };
  const steps = Math.max(8, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    mouse = { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e };
    await page.mouse.move(mouse.x, mouse.y);
    log.mouse.push({ t: now(), x: mouse.x, y: mouse.y });
    await sleep(16);
  }
}

async function click(page) {
  log.clicks.push({ t: now(), x: mouse.x, y: mouse.y });
  await page.mouse.down();
  await sleep(45);
  await page.mouse.up();
}

async function drag(page, x, y, ms = 520) {
  log.clicks.push({ t: now(), x: mouse.x, y: mouse.y });
  await page.mouse.down();
  await moveTo(page, x, y, ms);
  await page.mouse.up();
}

const panel = (page) => page.locator('inspector-panel');
const railButton = (page, label) => panel(page).locator(`.rail button[aria-label="${label}"]`);

async function centerOf(locator) {
  const el = locator.first();
  await el.scrollIntoViewIfNeeded().catch(() => {});
  const b = await el.boundingBox();
  if (!b) throw new Error('element not found');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, b };
}

async function clickEl(page, locator, ms = 360, spotDur = 650) {
  const c = await centerOf(locator);
  highlight(c.b, spotDur);
  await moveTo(page, c.x, c.y, ms);
  await sleep(60);
  await click(page);
  return c;
}

async function clickRailTool(page, label, zoomBefore = 1.50) {
  const c = await centerOf(railButton(page, label));
  cam(zoomBefore, VW - 180, Math.min(VH - 220, Math.max(220, c.y)), 340);
  highlight(c.b, 850);
  await moveTo(page, c.x, c.y, 340);
  await sleep(60);
  await click(page);
  await sleep(140);
  return c;
}

async function record() {
  const { server, url } = await startDemoServer();
  const prep = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true });
  await prepareExtension(prep);
  await prep.close();

  const ctx = await chromium.launchPersistentContext(join(WORK, 'profile'), {
    executablePath: '/usr/bin/chromium',
    headless: true,
    viewport: { width: VW, height: VH },
    deviceScaleFactor: DSF,
    locale: 'en-US',
    colorScheme: 'dark',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--lang=en-US'],
  });
  let sw = ctx.serviceWorkers()[0];
  if (!sw) sw = await ctx.waitForEvent('serviceworker');

  const page = ctx.pages()[0] ?? await ctx.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.bringToFront();
  await page.evaluate(() => document.fonts.ready);

  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  console.log('demo-site body bg:', bodyBg);

  // Open Kestrel panel before recording starts so Bar 0 has live UI immediately
  await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await togglePanel(tab.id);
  });
  await sleep(420);

  const cdp = await ctx.newCDPSession(page);
  let frameNo = 0;
  const frames = [];
  const pendingWrites = [];

  cdp.on('Page.screencastFrame', (f) => {
    const t = now();
    const idx = frameNo++;
    const file = join(FRAMES, `${String(idx).padStart(6, '0')}.jpg`);
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    frames.push({ t, file });
    pendingWrites.push(writeFile(file, Buffer.from(f.data, 'base64')));
  });

  log.start = Date.now();
  await page.mouse.move(mouse.x, mouse.y);
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 88,
    maxWidth: Math.round(VW * DSF),
    maxHeight: Math.round(VH * DSF),
    everyNthFrame: 1,
  });

  const h1 = page.locator('h1').first();
  const hc = await centerOf(h1);
  const cta = page.locator('#hero-cta');
  const cc = await centerOf(cta);
  const card1 = page.locator('.card').first();
  const c1 = await centerOf(card1);

  const runScene = async (meta, outBars, initCam, fn) => {
    const startT = now();
    log.cam.push({ t: startT, ...initCam, dur: 1 });
    await fn();
    const endT = now();
    log.scenes.push({ ...meta, outBars, startT, endT, initCam });
  };

  try {
    // Scene 1 (2 bars = 3.750s): CSS Inspector — click rail, hover hero & card, 1.95x zoom onto Box Model
    await runScene(
      { id: 'css', num: '01', title: 'CSS Inspector', subtitle: 'Box model & live styles', accent: '#6c8cff' },
      2,
      { z: 1.0, cx: VW / 2, cy: VH / 2 },
      async () => {
        await clickRailTool(page, 'CSS Inspector', 1.50);
        cam(1.15, VW * 0.42, VH * 0.45, 360);
        await moveTo(page, hc.x - 40, hc.y, 420);
        await sleep(160);
        await moveTo(page, c1.x, c1.y, 420);
        await click(page);
        await sleep(180);
        const winBox = await panel(page).locator('.win').first().boundingBox();
        if (winBox) highlight({ x: winBox.x + 12, y: winBox.y + 52, width: winBox.width - 24, height: 220 }, 1350);
        cam(1.95, VW - 260, 220, 420);
        await sleep(1250);
      },
    );

    // Scene 2 (2 bars = 3.750s): Color Picker — click rail, 2.15x zoom on pixel loupe over cyan CTA, 1.85x pan to picked WCAG card
    await runScene(
      { id: 'color', num: '02', title: 'Color Picker', subtitle: 'Pixel loupe & WCAG contrast', accent: '#38bdf8' },
      2,
      { z: 1.35, cx: VW - 240, cy: 260 },
      async () => {
        await clickRailTool(page, 'Color Picker', 1.55);
        cam(2.15, cc.x + 30, cc.y, 440);
        await moveTo(page, cc.x, cc.y, 580);
        await sleep(220);
        await click(page);
        await sleep(220);
        const winBox = await panel(page).locator('.win').first().boundingBox();
        if (winBox) highlight({ x: winBox.x + 12, y: winBox.y + 88, width: winBox.width - 24, height: 245 }, 1150);
        cam(1.85, VW - 260, 285, 420);
        await sleep(1050);
      },
    );

    // Scene 3 (2 bars = 3.750s): Smart Ruler — click rail, toggle snap, 1.85x zoom following <h1> drag + vertical gap
    await runScene(
      { id: 'ruler', num: '03', title: 'Smart Ruler', subtitle: 'Snap-to-edge measurements', accent: '#a78bfa' },
      2,
      { z: 1.35, cx: VW - 240, cy: 280 },
      async () => {
        await clickRailTool(page, 'Ruler', 1.55);
        await clickEl(page, panel(page).locator('.win .switch').first(), 300, 600);
        const r1 = await h1.boundingBox();
        cam(1.85, r1.x + r1.width * 0.5, r1.y + r1.height * 0.65, 380);
        await moveTo(page, r1.x - 4, r1.y + r1.height * 0.45, 340);
        await drag(page, r1.x + r1.width + 4, r1.y + r1.height * 0.45, 500);
        await sleep(120);
        await clickEl(page, panel(page).locator('.win button', { hasText: 'Add measure' }), 320, 500);
        cam(1.85, cc.x + 60, r1.y + r1.height + 55, 340);
        await moveTo(page, cc.x, r1.y + r1.height + 4, 300);
        await drag(page, cc.x, cc.b.y - 2, 420);
        await sleep(260);
      },
    );

    // Scene 4 (2 bars = 3.750s): Design System — click rail, 1.95x zoom + spotlight on semantic palette, smooth scroll + pan to export bar
    await runScene(
      { id: 'tokens', num: '04', title: 'Design System', subtitle: 'Palette, fonts & Tailwind export', accent: '#f472b6' },
      2,
      { z: 1.35, cx: VW - 240, cy: 320 },
      async () => {
        await clickRailTool(page, 'Design System', 1.55);
        await sleep(220);
        const winBox = await panel(page).locator('.win').first().boundingBox();
        if (winBox) highlight({ x: winBox.x + 12, y: winBox.y + 48, width: winBox.width - 24, height: 185 }, 1100);
        cam(1.95, VW - 260, 210, 400);
        await sleep(950);
        await panel(page).locator('.win .wbody').first().evaluate((el) => el.scrollBy({ top: 300, behavior: 'smooth' })).catch(() => {});
        if (winBox) highlight({ x: winBox.x + 12, y: winBox.y + 390, width: winBox.width - 24, height: 130 }, 1300);
        cam(1.90, VW - 260, 495, 450);
        await sleep(1250);
      },
    );

    // Scene 5 (2 bars = 3.750s): Outlines & Grids — click rail, 1.85x zoom on Flex/Grid switches, then cinematic pull-back to 1.0x X-Ray
    await runScene(
      { id: 'outline', num: '05', title: 'Outlines & Grids', subtitle: 'Flex, Grid & layout X-Ray', accent: '#34d399' },
      2,
      { z: 1.35, cx: VW - 240, cy: 360 },
      async () => {
        await clickRailTool(page, 'Outlines & Grids', 1.55);
        const switches = panel(page).locator('.win .switch');
        cam(1.85, VW - 260, 230, 360);
        await clickEl(page, switches.nth(1), 320, 750);
        await sleep(140);
        await clickEl(page, switches.nth(2), 320, 750);
        await sleep(160);
        // Dramatic pull-back reveal across entire bento grid
        cam(1.0, VW / 2, VH / 2, 520);
        await moveTo(page, VW * 0.38, VH * 0.56, 650);
        await sleep(750);
      },
    );

    // Scene 6 (2 bars = 3.750s): Device View — click rail, 1.70x zoom on TriFold, pull-out to responsive dark foldable + iPhone 15
    await runScene(
      { id: 'device', num: '06', title: 'Device View', subtitle: 'Phones, tablets & foldables', accent: '#fb923c' },
      2,
      { z: 1.35, cx: VW - 240, cy: 420 },
      async () => {
        await clickRailTool(page, 'Device View', 1.55);
        await sleep(360);
        const trifold = panel(page).locator('.devlist button', { hasText: 'Galaxy Z TriFold' }).last();
        if (await trifold.count()) {
          const tb = await trifold.boundingBox();
          if (tb) highlight(tb, 850);
          cam(1.70, VW - 260, Math.min(VH - 240, tb ? tb.y : 380), 380);
          await clickEl(page, trifold, 360, 800);
        }
        cam(1.06, VW * 0.48, VH * 0.50, 440);
        await sleep(750);
        const otile = panel(page).locator('.otile').last();
        if (await otile.count()) {
          await clickEl(page, otile, 340, 650);
          await sleep(550);
        }
        const ip15 = panel(page).locator('.devlist button', { hasText: 'iPhone 15' }).first();
        if (await ip15.count()) {
          await clickEl(page, ip15, 360, 750);
          await sleep(650);
        }
      },
    );
  } finally {
    await cdp.send('Page.stopScreencast').catch(() => {});
    log.end = now();
    await Promise.all(pendingWrites);
    writeFileSync(join(WORK, 'timeline.json'), JSON.stringify({ ...log, frames }, null, 1));
    await ctx.close();
    server.close();
  }

  const avgFps = frames.length / (log.end / 1000);
  console.log(`recorded ${frames.length} frames in ${(log.end / 1000).toFixed(1)}s (${avgFps.toFixed(1)} fps), ${log.scenes.length} scenes`);
  for (const s of log.scenes) {
    console.log(`  scene ${s.id}: rec=${((s.endT - s.startT) / 1000).toFixed(2)}s -> out=${(s.outBars * BAR_S).toFixed(2)}s`);
  }
}

// ---------- 3. Compose 1920x1080 @ 60fps DOM + CSS 3D Compositor + Synced 128 BPM Music ----------

const smooth = (k) => (k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k));

function cameraTargetAt(t, cams) {
  let cur = { z: 1, cx: VW / 2, cy: VH / 2 };
  for (const c of cams) {
    if (c.t > t) break;
    const k = smooth((t - c.t) / Math.max(1, c.dur));
    cur = { z: cur.z + (c.z - cur.z) * k, cx: cur.cx + (c.cx - cur.cx) * k, cy: cur.cy + (c.cy - cur.cy) * k };
  }
  return cur;
}

function mouseAt(t, samples) {
  let lo = 0, hi = samples.length - 1;
  if (!samples.length) return { x: VW / 2, y: VH / 2 };
  if (t <= samples[0].t) return samples[0];
  if (t >= samples[hi].t) return samples[hi];
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (samples[mid].t <= t) lo = mid; else hi = mid; }
  const a = samples[lo], b = samples[hi], k = (t - a.t) / Math.max(1, b.t - a.t);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

function frameAt(t, frames) {
  let lo = 0, hi = frames.length - 1;
  if (t <= frames[0].t) return frames[0];
  if (t >= frames[hi].t) return frames[hi];
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (frames[mid].t <= t) lo = mid; else hi = mid; }
  return frames[lo];
}

async function compose() {
  const tl = JSON.parse(readFileSync(join(WORK, 'timeline.json'), 'utf8'));
  const frames = tl.frames.filter((f) => f.t >= 0).sort((a, b) => a.t - b.t);
  if (!frames.length) throw new Error('No recorded frames');

  // Bar 0 (0.000s - 1.875s): 3D Kinetic Intro over initial live frame of Scene 1
  const introEnd = BAR_S; // 1.875s
  let acc = introEnd;
  const schedule = tl.scenes.map((sc) => {
    const durS = sc.outBars * BAR_S;
    const entry = { ...sc, outStart: acc, outEnd: acc + durS, outDur: durS };
    acc += durS;
    return entry;
  });
  const endCardStart = acc; // 24.375s
  const cuts = [introEnd, ...schedule.slice(1).map((s) => s.outStart), endCardStart];

  const outClicks = [];
  for (const ck of tl.clicks) {
    const sc = schedule.find((s) => ck.t >= s.startT && ck.t <= s.endT);
    if (sc) {
      const k = (ck.t - sc.startT) / Math.max(1, sc.endT - sc.startT);
      outClicks.push(Number((sc.outStart + k * sc.outDur).toFixed(4)));
    }
  }

  const musicMeta = { bpm: BPM, total_sec: TOTAL_S, cuts, clicks: outClicks };
  const musicMetaPath = join(WORK, 'music_meta.json');
  const musicWavPath = join(WORK, 'music.wav');
  writeFileSync(musicMetaPath, JSON.stringify(musicMeta, null, 2));

  execFileSync('/home/cipheroute/peakcut/.venv/bin/python', [join(import.meta.dirname, 'music.py'), musicMetaPath, musicWavPath], { stdio: 'inherit' });

  const silentMp4 = join(WORK, 'video_silent.mp4');
  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    silentMp4,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });

  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true });
  const page = await browser.newPage({ viewport: { width: OW, height: OH }, deviceScaleFactor: 1 });

  const cursorSvg = readFileSync(join(import.meta.dirname, 'assets', 'left_ptr.svg'), 'utf8')
    .replaceAll('#00FF00', '#000000')
    .replaceAll('#0000FF', '#FFFFFF');
  const logoSvg = readFileSync(join(ROOT, 'assets', 'icons', 'logo.svg'), 'utf8');
  const fontB64 = readFileSync(join(ROOT, 'assets', 'fonts', 'Unbounded.ttf')).toString('base64');

  const compositorHtml = `<!doctype html>
<html>
<head>
<style>
  @font-face {
    font-family: 'Unbounded';
    src: url('data:font/ttf;base64,${fontB64}') format('truetype');
    font-weight: 200 900;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${OW}px; height: ${OH}px; overflow: hidden;
    background: #07090e;
    font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif;
    color: #f8fafc;
    position: relative;
  }
  .bg-glow {
    position: absolute; inset: 0; pointer-events: none;
    background:
      radial-gradient(circle at 18% 18%, rgba(var(--ar), var(--ag), var(--ab), var(--a1)), transparent 48%),
      radial-gradient(circle at 84% 82%, rgba(99, 102, 241, var(--a2)), transparent 46%),
      radial-gradient(rgba(255,255,255,0.045) 1.2px, transparent 1.2px);
    background-size: 100% 100%, 100% 100%, 46px 46px;
  }
  .stage {
    position: absolute; inset: 0;
    perspective: 1800px;
    display: flex; align-items: center; justify-content: center;
  }
  #winWrap {
    position: absolute;
    left: 64px; top: 28px; width: 1792px; height: 1008px;
    border-radius: 22px;
    overflow: hidden;
    background: #0c0e14;
    border: 1.5px solid rgba(255,255,255,0.14);
    box-shadow: 0 36px 90px rgba(0,0,0,0.72);
    transform-origin: center center;
    will-change: transform, opacity, filter;
  }
  #vpImg {
    position: absolute; left: 0; top: 0;
    width: 1792px; height: 1008px;
    transform-origin: 0 0;
    will-change: transform;
    user-select: none;
  }
  #spot {
    position: absolute;
    border-radius: 12px;
    pointer-events: none;
    display: none;
    box-shadow: 0 0 0 9999px rgba(4, 6, 12, 0.32), 0 0 28px rgba(var(--ar), var(--ag), var(--ab), 0.72);
    border: 2.5px solid rgb(var(--ar), var(--ag), var(--ab));
  }
  #rings { position: absolute; inset: 0; pointer-events: none; }
  .ring {
    position: absolute; border-radius: 999px;
    border: 3px solid rgb(var(--ar), var(--ag), var(--ab));
    transform: translate(-50%, -50%);
  }
  #cursor {
    position: absolute; pointer-events: none;
    filter: drop-shadow(0 3px 6px rgba(0,0,0,0.5));
    transform-origin: 0 0;
  }
  #introOverlay {
    position: absolute; inset: 0; pointer-events: none;
    display: none; align-items: center; justify-content: center; flex-direction: column;
    background: radial-gradient(circle at center, rgba(7,9,14,0.45), rgba(7,9,14,0.72));
  }
  .intro-pill {
    display: inline-flex; align-items: center; gap: 14px;
    padding: 16px 28px; border-radius: 22px;
    background: rgba(12, 15, 23, 0.88);
    border: 1.5px solid rgba(108, 140, 255, 0.45);
    box-shadow: 0 24px 60px rgba(0,0,0,0.65);
  }
  .intro-title {
    font-family: 'Unbounded', sans-serif;
    font-weight: 700; font-size: 46px; letter-spacing: -0.02em;
  }
  .intro-sub {
    margin-top: 16px;
    font-family: 'Unbounded', sans-serif;
    font-weight: 600; font-size: 20px; letter-spacing: 0.08em;
    color: #93c5fd; text-transform: uppercase;
  }
  #badge {
    position: absolute; left: 92px; bottom: 56px;
    width: 452px; height: 78px;
    border-radius: 18px;
    background: rgba(12, 15, 23, 0.92);
    border: 1.5px solid rgba(var(--ar), var(--ag), var(--ab), 0.55);
    box-shadow: 0 20px 44px rgba(0,0,0,0.6);
    display: none; align-items: center; gap: 14px; padding: 0 16px;
  }
  .bnum {
    width: 46px; height: 46px; border-radius: 12px;
    display: flex; align-items: center; justify-content: center;
    background: rgba(var(--ar), var(--ag), var(--ab), 0.18);
    color: rgb(var(--ar), var(--ag), var(--ab));
    font-family: 'Unbounded', sans-serif; font-weight: 700; font-size: 16px;
    flex-shrink: 0;
  }
  .btitle { font-family: 'Unbounded', sans-serif; font-weight: 600; font-size: 21px; line-height: 1.2; }
  .bsub { font-size: 14px; color: #94a3b8; margin-top: 2px; }
  #prog {
    position: absolute; left: 64px; bottom: 18px; width: 1792px; height: 4px;
    display: flex; gap: 10px;
  }
  .seg { flex: 1; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.12); overflow: hidden; }
  .seg > div { height: 100%; width: 0%; border-radius: 2px; }
  #endCard {
    position: absolute; inset: 0; display: none;
    flex-direction: column; align-items: center; justify-content: center;
  }
  #endLogo {
    width: 210px; height: 210px;
    filter: drop-shadow(0 0 38px rgba(108,140,255,0.55));
  }
  #endTitle {
    margin-top: 28px;
    font-family: 'Unbounded', sans-serif; font-weight: 700; font-size: 66px;
  }
  .pills { display: flex; gap: 18px; margin-top: 28px; }
  .epill {
    width: 210px; height: 46px; border-radius: 23px;
    display: flex; align-items: center; justify-content: center;
    background: rgba(255,255,255,0.06);
    border: 1.4px solid rgba(108,140,255,0.48);
    font-size: 17px; font-weight: 600; color: #e2e8f0;
  }
  #endFoot { margin-top: 38px; font-size: 22px; color: #94a3b8; font-weight: 500; }
</style>
</head>
<body>
  <div class="bg-glow"></div>
  <div class="stage">
    <div id="winWrap">
      <img id="vpImg" />
      <div id="spot"></div>
      <div id="rings"></div>
      <img id="cursor" />
    </div>
    <div id="introOverlay">
      <div class="intro-pill">
        <img id="introLogo" style="width:52px;height:52px" />
        <div class="intro-title">Kestrel Inspector</div>
      </div>
      <div id="introSub" class="intro-sub">18 Dev &amp; Design Tools · 100% Local</div>
    </div>
  </div>
  <div id="badge">
    <div id="bNum" class="bnum">01</div>
    <div>
      <div id="bTitle" class="btitle"></div>
      <div id="bSub" class="bsub"></div>
    </div>
  </div>
  <div id="prog">
    <div class="seg"><div></div></div>
    <div class="seg"><div></div></div>
    <div class="seg"><div></div></div>
    <div class="seg"><div></div></div>
    <div class="seg"><div></div></div>
    <div class="seg"><div></div></div>
  </div>
  <div id="endCard">
    <img id="endLogo" />
    <div id="endTitle">Kestrel Inspector</div>
    <div class="pills">
      <div class="epill">100% Local</div>
      <div class="epill">Zero Tracking</div>
      <div class="epill">Unminified Code</div>
      <div class="epill">Free</div>
    </div>
    <div id="endFoot">Firefox &amp; Zen (AMO)  ·  Chrome Soon  ·  github.com/cipheroute/kestrel-inspector</div>
  </div>
</body>
</html>`;

  await page.setContent(compositorHtml);
  await page.evaluate(async ({ cursorSvg, logoSvg }) => {
    await document.fonts.ready;
    const cursorUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cursorSvg)}`;
    const logoUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(logoSvg)}`;
    document.getElementById('cursor').src = cursorUri;
    document.getElementById('introLogo').src = logoUri;
    document.getElementById('endLogo').src = logoUri;
  }, { cursorSvg, logoSvg });

  const cdpOut = await page.context().newCDPSession(page);

  let cachedFile = null;
  let cachedDataUrl = '';
  const readDataUrl = (file) => {
    if (file === cachedFile) return cachedDataUrl;
    cachedFile = file;
    cachedDataUrl = `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`;
    return cachedDataUrl;
  };

  // Critically-damped / snappy 60fps camera smoother (tau = 0.14s)
  const camAlpha = 1 - Math.exp(-(1 / FPS) / 0.14);
  let lastSceneIdx = -1;
  let smoothCam = { z: 1, cx: VW / 2, cy: VH / 2 };

  for (let n = 0; n < TOTAL_FRAMES; n++) {
    const outT = n / FPS;
    const beatPhase = (outT * (BPM / 60)) % 1.0;
    const beatPulse = Math.exp(-beatPhase * 5.2);

    let payload;
    if (outT < introEnd) {
      const firstSc = schedule[0];
      const fr = frameAt(firstSc.startT, frames);
      payload = {
        mode: 'intro',
        outT,
        introDur: introEnd,
        beatPulse,
        accent: '#6c8cff',
        img: readDataUrl(fr.file),
      };
    } else if (outT < endCardStart) {
      const activeIdx = schedule.findIndex((s) => outT >= s.outStart && outT < s.outEnd);
      const sc = schedule[activeIdx];
      const scLocal = outT - sc.outStart;
      const k = scLocal / sc.outDur;
      const recT = sc.startT + k * (sc.endT - sc.startT);
      const fr = frameAt(recT, frames);
      const targetCam = cameraTargetAt(recT, tl.cam);
      if (activeIdx !== lastSceneIdx) {
        lastSceneIdx = activeIdx;
        smoothCam = { ...(sc.initCam ?? targetCam) };
      } else {
        smoothCam = {
          z: smoothCam.z + (targetCam.z - smoothCam.z) * camAlpha,
          cx: smoothCam.cx + (targetCam.cx - smoothCam.cx) * camAlpha,
          cy: smoothCam.cy + (targetCam.cy - smoothCam.cy) * camAlpha,
        };
      }
      const m = mouseAt(recT, tl.mouse);
      const clicks = tl.clicks
        .filter((ck) => recT >= ck.t && recT - ck.t < 420)
        .map((ck) => ({ x: ck.x, y: ck.y, p: (recT - ck.t) / 420 }));
      const activeSpot = tl.highlights.filter((h) => recT >= h.t && recT <= h.t + h.dur).slice(-1)[0] ?? null;
      const spotP = activeSpot ? (recT - activeSpot.t) / activeSpot.dur : 0;

      payload = {
        mode: 'scene',
        outT,
        beatPulse,
        scIdx: activeIdx,
        totalScenes: schedule.length,
        scLocal,
        scDur: sc.outDur,
        sc: { num: sc.num, title: sc.title, subtitle: sc.subtitle, accent: sc.accent },
        img: readDataUrl(fr.file),
        c: smoothCam,
        m,
        clicks,
        spot: activeSpot ? { ...activeSpot, p: spotP } : null,
      };
    } else {
      payload = {
        mode: 'end',
        outT,
        beatPulse,
        endLocal: outT - endCardStart,
        endDur: TOTAL_S - endCardStart,
        accent: '#6c8cff',
      };
    }

    await page.evaluate((p) => {
      const VW = 1600, VH = 900, FW = 1792, FH = 1008;
      const easeOutCubic = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));
      const easeOutBack = (x) => {
        if (x <= 0) return 0;
        if (x >= 1) return 1;
        const c1 = 1.70158, c3 = c1 + 1;
        return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
      };

      const rootStyle = document.documentElement.style;
      const h = p.mode === 'scene' ? p.sc.accent : p.accent;
      rootStyle.setProperty('--ar', String(parseInt(h.slice(1, 3), 16)));
      rootStyle.setProperty('--ag', String(parseInt(h.slice(3, 5), 16)));
      rootStyle.setProperty('--ab', String(parseInt(h.slice(5, 7), 16)));
      rootStyle.setProperty('--a1', (0.20 + 0.12 * p.beatPulse).toFixed(3));
      rootStyle.setProperty('--a2', (0.14 + 0.08 * p.beatPulse).toFixed(3));

      const winWrap = document.getElementById('winWrap');
      const vpImg = document.getElementById('vpImg');
      const spot = document.getElementById('spot');
      const rings = document.getElementById('rings');
      const cursor = document.getElementById('cursor');
      const introOverlay = document.getElementById('introOverlay');
      const introSub = document.getElementById('introSub');
      const badge = document.getElementById('badge');
      const prog = document.getElementById('prog');
      const endCard = document.getElementById('endCard');

      if (p.mode === 'intro') {
        winWrap.style.display = 'block';
        endCard.style.display = 'none';
        badge.style.display = 'none';
        prog.style.display = 'none';
        spot.style.display = 'none';
        cursor.style.display = 'none';
        rings.innerHTML = '';

        if (vpImg.src !== p.img) vpImg.src = p.img;
        vpImg.style.transform = 'none';

        // 3D swoop-in over live UI + whip-out at the end of Bar 0
        const kIn = easeOutCubic(Math.min(1, p.outT / 0.85));
        const whipOut = p.outT > p.introDur - 0.12 ? easeOutCubic((p.outT - (p.introDur - 0.12)) / 0.12) : 0;
        const sc = (0.84 + 0.16 * kIn) * (1 + 0.06 * whipOut);
        const ry = -11 * (1 - kIn);
        const rx = 6 * (1 - kIn);
        winWrap.style.transform = `scale(${sc}) rotateY(${ry}deg) rotateX(${rx}deg)`;
        winWrap.style.opacity = String(1 - whipOut);
        winWrap.style.filter = whipOut > 0 ? `blur(${(whipOut * 7).toFixed(1)}px)` : 'none';

        introOverlay.style.display = 'flex';
        const oAlpha = (1 - whipOut) * easeOutCubic(Math.min(1, p.outT / 0.25));
        introOverlay.style.opacity = String(oAlpha);
        const pillK = easeOutBack(Math.min(1, p.outT / 0.42));
        introOverlay.firstElementChild.style.transform = `scale(${0.85 + 0.15 * pillK})`;
        // Beat 3 text switch (0.9375s)
        introSub.textContent = p.outT < 0.9375 ? '18 DEV & DESIGN TOOLS' : '100% LOCAL · FREE';
        const subK = easeOutBack(Math.min(1, (p.outT % 0.9375) / 0.25));
        introSub.style.transform = `translateY(${(1 - subK) * 10}px)`;
      } else if (p.mode === 'scene') {
        winWrap.style.display = 'block';
        introOverlay.style.display = 'none';
        endCard.style.display = 'none';
        prog.style.display = 'flex';
        cursor.style.display = 'block';

        if (vpImg.src !== p.img) vpImg.src = p.img;

        // Whip-zoom entrance (0..0.18s) and exit (last 0.10s) — ZERO ghosting!
        const ent = easeOutCubic(Math.min(1, p.scLocal / 0.18));
        const exitK = p.scLocal > p.scDur - 0.10 ? easeOutCubic((p.scLocal - (p.scDur - 0.10)) / 0.10) : 0;
        const winScale = (0.93 + 0.07 * ent) * (1 + 0.06 * exitK);
        const blurPx = (1 - ent) * 6 + exitK * 7;
        const dir = p.scIdx % 2 === 0 ? 1 : -1;
        const panTiltY = ((p.c.cx - VW / 2) / VW) * -5.0;
        const entTiltY = dir * 4.5 * (1 - ent);
        const entTiltX = 2.8 * (1 - ent);

        winWrap.style.transform = `scale(${winScale.toFixed(4)}) rotateY(${(panTiltY + entTiltY).toFixed(2)}deg) rotateX(${entTiltX.toFixed(2)}deg)`;
        winWrap.style.opacity = String((Math.min(1, p.scLocal / 0.08) * (1 - exitK)).toFixed(3));
        winWrap.style.filter = blurPx > 0.2 ? `blur(${blurPx.toFixed(1)}px)` : 'none';

        // Camera mapping onto 1792x1008 viewport
        const vw = VW / p.c.z, vh = VH / p.c.z;
        const sx = Math.min(VW - vw, Math.max(0, p.c.cx - vw / 2));
        const sy = Math.min(VH - vh, Math.max(0, p.c.cy - vh / 2));
        const s = FW / vw;
        const baseScale = FW / VW; // 1.12
        vpImg.style.transform = `translate(${(-sx * s).toFixed(2)}px, ${(-sy * s).toFixed(2)}px) scale(${(s / baseScale).toFixed(4)})`;

        // Cursor & click rings
        const px = (p.m.x - sx) * s;
        const py = (p.m.y - sy) * s;
        const curSize = 40 * (1 + (p.c.z - 1) * 0.36);
        cursor.style.width = `${curSize.toFixed(1)}px`;
        cursor.style.height = `${curSize.toFixed(1)}px`;
        cursor.style.transform = `translate(${(px - (55 / 256) * curSize).toFixed(1)}px, ${(py - (17 / 256) * curSize).toFixed(1)}px)`;

        rings.innerHTML = p.clicks.map((k) => {
          const cx = (k.x - sx) * s;
          const cy = (k.y - sy) * s;
          const rad = 18 + 56 * k.p;
          return `<div class="ring" style="left:${cx.toFixed(1)}px;top:${cy.toFixed(1)}px;width:${rad.toFixed(1)}px;height:${rad.toFixed(1)}px;opacity:${(0.95 * (1 - k.p)).toFixed(3)}"></div>`;
        }).join('');

        // Spotlight highlight box
        if (p.spot) {
          const pad = 6;
          const hx = (p.spot.x - pad - sx) * s;
          const hy = (p.spot.y - pad - sy) * s;
          const hw = (p.spot.w + pad * 2) * s;
          const hh = (p.spot.h + pad * 2) * s;
          const sIn = easeOutBack(Math.min(1, p.spot.p / 0.22));
          const sOut = p.spot.p > 0.78 ? easeOutCubic((p.spot.p - 0.78) / 0.22) : 0;
          spot.style.display = 'block';
          spot.style.left = `${hx.toFixed(1)}px`;
          spot.style.top = `${hy.toFixed(1)}px`;
          spot.style.width = `${hw.toFixed(1)}px`;
          spot.style.height = `${hh.toFixed(1)}px`;
          spot.style.opacity = String((Math.min(1, p.spot.p / 0.12) * (1 - sOut)).toFixed(3));
          spot.style.transform = `scale(${(0.95 + 0.05 * sIn).toFixed(4)})`;
        } else {
          spot.style.display = 'none';
        }

        // Bottom-left feature badge
        const bIn = easeOutBack(Math.min(1, p.scLocal / 0.28));
        const bOut = p.scLocal > p.scDur - 0.14 ? easeOutCubic((p.scLocal - (p.scDur - 0.14)) / 0.14) : 0;
        badge.style.display = 'flex';
        badge.style.opacity = String(Math.max(0, Math.min(1, p.scLocal / 0.10) * (1 - bOut)).toFixed(3));
        badge.style.transform = `translateY(${((1 - bIn) * 24 + bOut * 14).toFixed(1)}px)`;
        document.getElementById('bNum').textContent = p.sc.num;
        document.getElementById('bTitle').textContent = p.sc.title;
        document.getElementById('bSub').textContent = p.sc.subtitle;

        // 6-segment progress bar
        const segs = prog.querySelectorAll('.seg > div');
        segs.forEach((el, idx) => {
          if (idx < p.scIdx) {
            el.style.width = '100%';
            el.style.background = 'rgba(255,255,255,0.55)';
          } else if (idx === p.scIdx) {
            el.style.width = `${Math.min(100, (p.scLocal / p.scDur) * 100).toFixed(2)}%`;
            el.style.background = h;
          } else {
            el.style.width = '0%';
          }
        });
      } else {
        winWrap.style.display = 'none';
        introOverlay.style.display = 'none';
        badge.style.display = 'none';
        prog.style.display = 'none';
        endCard.style.display = 'flex';

        const kLogo = easeOutBack(Math.min(1, p.endLocal / 0.36));
        const kTitle = easeOutCubic(Math.min(1, Math.max(0, (p.endLocal - 0.10) / 0.30)));
        const kFoot = easeOutCubic(Math.min(1, Math.max(0, (p.endLocal - 0.72) / 0.30)));

        const endLogo = document.getElementById('endLogo');
        endLogo.style.opacity = String(Math.min(1, p.endLocal / 0.18));
        endLogo.style.transform = `scale(${(0.75 + 0.25 * kLogo + 0.03 * p.beatPulse).toFixed(4)})`;

        const endTitle = document.getElementById('endTitle');
        endTitle.style.opacity = String(kTitle);
        endTitle.style.transform = `translateY(${((1 - kTitle) * 18).toFixed(1)}px)`;

        document.querySelectorAll('.epill').forEach((el, idx) => {
          const pk = easeOutBack(Math.min(1, Math.max(0, (p.endLocal - (0.28 + idx * 0.10)) / 0.26)));
          el.style.opacity = String(pk);
          el.style.transform = `translateY(${((1 - pk) * 18).toFixed(1)}px)`;
        });

        const endFoot = document.getElementById('endFoot');
        endFoot.style.opacity = String(kFoot);
      }
    }, payload);

    const { data } = await cdpOut.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
    const buf = Buffer.from(data, 'base64');
    if (!ff.stdin.write(buf)) {
      await new Promise((res) => ff.stdin.once('drain', res));
    }
    if (n % 300 === 0) console.log(`composed ${n}/${TOTAL_FRAMES}`);
  }

  ff.stdin.end();
  await new Promise((res, rej) => ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg pipe exit ${code}`)))));
  await browser.close();

  const outMp4 = join(OUT, 'kestrel-promo-v2.mp4');
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-i', silentMp4,
    '-i', musicWavPath,
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '192k',
    '-af', 'loudnorm=I=-14:TP=-1.0:LRA=9',
    '-movflags', '+faststart',
    '-shortest',
    outMp4,
  ], { stdio: 'inherit' });

  console.log(`done: ${outMp4}`);
}

if (!process.argv.includes('--compose-only')) await record();
await compose();
