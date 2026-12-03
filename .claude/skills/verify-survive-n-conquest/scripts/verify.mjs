#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = process.cwd();
const STATE_DIR = join(ROOT, '.verify', 'state');
const INSTANCE_FILE = join(STATE_DIR, 'instance.json');
const EVIDENCE_ROOT = join(ROOT, '.verify', 'evidence');
const APP_NAME = 'survive-n-conquest';
const WORLD = 'canvas#world';
const SKY_RGB = [0x9f, 0xc9, 0xe8];
const GIF_STEPS = [
  { width: 960, colors: 256, fps: 8 },
  { width: 800, colors: 256, fps: 8 },
  { width: 800, colors: 96, fps: 8 },
  { width: 640, colors: 256, fps: 8 },
  { width: 640, colors: 96, fps: 8 },
  { width: 560, colors: 256, fps: 8 },
  { width: 480, colors: 256, fps: 8 },
  { width: 480, colors: 64, fps: 8 },
  { width: 640, colors: 96, fps: 4 },
  { width: 480, colors: 64, fps: 4 },
];
const GIF_BYTE_LIMIT = 8_000_000;
const MINUTES_PER_DAY = 1440;
/** `src/sim/calendar.ts`: tick 0 is 08:00 on day 1, and a day is 3000 ticks. */
const TICKS_PER_DAY = 3000;
const OPENING_MINUTE = 8 * 60;
/** The first tick whose clock reads `minutes`, counted from midnight before day 1, as the clock panel shows it. */
const tickAt = (minutes) => Math.ceil(((minutes - OPENING_MINUTE) * TICKS_PER_DAY) / MINUTES_PER_DAY);
const GAME_MINUTES_PER_SECOND_AT_1X = MINUTES_PER_DAY / 300;
const FASTEST_SPEED = 8;
const PROBE = { width: 160, height: 90 };
// Pixels of page space kept clear around a covered region, so its shadow and border stay out of a comparison.
const COVER_MARGIN = 8;
// Four legs of this held S, flown from the map centre, stay well inside the map at any frame rate. features/camera.md works out the bound.
const LOW_FLIGHT_LEG_MS = 400;
/**
 * The legs of a held W that pan the camera into a corner of the map. The game caps each frame's step at 0.1 s, and a
 * SwiftShader frame takes longer than that, so a leg of drawn frames pans as far at any load. 10 frames is about the
 * 2.5 s a leg took at normal load on rj-firebat.
 */
const CORNER_LEGS = { count: 8, frames: 10 };
// The share of the farthest view that is water. The lakes and rivers of seed 7 alone are 6% to 8% of a view, and with the sea around the island the farthest view read 40.6%.
const SEA_AROUND_THE_ISLAND = 0.25;
// The share of the farthest and lowest view that has the color of the sky. The camera never looks above the horizon, and the haze hides the sea beyond 900 m in that color. The view read 7.6%.
const SKY_AT_THE_HORIZON = 0.05;
// Two reach stops at the same noon measured 0.000 outside the clock panel on every run. One tick later reads about 0.05.
const SAME_NOON_LIMIT = 0.02;
const UNIT_COLORS = {
  villagers: ([r, g, b]) => r > 170 && g > 0.55 * r && b < 0.25 * r,
  monsters: ([r, g, b]) => r > 90 && r > 2.2 * g && r > 2 * b,
};
const BROWSER_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
// A pylon cannot download Playwright's own Chromium, because its host is not on the allowlist, so .nexus/setup installs Debian's.
const DEBIAN_HEADLESS_SHELL = '/usr/lib/chromium/chromium-headless-shell';
const BROWSER_PATH = existsSync(DEBIAN_HEADLESS_SHELL) ? DEBIAN_HEADLESS_SHELL : undefined;

class VerifyError extends Error {}

const NO_FRAME_MS = 60_000;

// Headless Chromium starts the next animation frame before SwiftShader has drawn the last one, so about 30 frames queue
// and a screenshot waits behind all of them: 8 s on rj-firebat, up to 67 s on a 2 CPU pylon. This init script runs each
// frame's callbacks only once the GPU has finished the frame before, as a real GPU would make the page wait.
function paceFramesToTheGpu() {
  const getContext = HTMLCanvasElement.prototype.getContext;
  const contexts = new Set();
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = getContext.call(this, type, ...rest);
    if (type === 'webgl2' && context) contexts.add(context);
    return context;
  };
  const request = window.requestAnimationFrame.bind(window);
  let callbacks = new Map();
  let running = new Map();
  let nextId = 1;
  let fences = [];
  let scheduled = false;
  // A lost or restored context never signals its old fence, and the game must still get its frames to recover.
  const drawn = () => fences.every(([gl, fence]) => !gl.isSync(fence) || gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED);
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    request(frame);
  };
  function frame(time) {
    scheduled = false;
    if (!drawn()) return schedule();
    for (const [gl, fence] of fences) gl.deleteSync(fence);
    running = callbacks;
    callbacks = new Map();
    const callsBefore = window.drawsSent?.calls;
    for (const [id, callback] of running) {
      running.delete(id);
      try {
        callback(time);
      } catch (error) {
        reportError(error);
      }
    }
    if (window.drawsSent?.calls > callsBefore) window.firstFrameAt ??= Date.now();
    fences = [...contexts].map((gl) => [gl, gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)]);
    for (const [gl] of fences) gl.flush();
    if (callbacks.size) schedule();
  }
  window.requestAnimationFrame = (callback) => {
    callbacks.set(nextId, callback);
    schedule();
    return nextId++;
  };
  window.cancelAnimationFrame = (id) => {
    callbacks.delete(id);
    running.delete(id);
  };
}

function countDraws() {
  const sent = { calls: 0, triangles: 0 };
  window.drawsSent = sent;
  const gl = WebGL2RenderingContext.prototype;
  const count = (name, vertices, instances) => {
    const draw = gl[name];
    gl[name] = function (...args) {
      sent.calls++;
      if (args[0] === this.TRIANGLES) sent.triangles += (args[vertices] / 3) * (instances ? args[instances] : 1);
      return draw.apply(this, args);
    };
  };
  count('drawArrays', 2);
  count('drawElements', 1);
  count('drawArraysInstanced', 2, 3);
  count('drawElementsInstanced', 1, 4);
}

function timeFrames() {
  if (!window.drawsSent) throw new Error('timeFrames tells a drawn frame by the draws that countDraws counts, so countDraws runs first');
  const getContext = HTMLCanvasElement.prototype.getContext;
  const contexts = new Set();
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const context = getContext.call(this, type, ...rest);
    if (type === 'webgl2' && context) contexts.add(context);
    return context;
  };
  const request = window.requestAnimationFrame.bind(window);
  window.frameCosts = [];
  window.requestAnimationFrame = (callback) =>
    request((time) => {
      const drawn = window.drawsSent.calls;
      const from = performance.now();
      callback(time);
      if (window.drawsSent.calls === drawn) return;
      for (const gl of contexts) gl.finish();
      window.frameCosts.push(performance.now() - from);
    });
}

function fail(message) {
  throw new VerifyError(message);
}

function assertRepoRoot() {
  const manifest = join(ROOT, 'package.json');
  const name = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).name : null;
  if (name !== APP_NAME) fail(`run from the root of a ${APP_NAME} checkout, not ${ROOT}`);
}

function playwright() {
  return createRequire(join(ROOT, 'package.json'))('playwright');
}

function readInstance() {
  return existsSync(INSTANCE_FILE) ? JSON.parse(readFileSync(INSTANCE_FILE, 'utf8')) : null;
}

function signal(pid, name) {
  try {
    process.kill(pid, name);
    return 'sent';
  } catch (error) {
    return error.code === 'ESRCH' ? 'gone' : 'denied';
  }
}

function git(...args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
}

function revision() {
  const sha = git('rev-parse', '--short', 'HEAD');
  if (!git('status', '--porcelain')) return sha;
  const changes = createHash('sha256').update(git('diff', 'HEAD', '--binary'));
  // git lists an untracked repository or worktree inside the checkout as `dir/`, and a symlink as a file.
  for (const file of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
    const path = join(ROOT, file);
    const entry = lstatSync(path);
    changes.update(file).update(entry.isSymbolicLink() ? readlinkSync(path) : entry.isDirectory() ? '' : readFileSync(path));
  }
  return `${sha}-dirty-${changes.digest('hex').slice(0, 8)}`;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function servesThisBuild(url) {
  const built = join(ROOT, 'dist', 'index.html');
  try {
    const response = await fetch(url);
    return response.ok && existsSync(built) && (await response.text()) === readFileSync(built, 'utf8');
  } catch {
    return false;
  }
}

/** Whether the instance serves a binary glTF file of models. `vite preview` answers a missing file with the page itself. */
async function servesModels(url) {
  try {
    const response = await fetch(`${url}models.glb`);
    return response.ok && Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString('latin1') === 'glTF';
  } catch {
    return false;
  }
}

async function launch(port) {
  const running = readInstance();
  if (running && (await servesThisBuild(running.url))) {
    fail(`an instance already runs at ${running.url} (pid ${running.pid}); run stop first`);
  }
  if (spawnSync('bun', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' }).status !== 0) {
    fail('bun run build failed');
  }
  mkdirSync(STATE_DIR, { recursive: true });
  const log = join(STATE_DIR, 'preview.log');
  const url = `http://127.0.0.1:${port}/`;
  const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(
    process.execPath,
    [vite, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: ROOT, detached: true, stdio: ['ignore', openSync(log, 'w'), openSync(log, 'a')] },
  );
  child.unref();
  const instance = { pid: child.pid, port, url, revision: revision(), startedAt: new Date().toISOString() };
  writeFileSync(INSTANCE_FILE, `${JSON.stringify(instance, null, 2)}\n`);
  for (let attempt = 0; attempt < 60 && signal(child.pid, 0) === 'sent'; attempt++) {
    if (await servesThisBuild(url)) {
      console.log(`ready at ${url} (pid ${child.pid}, build ${instance.revision})`);
      return;
    }
    await sleep(250);
  }
  const output = readFileSync(log, 'utf8');
  signal(child.pid, 'SIGTERM');
  rmSync(STATE_DIR, { recursive: true, force: true });
  fail(`vite preview did not serve ${url}:\n${output}`);
}

async function stop() {
  const instance = readInstance();
  if (!instance) {
    console.log('no instance recorded; nothing to stop');
    return;
  }
  if (await servesThisBuild(instance.url)) {
    if (signal(instance.pid, 'SIGTERM') === 'denied') {
      fail(
        `this shell cannot signal pid ${instance.pid}. A sandbox hides processes that an earlier command started. ` +
          `Run "kill ${instance.pid}" outside the sandbox, then run stop again.`,
      );
    }
    for (let attempt = 0; attempt < 20 && signal(instance.pid, 0) !== 'gone'; attempt++) await sleep(250);
    if (signal(instance.pid, 0) !== 'gone') fail(`pid ${instance.pid} ignored SIGTERM; stop it by pid and run stop again`);
  } else if (signal(instance.pid, 0) !== 'gone') {
    fail(
      `pid ${instance.pid} still runs, but ${instance.url} does not serve this checkout's build, so this run cannot prove it owns the process. ` +
        `Check pid ${instance.pid} by hand, stop it if it is the preview, then delete ${STATE_DIR}.`,
    );
  }
  rmSync(STATE_DIR, { recursive: true, force: true });
  console.log(`stopped; evidence kept in ${EVIDENCE_ROOT}`);
}

function launchBrowser() {
  return playwright().chromium.launch({ args: BROWSER_ARGS, executablePath: BROWSER_PATH });
}

const rendererOf = (page) =>
  page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown renderer';
  });

/** A browser that draws on the machine's GPU, with its renderer, or `missing` when Playwright's own Chromium is not installed, as in a pylon. */
async function launchGpuBrowser() {
  const chromium = playwright().chromium;
  if (!existsSync(chromium.executablePath())) return { missing: `Playwright's own Chromium is not installed at ${chromium.executablePath()}` };
  const args = ['--enable-gpu', '--ignore-gpu-blocklist', `--use-angle=${process.platform === 'darwin' ? 'metal' : 'default'}`, '--disable-gpu-vsync', '--disable-frame-rate-limit'];
  const seen = [];
  for (const headless of [true, false]) {
    const browser = await chromium.launch({ args, headless });
    const page = await browser.newPage();
    const renderer = await rendererOf(page);
    await page.close();
    if (!/swiftshader|llvmpipe|software/i.test(renderer)) return { browser, renderer };
    seen.push(`${headless ? 'headless' : 'a window'}: ${renderer}`);
    await browser.close();
  }
  fail(`no browser here draws on a GPU (${seen.join('; ')})`);
}

async function probeBrowser() {
  try {
    const browser = await launchBrowser();
    const page = await browser.newPage();
    await page.setContent('<canvas></canvas>');
    const renderer = await page.evaluate(() => {
      const gl = document.querySelector('canvas').getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return gl ? (info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown renderer') : null;
    });
    const version = browser.version();
    await browser.close();
    return { ok: renderer !== null, detail: `chromium ${version} at ${BROWSER_PATH ?? "Playwright's own path"}, WebGL2 ${renderer ?? 'unavailable'}` };
  } catch (error) {
    return { ok: false, detail: String(error.message).split('\n').slice(0, 3).join(' ') };
  }
}

function printChecks(checks) {
  for (const { name, ok, detail } of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
  return checks.every((check) => check.ok);
}

async function doctor() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  const instance = readInstance();
  check('instance recorded', instance !== null, instance ? INSTANCE_FILE : 'none; run launch');
  if (instance) {
    check('preview serves this build', await servesThisBuild(instance.url), instance.url);
    const reach = signal(instance.pid, 0);
    check('preview pid can be stopped from this shell', reach === 'sent', `pid ${instance.pid} ${reach}`);
    check('build matches checkout', instance.revision === revision(), `built ${instance.revision}, checkout ${revision()}`);
    check(
      'the build serves the models',
      await servesModels(instance.url),
      `${instance.url}models.glb; without it the game draws stand-in shapes, so clone the private assets repository into game-assets/ and launch again`,
    );
  }
  check('ffmpeg on PATH', spawnSync('ffmpeg', ['-version']).status === 0, 'needed for GIFs and pixel probes');
  const browser = await probeBrowser();
  check('headless browser launches with WebGL2', browser.ok, browser.detail);
  return printChecks(checks);
}

function ffmpeg(args, input) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { input, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) fail(`ffmpeg ${args.join(' ')} failed: ${result.stderr ?? result.error}`);
  return result.stdout;
}

/** The pixels of a PNG, given as a path or as the bytes of the file, scaled down to the probe size. */
function probe(png) {
  const scale = `scale=${PROBE.width}:${PROBE.height}:flags=area`;
  const piped = Buffer.isBuffer(png);
  const source = piped ? ['-f', 'png_pipe', '-i', '-'] : ['-i', png];
  return ffmpeg([...source, '-vf', scale, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], piped ? png : undefined);
}

function meanColor(png) {
  const pixels = probe(png);
  const mean = [0, 0, 0];
  for (let i = 0; i < pixels.length; i++) mean[i % 3] += (3 * pixels[i]) / pixels.length;
  return mean;
}

/**
 * The boxes, in page pixels, of every visible element over the world that
 * paints a background: the panels, the toolbar, the clock, and the hints.
 */
function interfaceBoxes(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter((node) => node.id !== 'world' && !node.closest('canvas'))
      .filter((node) => {
        const style = getComputedStyle(node);
        return style.visibility !== 'hidden' && style.display !== 'none' && style.backgroundColor !== 'rgba(0, 0, 0, 0)';
      })
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map(({ x, y, width, height }) => ({ x, y, width, height })),
  );
}

/**
 * The mean color of the pixels of a screenshot of a page of `size` that lie
 * outside every box, so that a reading of the world's light does not move
 * when a panel grows.
 */
function meanColorOutside(png, size, boxes) {
  const pixels = ffmpeg(['-i', png, '-vf', `scale=${size.width}:${size.height}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const covered = new Uint8Array(size.width * size.height);
  for (const box of boxes) {
    for (let y = Math.max(Math.floor(box.y), 0); y < Math.min(Math.ceil(box.y + box.height), size.height); y++) {
      covered.fill(1, y * size.width + Math.max(Math.floor(box.x), 0), y * size.width + Math.min(Math.ceil(box.x + box.width), size.width));
    }
  }
  const sum = [0, 0, 0];
  let count = 0;
  for (let pixel = 0; pixel < covered.length; pixel++) {
    if (covered[pixel] === 1) continue;
    for (let channel = 0; channel < 3; channel++) sum[channel] += pixels[pixel * 3 + channel];
    count++;
  }
  return sum.map((total) => total / count);
}

const brightness = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const blueness = ([red, , blue]) => blue / red;

// `cover` is a box in probe pixels that the comparison leaves out.
function difference(pngA, pngB, cover) {
  const a = probe(pngA);
  const b = probe(pngB);
  const covered = (pixel) => {
    const x = pixel % PROBE.width;
    const y = Math.floor(pixel / PROBE.width);
    return cover && x >= cover.left && x < cover.right && y >= cover.top && y < cover.bottom;
  };
  let total = 0;
  let counted = 0;
  for (let i = 0; i < a.length; i++) {
    if (covered(Math.floor(i / 3))) continue;
    total += Math.abs(a[i] - b[i]);
    counted++;
  }
  return total / counted;
}

const unionOf = (a, b) => ({
  region: a.region,
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const SURFACES = {
  sky: (rgb) => distance(rgb, SKY_RGB) < 14,
  water: ([r, g, b]) => b > g && b > r + 40,
  plants: ([r, g, b]) => g > r + 15 && g > b + 25,
  rock: ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) < 28 && r + g + b > 210 && r + g + b < 645,
};

/** What each season alone puts on the map. Snow is near white, autumn leaves are orange, and blossom is pink. */
const SEASON_MARKS = {
  plants: SURFACES.plants,
  blossom: ([r, g, b]) => r > g + 25 && b > g,
  orange: ([r, g, b]) => r > g + 30 && g > b + 30,
  snow: ([r, g, b]) => Math.min(r, g, b) > 170 && Math.max(r, g, b) - Math.min(r, g, b) < 45,
};

/** The share of the pixels between two rows that each kind claims. A pixel goes to the first kind that claims it. */
function shares(kinds, png, [top, bottom] = [0, 1]) {
  const pixels = probe(png);
  const from = Math.floor(top * PROBE.height) * PROBE.width;
  const to = Math.floor(bottom * PROBE.height) * PROBE.width;
  const found = Object.fromEntries(Object.keys(kinds).map((kind) => [kind, 0]));
  for (let i = from; i < to; i++) {
    const rgb = [pixels[i * 3], pixels[i * 3 + 1], pixels[i * 3 + 2]];
    const kind = Object.keys(kinds).find((name) => kinds[name](rgb));
    if (kind) found[kind] += 1 / (to - from);
  }
  return found;
}

function surfaceShares(png, rows) {
  const found = shares(SURFACES, png, rows);
  found.ground = 1 - found.sky;
  return found;
}

/** The pure colors that the outlines of the orders and the chop pins draw, which no light or fog changes. */
const ORDER_RGB = {
  chop: [0xff, 0x7a, 0x1a],
  quarry: [0xc7, 0x7d, 0xff],
  stockpile: [0x2f, 0xd6, 0xc4],
  site: [0x5a, 0xa8, 0xff],
  fits: [0x7d, 0xff, 0x8a],
  blocks: [0xff, 0x4d, 0x8d],
};
const ORDER_TOLERANCE = 24;

/**
 * Counts the pixels of each order color in a screenshot `width` pixels wide, leaving out `skip`, a box in page pixels
 * such as the toolbar, whose buttons wear the same colors.
 */
function orderPixels(png, width, skip) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const counts = Object.fromEntries(Object.keys(ORDER_RGB).map((kind) => [kind, 0]));
  const skipped = (pixel) => {
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    return skip && x >= skip.x && x < skip.x + skip.width && y >= skip.y && y < skip.y + skip.height;
  };
  for (let i = 0; i < pixels.length; i += 3) {
    if (skipped(i / 3)) continue;
    const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
    for (const [kind, color] of Object.entries(ORDER_RGB)) if (distance(rgb, color) < ORDER_TOLERANCE) counts[kind] += 1;
  }
  return counts;
}

function unitPixels(png) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const counts = Object.fromEntries(Object.keys(UNIT_COLORS).map((group) => [group, 0]));
  for (let i = 0; i < pixels.length; i += 3) {
    const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
    for (const [group, matches] of Object.entries(UNIT_COLORS)) if (matches(rgb)) counts[group] += 1;
  }
  return counts;
}

/** Where two screenshots of one size differ by more than `threshold` in some channel: how many pixels, their centroid, and their spread around it, in pixels. */
function changedPixels(pngA, pngB, width, threshold = SETTLER_THRESHOLD, skip = null) {
  const a = ffmpeg(['-i', pngA, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const b = ffmpeg(['-i', pngB, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const xs = [];
  const ys = [];
  for (let i = 0; i < a.length; i += 3) {
    const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (delta <= threshold) continue;
    const px = (i / 3) % width;
    const py = Math.floor(i / 3 / width);
    if (skip && px >= skip.x && px < skip.x + skip.width && py >= skip.y && py < skip.y + skip.height) continue;
    xs.push(px);
    ys.push(py);
  }
  const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;
  const x = mean(xs);
  const y = mean(ys);
  const spread = Math.sqrt(mean(xs.map((px, i) => (px - x) ** 2 + (ys[i] - y) ** 2)));
  return { count: xs.length, x, y, spread };
}

/**
 * Converts a video to a GIF that starts `from` seconds in and is no wider than `width`, and steps its size down until
 * it is under the limit. `crop`, a box in video pixels, keeps only that part of the picture, and `colors` caps the
 * palette of every step. `decimate` drops every frame that repeats the one before and shows each frame that is left
 * once, so a paused stop passes in one frame. With `decimate`, `speed` keeps one of every `speed` frames that are left.
 */
/** The frames of a cut that differ from the frame before, which are the frames the page drew. */
function drawnFrames(video, cutArgs, filters) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', ...cutArgs, '-i', video, '-vf', `${filters}mpdecimate`, '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const counts = [...(result.stderr ?? '').matchAll(/frame=\s*(\d+)/g)];
  if (result.status !== 0 || counts.length === 0) fail(`ffmpeg could not count the drawn frames of ${video}: ${result.stderr ?? result.error}`);
  return Number(counts.at(-1)[1]);
}

function toGif(video, gif, { from = 0, to, spans, width = GIF_STEPS[0].width, crop, colors = 256, speed = 1, decimate = false, frames } = {}) {
  if (spans && !decimate) fail('a clip of several spans needs decimate, which closes the gaps between them');
  if (frames && !decimate) fail('a clip capped at a count of frames needs decimate, which keeps only the frames the page drew');
  const span = to === undefined || spans ? [] : ['-t', (to - from).toFixed(2)];
  const start = spans ? [] : ['-ss', from.toFixed(2)];
  const pick = spans ? `select='${spans.map(([a, b]) => `between(t,${a.toFixed(2)},${b.toFixed(2)})`).join('+')}',` : '';
  const cut = crop ? `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},` : '';
  const drawn = frames ? drawnFrames(video, [...start, ...span], `${pick}${cut}`) : 0;
  const every = Math.max(speed, Math.ceil(drawn / (frames ?? Infinity)));
  if (!GIF_STEPS.some((step) => step.width <= width)) fail(`no GIF step is ${width} px wide or narrower; the narrowest is ${Math.min(...GIF_STEPS.map((step) => step.width))} px`);
  for (const step of GIF_STEPS.filter((step) => step.width <= width)) {
    const pace = decimate ? `mpdecimate,setpts=N/${step.fps * every}/TB,` : speed === 1 ? '' : `setpts=PTS/${speed},`;
    const palette = `${pick}${cut}${pace}fps=${step.fps},scale=${step.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${Math.min(step.colors, colors)}:stats_mode=diff[p];[b][p]paletteuse=dither=none`;
    ffmpeg([...start, ...span, '-i', video, '-vf', palette, gif]);
    if (statSync(gif).size <= GIF_BYTE_LIMIT) break;
  }
}

const clockMinutes = ({ day, time }) => {
  const [hours, minutes] = time.split(':').map(Number);
  return (day - 1) * MINUTES_PER_DAY + hours * 60 + minutes;
};

const clockAt = (minutes) => {
  const pad = (value) => String(value).padStart(2, '0');
  const ofDay = minutes % MINUTES_PER_DAY;
  return { day: Math.floor(minutes / MINUTES_PER_DAY) + 1, time: `${pad(Math.floor(ofDay / 60))}:${pad(ofDay % 60)}` };
};

const clockText = (minutes) => {
  const { day, time } = clockAt(minutes);
  return `day ${day} ${time}`;
};

function createSession(browser, instance, dir, evidence, gpu = false) {
  const check = (name, ok, detail) => evidence.checks.push({ name, ok, detail });
  const capture = (file) => {
    evidence.files.push(file);
    return join(dir, file);
  };
  // The seconds of each page's video at which the game drew its first frame, where a clip cut with no `from` starts.
  const firstDrawn = new WeakMap();
  return {
    check,

    /**
     * Every page opens with `?clock=paused`, so its clock is paused at tick 0, 08:00 on day 1, before the first step.
     * `noon` then runs it to 12:00 on day 1, `paused` leaves it at 08:00, and `running` starts it at 1x there. `player`
     * opens the page as a player does, without the setting, with the clock running from the first frames.
     */
    async open(viewport, { record = false, search = '', clock = 'noon' } = {}) {
      const start = {
        noon: (page) => this.reach(page, { day: 1, time: '12:00' }),
        paused: () => {},
        running: (page) => page.keyboard.press('Space'),
        player: () => {},
      }[clock];
      if (!start) fail(`open cannot start the clock as "${clock}"; use noon, paused, running, or player`);
      const context = await browser.newContext({
        viewport,
        ...(record && { recordVideo: { dir, size: viewport } }),
      });
      await context.addInitScript(countDraws);
      await context.addInitScript(gpu ? timeFrames : paceFramesToTheGpu);
      const page = await context.newPage();
      const created = Date.now();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
      const url = new URL(instance.url + search);
      if (clock !== 'player') url.searchParams.set('clock', 'paused');
      await page.goto(url.href);
      await this.settle(page);
      await page.getByRole('status', { name: 'Date' }).filter({ hasText: /^Day / }).waitFor();
      if (!gpu) firstDrawn.set(page, ((await (await page.waitForFunction(() => window.firstFrameAt)).jsonValue()) - created) / 1000);
      if (clock !== 'player') {
        await page.getByRole('button', { name: 'Pause', exact: true, pressed: true }).waitFor();
        const opened = await this.gameMinutes(page);
        if (opened !== OPENING_MINUTE) fail(`the page opened at ${clockText(opened)}, not paused at ${clockText(OPENING_MINUTE)}`);
      }
      await start(page);
      return { context, page, errors, since: () => (Date.now() - created) / 1000 };
    },

    async settle(page, frames = 2) {
      await page.locator(WORLD).waitFor();
      const drawn = page.evaluate((count) => new Promise((done) => {
        const next = (left) => (left === 0 ? done() : requestAnimationFrame(() => next(left - 1)));
        next(count);
      }), frames);
      let timer;
      const noFrame = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new VerifyError(`the page ran no frame for ${NO_FRAME_MS / 1000} s`)), NO_FRAME_MS);
      });
      await Promise.race([drawn, noFrame]).finally(() => clearTimeout(timer));
    },

    async gameMinutes(page) {
      const panel = await page.getByRole('region', { name: 'Clock' }).textContent();
      const read = /^(\d\d):(\d\d)Day (\d+) /.exec(panel);
      if (!read) fail(`the clock panel reads "${panel}", not a time and a day`);
      return clockMinutes({ day: Number(read[3]), time: `${read[1]}:${read[2]}` });
    },

    async pause(page) {
      await page.keyboard.press('Space');
      await page.getByRole('button', { name: 'Pause', exact: true, pressed: true }).waitFor();
    },

    /**
     * Runs the clock to the first tick of a game minute and pauses it there, by the worker's `pauseAt`. `speed` is the
     * key of the speed it runs at, 8x unless a clip wants the motion slower, and it presses the key again when the alarm
     * of a shambler drops the clock to 1x on the way, unless `speedAgain` is false. A settlement that dies out on the way stops the clock itself, and
     * `reach` returns there.
     */
    async reach(page, target, { speed = '4', speedAgain = true } = {}) {
      const wanted = clockMinutes(target);
      const paused = page.getByRole('button', { name: 'Pause', exact: true, pressed: true });
      const diedOut = page.getByRole('alertdialog', { name: 'The settlement has died out' });
      const from = await this.gameMinutes(page);
      if (from === wanted && (await paused.isVisible())) return;
      if (from >= wanted) fail(`the clock reads ${clockText(from)}, so it cannot be run to ${clockText(wanted)}`);
      const fastest = FASTEST_SPEED * GAME_MINUTES_PER_SECOND_AT_1X;
      const deadline = Date.now() + (2 * (wanted - from) * 1000) / fastest + 60_000;
      const [worker] = page.workers();
      if (!worker) fail('the page runs no simulation worker');
      await worker.evaluate((tick) => self.dispatchEvent(new MessageEvent('message', { data: { kind: 'pauseAt', tick } })), tickAt(wanted));
      await page.keyboard.press(speed);
      const dropped = page.getByRole('button', { name: 'Speed 1×', exact: true, pressed: true });
      while ((await this.gameMinutes(page)) !== wanted || !(await paused.isVisible())) {
        if (await diedOut.isVisible()) return;
        if (speedAgain && speed !== '1' && !(await paused.isVisible()) && (await dropped.isVisible())) await page.keyboard.press(speed);
        if (Date.now() > deadline) fail(`the clock did not stop at ${clockText(wanted)} in time; it reads ${clockText(await this.gameMinutes(page))}`);
        await page.waitForTimeout(20);
      }
      await this.settle(page);
    },

    /**
     * Steps the paused clock `every` game minutes and calls `read` at each stop, from the stop it stands at, until
     * `read` returns a value or the clock reaches `until`. Returns that value, or null at `until`, or null when a stop
     * leaves the clock where it was, as a settlement that died out does.
     */
    async runUntil(page, read, { every, until }) {
      const last = clockMinutes(until);
      for (;;) {
        const value = await read();
        if (value) return value;
        const now = await this.gameMinutes(page);
        if (now >= last) return null;
        await this.reach(page, clockAt(Math.min(now + every, last)));
        if ((await this.gameMinutes(page)) === now) return (await read()) || null;
      }
    },

    /** Steps the clock `every` game minutes until a site's label is gone, and returns the minute of that stop. */
    async labelGone(page, name, { every, until }) {
      const gone = await this.runUntil(page, async () => (await page.getByRole('status', { name }).count()) === 0 && this.gameMinutes(page), { every, until });
      if (gone === null) fail(`the ${name} still stood at ${clockText(await this.gameMinutes(page))}`);
      await this.settle(page);
      return gone;
    },

    async screenshot(page, label) {
      const path = capture(`${label}.png`);
      await this.settle(page);
      await page.screenshot({ path });
      return path;
    },

    async still(page) {
      let last = await page.screenshot();
      for (let attempt = 0; attempt < 60; attempt++) {
        await page.waitForTimeout(250);
        await this.settle(page);
        const next = await page.screenshot();
        if (next.equals(last)) return;
        last = next;
      }
      check('the view comes to rest', false, 'two screenshots a drawn frame apart still differ after 60 tries');
    },

    async drawsPerFrame(page) {
      return page.evaluate(async () => {
        const frames = 10;
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        await frame();
        const { calls, triangles } = window.drawsSent;
        for (let drawn = 0; drawn < frames; drawn++) await frame();
        return { calls: (window.drawsSent.calls - calls) / frames, triangles: Math.round((window.drawsSent.triangles - triangles) / frames) };
      });
    },

    async frameWork(page, ms) {
      if (!gpu) fail('only a scenario marked `gpu` times its frames, because headless Chromium draws on the CPU');
      await page.evaluate(() => (window.frameCosts.length = 0));
      await page.waitForTimeout(ms);
      const costs = await page.evaluate(() => window.frameCosts.slice());
      if (costs.length === 0) fail(`the page drew no frame in ${ms} ms`);
      return { frames: costs.length, mean: costs.reduce((sum, cost) => sum + cost, 0) / costs.length, perSecond: (costs.length * 1000) / ms };
    },

    async hold(page, key, ms, frames = 2) {
      await page.keyboard.down(key);
      // The game reads a held key only in a drawn frame, and under load one frame can take longer than `ms`.
      await Promise.all([page.waitForTimeout(ms), this.settle(page, frames)]);
      await page.keyboard.up(key);
    },

    async drag(page, from, to, button = 'left') {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down({ button });
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up({ button });
    },

    async finishClip(context, page, label, cut) {
      await this.finishClips(context, page, [{ label, ...cut }]);
    },

    async finishClips(context, page, cuts) {
      await page.close();
      await context.close();
      const video = await page.video().path();
      for (const { label, ...cut } of cuts) {
        const gif = capture(`${label}.gif`);
        toGif(video, gif, { from: firstDrawn.get(page), ...cut });
        const bytes = statSync(gif).size;
        check(`${label}.gif stays under 8 MB`, bytes <= GIF_BYTE_LIMIT, `${(bytes / 1e6).toFixed(1)} MB`);
      }
      rmSync(video);
    },

    difference,
    unitPixels,
    orderPixels,

    expectShares(name, kinds, png, { atLeast = {}, atMost = {} }, rows) {
      const found = shares(kinds, png, rows);
      const percent = (share) => `${(share * 100).toFixed(1)}%`;
      const seen = [
        ...Object.entries(atLeast).map(([kind, least]) => `${kind} ${percent(found[kind])} of at least ${percent(least)}`),
        ...Object.entries(atMost).map(([kind, most]) => `${kind} ${percent(found[kind])} of at most ${percent(most)}`),
      ];
      const ok =
        Object.entries(atLeast).every(([kind, least]) => found[kind] >= least) &&
        Object.entries(atMost).every(([kind, most]) => found[kind] <= most);
      check(name, ok, seen.join(', '));
    },

    expectChanged(name, before, after) {
      const moved = difference(before, after);
      check(name, moved > 2, `mean pixel difference ${moved.toFixed(2)}, needs more than 2`);
    },

    expectUnchanged(name, before, after) {
      const moved = difference(before, after);
      check(name, moved < 0.2, `mean pixel difference ${moved.toFixed(2)}, needs less than 0.2`);
    },

    // The box, in probe pixels and with a margin, of the region with this accessible name.
    async coverOf(page, region) {
      const box = await page.getByRole('region', { name: region }).boundingBox();
      const { width, height } = page.viewportSize();
      const across = PROBE.width / width;
      const down = PROBE.height / height;
      return {
        region,
        left: Math.max(0, Math.floor((box.x - COVER_MARGIN) * across)),
        top: Math.max(0, Math.floor((box.y - COVER_MARGIN) * down)),
        right: Math.min(PROBE.width, Math.ceil((box.x + box.width + COVER_MARGIN) * across)),
        bottom: Math.min(PROBE.height, Math.ceil((box.y + box.height + COVER_MARGIN) * down)),
      };
    },

    expectSameOutside(name, before, after, cover, limit) {
      const moved = difference(before, after, cover);
      check(name, moved < limit, `mean pixel difference ${moved.toFixed(3)} outside the ${cover.region} region, needs less than ${limit}`);
    },

    expectSurfaces(name, png, minimums, rows) {
      const shares = surfaceShares(png, rows);
      const seen = Object.entries(minimums).map(
        ([surface, minimum]) => `${surface} ${(shares[surface] * 100).toFixed(1)}% of at least ${minimum * 100}%`,
      );
      const enough = Object.entries(minimums).every(([surface, minimum]) => shares[surface] >= minimum);
      check(name, enough, seen.join(', '));
    },

    async expectFillsViewport(page, viewport) {
      const box = await page.locator(WORLD).boundingBox();
      const fills = box?.x === 0 && box.y === 0 && box.width === viewport.width && box.height === viewport.height;
      check(`world fills ${viewport.width}x${viewport.height}`, fills, JSON.stringify(box));
    },
  };
}

const WIDE = { width: 1280, height: 720 };
const CENTER = { x: WIDE.width / 2, y: WIDE.height / 2 };
const CLIP = { width: 960, height: 540 };
/**
 * The URL setting that opens the camp with enough food for the settlers to live to winter, for the scenarios that
 * run past the dusk of day 6, when the 24 food of a new game have run out and every settler has starved. A player
 * opens the game without it.
 */
const FED = '?food=200';
const SEEDS = ['7', '2026'];
/** The game opens with 8 settlers. This opens it with the benchmark load of 1500 villagers and 3000 monsters instead. */
const SWARM = '?swarm=on';
/** Deer move between two pictures a check compares, so a page whose check needs the same scene twice leaves them out. */
const NO_DEER = 'deer=off';
/** No stray on any night, for a page whose checks of the settlers at the fire predate the strays. */
const NO_STRAYS = 'strays=off';
/** One wheel turn of this many pixels zooms the opening view in on the camp. A wheel zoom lands on the same view on every run. */
const SETTLER_VIEW_WHEEL = -900;
/** A pixel differs between the settlers and the bare map when one of its channels differs by more than this. */
const SETTLER_THRESHOLD = 25;
/** At the camp zoom, a tile is about 20 pixels wide. The settlers' spots lie 1.5 tiles from the camp center. */
const SETTLER_GATHERED_SPREAD = 40;
/** The camera opens looking at the map center, and the camp is the walkable tile nearest it. */
const SETTLER_CAMP_OFF_CENTER = 60;
/**
 * A settler is 1.1 m tall and wears a tunic between its hair and its legs. At the camp zoom the 8 tunics showed 185
 * villager pixels at 15:00, and the bare map 7. The limits are the same shares of those readings as 400 and 50 were of
 * the 486 pixels that 8 settlers of 1.75 m in one color showed.
 */
const SETTLER_TUNICS = { least: 150, bareMost: 20 };
/** Between 21:00 and 04:30 the light changes the shading of the settlers, so the outline they leave moves by a few pixels. */
const SETTLER_STAYED = 10;
/**
 * The flame of the camp's fire, in clip pixels of the opening view on seed 7. The sun does not light the flame, and its
 * red and orange are a monster's colors by day, so a check that no unit glows at night leaves this box out. At midnight
 * the flame held 53 monster-colored pixels between (465, 254) and (489, 265).
 */
const OPENING_FIRE = { x: 448, y: 240, width: 60, height: 40 };
const OPENS_AT = clockMinutes({ day: 1, time: '08:00' });
/** The sun rises and sets at these times through the spring. */
const DAWN = '04:48';
const DUSK = '19:12';
/** The moon's blue takes over from the sunset's orange this many game minutes after dusk, and gives way as long before dawn. */
const BLUE_LAG = 20;
/**
 * The daylight stops this many game minutes either side of the moments the map turns blue and back. Each point of
 * night share moves dusk and dawn by 7.2 minutes, so a night share more than about 4 points off 40% puts a stop on the
 * wrong side.
 */
const BESIDE_TWILIGHT = 30;
/** The sun has set by this time in winter and is still up in summer. */
const EVENING = '18:30';
/** The rows of a picture below the horizon of the opening view, where the season checks read the map. */
const BELOW_HORIZON_ROWS = [0.35, 1];
/**
 * The share of the map, below the horizon, that each season must and must not color at noon. The shares of plants,
 * orange, and snow are read on the small probe picture. Blossom grows in groves of one kind of tree, and a crown is
 * smaller than a probe pixel, so `blossom` is the share of the pixels of the full picture. On seed 7 the spring read
 * 1.03%, and summer, autumn, and winter 0.06%, 0.03%, and 0.03%. Spring needs four times what the others may show.
 */
const SEASON_LOOKS = [
  { season: 'Spring', atLeast: { plants: 0.4 }, atMost: { orange: 0.02, snow: 0.02 }, blossom: { atLeast: 0.006 } },
  { season: 'Summer', atLeast: { plants: 0.4 }, atMost: { orange: 0.02, snow: 0.02 }, blossom: { atMost: 0.0015 } },
  { season: 'Autumn', atLeast: { orange: 0.15 }, atMost: { plants: 0.2, snow: 0.02 }, blossom: { atMost: 0.0015 } },
  { season: 'Winter', atLeast: { snow: 0.3 }, atMost: { plants: 0.02, orange: 0.02 }, blossom: { atMost: 0.0015 } },
];

const SCENARIOS = {
  async window(session) {
    const narrow = { width: 960, height: 600 };
    const { context, page, errors, since } = await session.open(WIDE, { record: true });
    await session.still(page);
    const atNoon = since();
    await session.expectFillsViewport(page, WIDE);
    const wide = await session.screenshot(page, 'window-1280x720');
    session.expectSurfaces('the map fills the 1280x720 window', wide, { plants: 0.3 });
    await page.setViewportSize(narrow);
    await session.settle(page);
    await session.still(page);
    await session.expectFillsViewport(page, narrow);
    const small = await session.screenshot(page, 'window-960x600');
    session.expectSurfaces('the map fills the 960x600 window', small, { plants: 0.3 });
    await page.setViewportSize(WIDE);
    await session.settle(page);
    await session.still(page);
    await session.finishClip(context, page, 'window-resize', { from: atNoon, width: 640 });
    session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
  },

  async terrain(session) {
    const errors = [];
    const view = async (search, label, wholeMap = false) => {
      const opened = await session.open(WIDE, { search });
      await session.still(opened.page);
      const close = await session.screenshot(opened.page, label);
      let far = null;
      if (wholeMap) {
        await session.hold(opened.page, 'KeyX', 2500);
        await session.still(opened.page);
        far = await session.screenshot(opened.page, `${label}-whole-map`);
      }
      await opened.context.close();
      errors.push(...opened.errors);
      return { close, far };
    };

    const [first, second] = SEEDS;
    const a = await view(`?seed=${first}&swarm=off`, `terrain-seed-${first}`, true);
    const b = await view(`?seed=${second}&swarm=off`, `terrain-seed-${second}`, true);
    const again = await view(`?seed=${first}&swarm=off`, `terrain-seed-${first}-again`);
    const unseeded = await view('?swarm=off', 'terrain-no-seed');
    const worded = await view('?seed=winter&swarm=off', 'terrain-seed-winter');

    const kinds = { water: 0.01, plants: 0.15, rock: 0.003 };
    session.expectSurfaces(`seed ${first} shows water, plants, and rock`, a.far, kinds);
    session.expectSurfaces(`seed ${second} shows water, plants, and rock`, b.far, kinds);
    session.expectChanged(`seeds ${first} and ${second} draw different maps`, a.close, b.close);
    session.expectUnchanged(`seed ${first} draws the same map again`, a.close, again.close);
    session.expectUnchanged(`no seed draws the default seed ${first}`, a.close, unseeded.close);
    session.expectChanged('a word is a seed too', a.close, worded.close);
    session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
  },

  async camera(session) {
    const flight = await session.open(CLIP, { record: true, clock: 'paused' });
    await session.hold(flight.page, 'KeyD', 800);
    await session.drag(flight.page, { x: 620, y: 220 }, { x: 380, y: 360 });
    await session.hold(flight.page, 'KeyQ', 1000);
    await session.drag(flight.page, { x: 380, y: 230 }, { x: 560, y: 290 }, 'right');
    for (let notch = 0; notch < 5; notch++) {
      await flight.page.mouse.wheel(0, -200);
      await flight.page.waitForTimeout(120);
    }
    await flight.page.waitForTimeout(400);
    await session.hold(flight.page, 'KeyX', 900);
    await flight.page.waitForTimeout(500);
    await session.finishClip(flight.context, flight.page, 'camera-flight');

    const { context, page, errors } = await session.open(WIDE, { search: '?swarm=off' });
    await session.still(page);
    let shots = 0;
    const shoot = (label) => session.screenshot(page, `camera-${String(++shots).padStart(2, '0')}-${label}`);
    let before = await shoot('start');
    const moves = [
      ['a held D key pans', 'pan-key', () => session.hold(page, 'KeyD', 600)],
      ['a drag pans', 'pan-drag', () => session.drag(page, { x: 800, y: 300 }, { x: 500, y: 450 })],
      ['a held Q key turns', 'turn-key', () => session.hold(page, 'KeyQ', 600)],
      ['a right-drag turns and tilts', 'turn-drag', () => session.drag(page, { x: 500, y: 300 }, { x: 700, y: 380 }, 'right')],
      ['a held F key tilts', 'tilt-key', () => session.hold(page, 'KeyF', 600)],
      ['a held Z key zooms', 'zoom-key', () => session.hold(page, 'KeyZ', 600)],
      ['the wheel zooms', 'zoom-wheel', async () => {
        await page.mouse.move(CENTER.x, CENTER.y);
        await page.mouse.wheel(0, 400);
      }],
    ];
    for (const [name, label, move] of moves) {
      await move();
      await session.still(page);
      const after = await shoot(label);
      session.expectChanged(name, before, after);
      before = after;
    }

    await session.hold(page, 'KeyX', 4000);
    await session.still(page);
    const farthest = await shoot('farthest');
    session.expectSurfaces('the sea shows around the island at the farthest view', farthest, { water: SEA_AROUND_THE_ISLAND });
    await page.mouse.wheel(0, 2000);
    await session.hold(page, 'KeyX', 1000);
    await session.still(page);
    session.expectUnchanged('zooming out stops at the farthest view', farthest, await shoot('farthest-again'));

    await session.hold(page, 'KeyW', 4000);
    await session.still(page);
    let edge = await shoot('map-edge');
    session.expectChanged('the camera reaches the map edge', farthest, edge);
    let rested = false;
    for (let leg = 0; leg < CORNER_LEGS.count && !rested; leg++) {
      await session.hold(page, 'KeyW', 0, CORNER_LEGS.frames);
      await session.still(page);
      const next = await shoot('map-edge');
      rested = session.difference(edge, next) < 0.2;
      edge = next;
    }
    session.check(
      'panning stops in a corner of the map',
      rested,
      rested ? 'the view stopped while W stayed held' : `the view still moved after ${CORNER_LEGS.count} legs of ${CORNER_LEGS.frames} drawn frames of W`,
    );
    session.expectSurfaces('the map stays in view at its corner', edge, { plants: 0.05 });

    await page.mouse.wheel(0, READ_WHEELS.near);
    await session.hold(page, 'KeyF', 6000);
    await session.still(page);
    const nearest = await shoot('nearest');
    await page.mouse.wheel(0, -2000);
    await session.hold(page, 'KeyZ', 1000);
    await session.hold(page, 'KeyF', 1000);
    await session.still(page);
    session.expectUnchanged('zooming in and tilting stop at the lowest view', nearest, await shoot('nearest-again'));
    await context.close();

    const low = await session.open(WIDE, { search: '?swarm=off' });
    await low.page.mouse.move(CENTER.x, CENTER.y);
    await low.page.mouse.wheel(0, READ_WHEELS.far);
    await session.hold(low.page, 'KeyF', 6000);
    await session.still(low.page);
    const horizon = await session.screenshot(low.page, `camera-${String(++shots).padStart(2, '0')}-horizon`);
    session.expectSurfaces('the sky shows at the horizon of the farthest and lowest view', horizon, { sky: SKY_AT_THE_HORIZON });
    await session.hold(low.page, 'KeyZ', 5000);
    await session.hold(low.page, 'KeyF', 3000);
    await low.page.mouse.wheel(0, -2000);
    await session.hold(low.page, 'KeyF', 1000);
    for (const leg of ['one', 'two', 'three', 'four']) {
      await session.hold(low.page, 'KeyS', LOW_FLIGHT_LEG_MS);
      await session.hold(low.page, 'KeyQ', 500);
      await session.still(low.page);
      const shot = await session.screenshot(low.page, `camera-${String(++shots).padStart(2, '0')}-low-flight-${leg}`);
      session.expectSurfaces(`the ground fills the lower view on low flight ${leg}`, shot, { ground: 0.9 }, [0.6, 1]);
    }
    await low.context.close();
    const seen = [...flight.errors, ...errors, ...low.errors];
    session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
  },

  async clock(session) {
    const panels = async (page) => ({
      clock: await page.getByRole('region', { name: 'Clock' }).boundingBox(),
      controls: await page.getByRole('complementary', { name: 'Camera controls' }).boundingBox(),
    });
    const expectApart = async (page, viewport) => {
      const { clock, controls } = await panels(page);
      const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
      const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      const ok = inside(clock) && inside(controls) && disjoint(clock, controls);
      session.check(`the clock and the camera controls fit apart at ${viewport.width}x${viewport.height}`, ok, `clock ${JSON.stringify(clock)}, controls ${JSON.stringify(controls)}`);
    };

    const { context, page, errors, since } = await session.open(WIDE, { record: true, clock: 'player' });
    const openedAt = await session.gameMinutes(page);
    const latest = OPENS_AT + since() * GAME_MINUTES_PER_SECOND_AT_1X + 1;
    const date = page.getByRole('status', { name: 'Date' });
    const time = page.getByRole('timer', { name: 'Time of day' });
    const controls = page.getByRole('group', { name: 'Game speed' });
    const buttons = {
      Pause: controls.getByRole('button', { name: 'Pause', exact: true }),
      ...Object.fromEntries([1, 2, 4, 8].map((speed) => [`Speed ${speed}×`, controls.getByRole('button', { name: `Speed ${speed}×` })])),
    };

    const click = async (button) => {
      const box = await button.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    const gameMinutes = () => session.gameMinutes(page);
    const pressedButtons = async () => {
      const states = await Promise.all(Object.entries(buttons).map(async ([name, button]) => [name, await button.getAttribute('aria-pressed')]));
      return states.filter(([, state]) => state === 'true').map(([name]) => name).join(', ');
    };
    const expectPressed = async (...names) => {
      const wanted = names.join(', ');
      let pressed = await pressedButtons();
      for (let polls = 0; polls < 20 && pressed !== wanted; polls++) {
        await page.waitForTimeout(100);
        pressed = await pressedButtons();
      }
      session.check(`pressed: ${names.join(' and ')}`, pressed === wanted, `aria-pressed on ${pressed || 'nothing'}`);
    };
    const expectRate = async (label, speed, ms) => {
      const before = await gameMinutes();
      const start = Date.now();
      await page.waitForTimeout(ms);
      const after = await gameMinutes();
      const seconds = (Date.now() - start) / 1000;
      const rate = (after - before) / seconds;
      const expected = speed * GAME_MINUTES_PER_SECOND_AT_1X;
      const ok = speed === 0 ? after === before : Math.abs(rate / expected - 1) < 0.25;
      session.check(`${label} runs ${expected} game minutes per second`, ok, `${before} to ${after} game minutes in ${seconds.toFixed(2)} s, ${rate.toFixed(1)} per second`);
    };

    const opening = await date.textContent();
    session.check('opens on the first day of spring', opening === 'Day 1 · Early Spring · Year 1', `date "${opening}", time "${await time.textContent()}"`);
    session.check(
      'opens at 08:00 in the morning',
      openedAt >= OPENS_AT && openedAt <= latest,
      `the first reading is ${clockText(openedAt)}, and a clock that started at 08:00 reads no later than ${clockText(Math.floor(latest))} by then`,
    );
    await expectPressed('Speed 1×');
    await expectApart(page, WIDE);
    await expectRate('1×', 1, 4000);
    await session.screenshot(page, 'clock-1x');

    await click(buttons['Speed 2×']);
    await expectPressed('Speed 2×');
    await expectRate('2× by pointer', 2, 4000);

    await page.keyboard.press('3');
    await expectPressed('Speed 4×');
    await expectRate('4× by the 3 key', 4, 4000);

    await page.keyboard.press('4');
    await expectPressed('Speed 8×');
    await expectRate('8× by the 4 key', 8, 3000);

    await page.keyboard.press('Space');
    await expectPressed('Pause', 'Speed 8×');
    const paused = await session.screenshot(page, 'clock-paused');
    await expectRate('pause by Space', 0, 2500);
    session.expectUnchanged('nothing on screen moves while paused', paused, await session.screenshot(page, 'clock-paused-later'));

    const heldAt = await time.textContent();
    await session.hold(page, 'KeyW', 600);
    await session.still(page);
    session.expectChanged('the W key still moves the camera while paused', paused, await session.screenshot(page, 'clock-paused-camera-moved'));
    await expectPressed('Pause', 'Speed 8×');
    const stillAt = await time.textContent();
    session.check('the camera keys leave the clock alone', stillAt === heldAt, `time "${heldAt}" before W, "${stillAt}" after`);

    for (let presses = 0; presses < 6 && !(await buttons.Pause.evaluate((node) => node === document.activeElement)); presses++) {
      await page.keyboard.press('Tab');
    }
    await page.keyboard.press('Enter');
    await expectPressed('Speed 8×');
    await expectRate('resume by Tab and Enter on Pause', 8, 3000);

    await date.filter({ hasText: /^Day 2 / }).waitFor({ timeout: 60_000 });
    const nextDay = await date.textContent();
    session.check('the date turns to the second day at 8×', nextDay === 'Day 2 · Mid Spring · Year 1', `date "${nextDay}", time "${await time.textContent()}"`);
    await page.waitForTimeout(1500);
    await click(buttons.Pause);
    await expectPressed('Pause', 'Speed 8×');
    await session.screenshot(page, 'clock-day-2');
    await session.finishClip(context, page, 'clock-speeds');

    const narrow = { width: 960, height: 600 };
    const small = await session.open(narrow);
    await session.still(small.page);
    await expectApart(small.page, narrow);
    await session.screenshot(small.page, 'clock-960x600');
    await small.context.close();
    const seen = [...errors, ...small.errors];
    session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
  },

  async daylight(session) {
    const { context, page, errors, since } = await session.open(CLIP, { record: true, clock: 'running', search: SWARM });
    await page.keyboard.press('4');
    const fastFrom = since();
    const end = (await session.gameMinutes(page)) + MINUTES_PER_DAY;
    const deadline = Date.now() + 120_000;
    for (let now = await session.gameMinutes(page); now < end; now = await session.gameMinutes(page)) {
      if (Date.now() > deadline) fail(`the clock reached only ${clockText(now)} in two minutes at 8×`);
      await page.waitForTimeout(250);
    }
    await session.pause(page);
    await session.finishClip(context, page, 'day-at-8x', { from: fastFrom, width: 640 });

    const paused = await session.open(CLIP, { clock: 'paused', search: SWARM });
    const turnsBlue = clockMinutes({ day: 1, time: DUSK }) + BLUE_LAG;
    const turnsBack = clockMinutes({ day: 2, time: DAWN }) - BLUE_LAG;
    const stops = Object.entries({
      morning: { when: { day: 1, time: '09:00' }, side: 'day' },
      noon: { when: { day: 1, time: '12:00' }, side: 'day' },
      afternoon: { when: { day: 1, time: '15:00' }, side: 'day' },
      'before-dusk': { when: clockAt(turnsBlue - BESIDE_TWILIGHT), side: 'day', twilight: true },
      'after-dusk': { when: clockAt(turnsBlue + BESIDE_TWILIGHT), side: 'night', twilight: true },
      midnight: { when: { day: 2, time: '00:00' }, side: 'night' },
      'before-dawn': { when: clockAt(turnsBack - BESIDE_TWILIGHT), side: 'night', twilight: true },
      'after-dawn': { when: clockAt(turnsBack + BESIDE_TWILIGHT), side: 'day', twilight: true },
    }).map(([name, stop]) => ({ name, ...stop }));
    for (const [index, stop] of stops.entries()) {
      await session.reach(paused.page, stop.when);
      await session.still(paused.page);
      stop.png = await session.screenshot(paused.page, `day-${index + 1}-${stop.name}`);
      const color = meanColorOutside(stop.png, CLIP, await interfaceBoxes(paused.page));
      stop.light = brightness(color);
      stop.blue = blueness(color);
    }
    await paused.context.close();
    errors.push(...paused.errors);
    const at = Object.fromEntries(stops.map((stop) => [stop.name, stop]));

    const lit = session.unitPixels(at.noon.png);
    const unlit = session.unitPixels(at.midnight.png);
    session.check(
      'villagers and monsters show their colors at noon',
      lit.villagers >= 200 && lit.monsters >= 200,
      `${lit.villagers} villager pixels and ${lit.monsters} monster pixels, needs 200 of each`,
    );
    const atFire = (kind) => pixelsIn(at.midnight.png, CLIP.width, OPENING_FIRE, UNIT_COLORS[kind]).count;
    const away = { villagers: unlit.villagers - atFire('villagers'), monsters: unlit.monsters - atFire('monsters') };
    session.check(
      'no villager or monster glows at midnight, away from the flame of the camp',
      away.villagers < 50 && away.monsters < 50,
      `${away.villagers} villager pixels and ${away.monsters} monster pixels in their daylight colors outside the fire's box, needs fewer than 50 of each; the box holds ${atFire('villagers')} and ${atFire('monsters')}`,
    );

    const day = stops.filter((stop) => stop.side === 'day' && !stop.twilight);
    const night = stops.filter((stop) => stop.side === 'night');
    const range = (group) => {
      const lights = group.map((stop) => stop.light);
      return { least: Math.min(...lights), most: Math.max(...lights), times: group.map((stop) => stop.when.time).join(', ') };
    };
    const [byDay, byNight] = [range(day), range(night)];
    const levels = `${byDay.times} read ${byDay.least.toFixed(0)} to ${byDay.most.toFixed(0)}, ${byNight.times} read ${byNight.least.toFixed(0)} to ${byNight.most.toFixed(0)}, on a scale of 255`;
    session.check('the day is more than twice as bright as the night', byDay.least > 2 * byNight.most, levels);
    session.check('the night stays light enough to see the map', byNight.least >= 20, levels);

    const halfway = (at.noon.blue + at.midnight.blue) / 2;
    const readings = stops
      .filter((stop) => stop.twilight)
      .map(({ when, side, blue }) => ({ time: when.time, side, blue, seen: blue > halfway ? 'night' : 'day' }));
    session.check(
      `a spring night lasts from ${DUSK} to ${DAWN}, 40% of the day`,
      readings.every(({ side, seen }) => side === seen),
      `night has more blue for each part of red than ${halfway.toFixed(2)}, halfway between noon and midnight; ` +
        readings.map(({ time, side, blue, seen }) => `${time} has ${blue.toFixed(2)}, ${seen}, needs ${side}`).join('; '),
    );
    session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
  },

  async seasons(session) {
    const { context, page, errors } = await session.open(WIDE, { clock: 'paused', search: '?swarm=off' });
    const date = page.getByRole('status', { name: 'Date' });
    const evening = {};
    const below = { x: 0, y: Math.floor(BELOW_HORIZON_ROWS[0] * WIDE.height), width: WIDE.width, height: WIDE.height - Math.floor(BELOW_HORIZON_ROWS[0] * WIDE.height) };
    let lastNoon = null;
    for (const [index, { season, atLeast, atMost, blossom }] of SEASON_LOOKS.entries()) {
      const day = 3 * index + 1;
      const stops = { noon: { day, time: '12:00' }, evening: { day, time: EVENING }, midnight: { day: day + 1, time: '00:00' } };
      const shots = {};
      for (const [stop, when] of Object.entries(stops)) {
        await session.reach(page, when);
        await session.still(page);
        shots[stop] = await session.screenshot(page, `season-${index + 1}-${season.toLowerCase()}-${stop}`);
        const read = await date.textContent();
        session.check(`the date reads ${season} at ${clockText(clockMinutes(when))}`, read.includes(season), `date "${read}"`);
      }

      session.expectShares(`${season} colors the map at noon`, SEASON_MARKS, shots.noon, { atLeast, atMost }, BELOW_HORIZON_ROWS);
      const pink = pixelsIn(shots.noon, WIDE.width, below, SEASON_MARKS.blossom).count / (below.width * below.height);
      const percent = (share) => `${(share * 100).toFixed(2)}%`;
      session.check(
        blossom.atLeast ? `${season} is in blossom at noon` : `nothing is in blossom at noon in ${season}`,
        blossom.atLeast ? pink >= blossom.atLeast : pink <= blossom.atMost,
        `blossom colors ${percent(pink)} of the pixels below the horizon, needs ${blossom.atLeast ? `at least ${percent(blossom.atLeast)}` : `at most ${percent(blossom.atMost)}`}`,
      );
      if (lastNoon) session.expectChanged(`${season} looks different from the season before it`, lastNoon, shots.noon);
      lastNoon = shots.noon;

      const noon = meanColor(shots.noon);
      const midnight = meanColor(shots.midnight);
      const dusk = meanColor(shots.evening);
      evening[season] = { kept: brightness(dusk) / brightness(noon), blue: blueness(dusk), halfway: (blueness(noon) + blueness(midnight)) / 2 };
      session.check(
        `midnight in ${season} is dark, cold, and light enough to see the map`,
        brightness(midnight) < 0.6 * brightness(noon) &&
          brightness(midnight) >= 20 &&
          blueness(midnight) > 1.5 * blueness(noon),
        `midnight is ${brightness(midnight).toFixed(0)} against ${brightness(noon).toFixed(0)} at noon, on a scale of 255, and has ${blueness(midnight).toFixed(2)} times as much blue as red against ${blueness(noon).toFixed(2)} at noon`,
      );
    }
    const { Summer, Winter } = evening;
    session.check(
      `at ${EVENING} it is still day in summer and already night in winter`,
      Summer.blue < Summer.halfway && Winter.blue > Winter.halfway && Summer.kept > Winter.kept,
      `the summer evening has ${Summer.blue.toFixed(2)} parts of blue for each of red, needs less than ${Summer.halfway.toFixed(2)}, halfway between its noon and its midnight; ` +
        `the winter evening has ${Winter.blue.toFixed(2)}, needs more than ${Winter.halfway.toFixed(2)}; ` +
        `the summer evening keeps ${(Summer.kept * 100).toFixed(0)}% of its noon brightness and the winter evening ${(Winter.kept * 100).toFixed(0)}%, needs more in summer`,
    );
    await context.close();
    session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
  },
};

SCENARIOS.swarm = async (session) => {
  const seen = [];
  const pressed = (page, name) => page.getByRole('button', { name, exact: true, pressed: true }).waitFor();

  const flight = await session.open(CLIP, { record: true, clock: 'running', search: SWARM });
  await flight.page.keyboard.press('4');
  await pressed(flight.page, 'Speed 8×');
  await flight.page.waitForTimeout(5000);
  await session.hold(flight.page, 'KeyX', 1200);
  await flight.page.waitForTimeout(5000);
  await session.finishClip(flight.context, flight.page, 'swarm-8x');
  seen.push(...flight.errors);

  const { context, page, errors } = await session.open(WIDE, { search: SWARM });
  await session.still(page);
  const before = await session.screenshot(page, 'swarm-paused');
  const counted = session.unitPixels(before);
  session.check('villagers and monsters both show', counted.villagers >= 500 && counted.monsters >= 500, `${counted.villagers} villager pixels and ${counted.monsters} monster pixels, needs 500 of each`);
  await page.waitForTimeout(2000);
  session.expectUnchanged('the swarm holds still while the clock is paused', before, await session.screenshot(page, 'swarm-paused-later'));

  await session.reach(page, { day: 2, time: '12:00' });
  await session.still(page);
  session.expectChanged('the swarm moves while the clock runs', before, await session.screenshot(page, 'swarm-a-day-later'));
  await context.close();
  seen.push(...errors);

  const bare = await session.open(WIDE, { search: `?swarm=off&${NO_DEER}` });
  await session.still(bare.page);
  const empty = await session.screenshot(bare.page, 'swarm-off');
  const panelBefore = await session.coverOf(bare.page, 'Clock');
  const none = session.unitPixels(empty);
  session.check('?swarm=off shows no unit colors', none.villagers < 50 && none.monsters < 50, `${none.villagers} villager pixels and ${none.monsters} monster pixels, needs fewer than 50 of each`);
  session.expectChanged('the swarm draws units over the same map', empty, before);

  await session.reach(bare.page, { day: 2, time: '12:00' });
  await session.still(bare.page);
  const dayLater = await session.screenshot(bare.page, 'swarm-off-a-day-later');
  const panel = unionOf(panelBefore, await session.coverOf(bare.page, 'Clock'));
  session.expectSameOutside('a day later the same noon lights the bare map the same way', empty, dayLater, panel, SAME_NOON_LIMIT);
  await bare.context.close();
  seen.push(...bare.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

SCENARIOS.settlers = async (session) => {
  const zoomToCamp = async (page) => {
    await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
    await page.mouse.wheel(0, SETTLER_VIEW_WHEEL);
    await session.still(page);
  };

  const clip = await session.open(CLIP, { record: true, clock: 'paused' });
  await zoomToCamp(clip.page);
  await session.reach(clip.page, { day: 1, time: '19:00' });
  const duskFrom = clip.since();
  await session.reach(clip.page, { day: 1, time: '19:35' }, { speed: '1' });
  await session.reach(clip.page, { day: 2, time: '04:35' });
  await session.reach(clip.page, { day: 2, time: '05:10' }, { speed: '1' });
  await session.finishClip(clip.context, clip.page, 'settlers-dusk-and-dawn', { from: duskFrom });

  const stops = Object.entries({
    afternoon: { day: 1, time: '15:00' },
    'before-dusk': { day: 1, time: '19:00' },
    night: { day: 1, time: '21:00' },
    'before-dawn': { day: 2, time: '04:30' },
    morning: { day: 2, time: '07:00' },
  });
  let panel = null;
  const visit = async (search, label) => {
    const opened = await session.open(CLIP, { search, clock: 'paused' });
    await zoomToCamp(opened.page);
    panel ??= await opened.page.getByRole('status', { name: 'Stockpiles' }).boundingBox();
    const shots = {};
    for (const [name, when] of stops) {
      await session.reach(opened.page, when);
      await session.still(opened.page);
      shots[name] = await session.screenshot(opened.page, `${label}-${name}`);
    }
    await opened.context.close();
    return { shots, errors: opened.errors };
  };
  const settled = await visit(`?${NO_DEER}`, 'settlers');
  const bare = await visit(`?swarm=off&${NO_DEER}`, 'bare');
  // The Stockpiles panel is left out: the food at the camp falls as the settlers eat and stays at 24 on the bare map.
  const at = Object.fromEntries(stops.map(([name]) => [name, changedPixels(bare.shots[name], settled.shots[name], CLIP.width, SETTLER_THRESHOLD, panel)]));
  const describe = (name) => `${name} ${at[name].count} pixels around (${at[name].x.toFixed(0)}, ${at[name].y.toFixed(0)}) with a spread of ${at[name].spread.toFixed(1)}`;

  const lit = session.unitPixels(settled.shots.afternoon);
  const none = session.unitPixels(bare.shots.afternoon);
  session.check(
    'the settlers show by day',
    lit.villagers >= SETTLER_TUNICS.least && none.villagers < SETTLER_TUNICS.bareMost,
    `${lit.villagers} villager pixels with the settlers and ${none.villagers} on the bare map at 15:00, needs ${SETTLER_TUNICS.least} and fewer than ${SETTLER_TUNICS.bareMost}`,
  );
  const gathered = at.night;
  const offCenter = Math.hypot(gathered.x - CLIP.width / 2, gathered.y - CLIP.height / 2);
  session.check(
    'at night the settlers stand together at the camp in the middle of the view',
    gathered.spread < SETTLER_GATHERED_SPREAD && offCenter < SETTLER_CAMP_OFF_CENTER,
    `${describe('night')}, ${offCenter.toFixed(0)} pixels from the view center; needs a spread under ${SETTLER_GATHERED_SPREAD} and under ${SETTLER_CAMP_OFF_CENTER} pixels from the center`,
  );
  const moved = Math.hypot(at['before-dawn'].x - gathered.x, at['before-dawn'].y - gathered.y);
  session.check(
    'the settlers stay at the camp until dawn',
    moved < SETTLER_STAYED && Math.abs(at['before-dawn'].spread - gathered.spread) < SETTLER_STAYED,
    `${describe('before-dawn')} against ${describe('night')}; needs the centroid and the spread to move less than ${SETTLER_STAYED} pixels`,
  );
  for (const [name, label] of [
    ['afternoon', 'by day the settlers wander away from the camp'],
    ['before-dusk', 'before dusk the settlers are still out'],
    ['morning', 'after dawn the settlers leave the camp again'],
  ]) {
    session.check(label, at[name].spread > 2 * gathered.spread, `${describe(name)} against ${describe('night')}; needs more than twice the night spread`);
  }
  const seen = [...clip.errors, ...settled.errors, ...bare.errors];
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * How the gathering scenario frames its work on seed 7, at 960 by 540. Each view zooms in by a wheel step, turns and
 * tilts by a right-drag, then pans forward by a main-button drag with no tool, all from the opening view on the camp.
 * Each of these moves depends only on its pixels once the view is at rest, so every run lands on the same view. The
 * grove view looks east from the camp at a grove on the near edge of the forest, with no other trees in front of it.
 * The rock view looks south at the north face of an outcrop, where the settlers stand to quarry it.
 *
 * `area` is the drag, as shares of the viewport. The grove drag covers tiles (140, 119) to (147, 127), which hold 12
 * trees. The rock drag covers tiles (116, 142) to (123, 144), 21 rock tiles, of which 8 have a walkable side. Each
 * spot picks its corner tile exactly. The boxes are in clip pixels: the grove with its crowns and pins, the rock face
 * with the settlers in front of it, and the camp disc with the settlers standing on it.
 */
const GATHER_VIEWS = {
  grove: {
    wheel: -500,
    turn: { x: 424, y: 60 },
    pan: 76,
    area: [[0.403, 0.429], [0.495, 0.299]],
    box: { x: 370, y: 110, width: 125, height: 135 },
  },
  rock: {
    wheel: -500,
    turn: { x: -518, y: 60 },
    pan: 76,
    area: [[0.636, 0.344], [0.551, 0.321]],
    box: { x: 510, y: 140, width: 120, height: 75 },
    camp: { x: 440, y: 305, width: 95, height: 80 },
  },
};
/**
 * The clips keep the clock, the camp, and the work at full size, and leave out the toolbar and the camera hint. 64
 * colors keep each clip under 4 MB, and the logs, the stone, and the settlers still read.
 */
const GATHER_CLIP = { crop: { x: 200, y: 0, width: 560, height: 420 }, width: 560, colors: 64 };
const paleWood = (dimmest) => ([r, g, b]) => r > dimmest && g > 0.72 * r && g < 0.9 * r && b > 0.45 * r && b < 0.7 * r;
/**
 * Pale cut wood and pale grey stone, as the `paint` of the log and the stone in `assets/models.json` looks in spring
 * daylight. The warm sun lights the stone to a white that leans a little yellow, near (210, 209, 204), and the sky
 * colors its shaded faces blue, so `stone` takes a grey on either side of neutral. It stops below the white ink of a
 * label, and a label's blurred edge still matches it, so a box that reads stone leaves the labels out.
 */
const GOOD_COLORS = {
  logs: paleWood(150),
  stone: ([r, g, b]) => Math.min(r, g, b) > 120 && Math.max(r, g, b) < 232 && Math.max(r, g, b) - Math.min(r, g, b) < 45 && b > r - 16 && g > r - 10,
};

/**
 * On seed 7, with the drags at 08:00, the paused first tick, the grove was clear by 12:42. All 8 settlers stood at the camp
 * by 20:10 and were back at work by 06:00. The 8 rock tiles open to a side were spent between 08:05 and 08:56 on
 * day 2. Each stop leaves half an hour or more on both sides of those times.
 */
const GROVE_CLEARED = { day: 1, time: '13:30' };
const GATHER_STOPS = [
  ['working', { day: 1, time: '12:00' }],
  ['dusk', { from: { day: 1, time: '18:55' }, to: { day: 1, time: '20:15' } }],
  ['night', { day: 1, time: '21:00' }],
  ['dawn', { from: { day: 2, time: '04:40' }, to: { day: 2, time: '06:10' } }],
  ['back', { day: 2, time: '07:00' }],
  ['spent', { day: 2, time: '09:30' }],
];
/**
 * On the owner's Mac the grove box held 522 pin pixels before and 0 after, and 0 log pixels before and 117 after. The
 * rock box held 0 stone pixels before and 297 at the last stop. The settlers at the face work in the shade of the rock,
 * where `TUNIC_IN_SHADE` matched 46 and 87 pixels at the two day stops and none on the bare map. The camp box differed
 * from the bare map in 0 pixels by day and 342 at night. The marks' tint fell from 3094 to 1684 pixels once the first
 * row of the face was spent, and the settlers moved 15 pixels up the screen onto it.
 */
const GATHER_LEAST = { pins: 200, logs: 80, stone: 150, workers: 25, campAtNight: 200, tintLost: 0.25, climb: 6 };
const GATHER_MOST = { leftover: 10, goodsBefore: 10, campByDay: 20, tunicsOnBare: 2 };
/**
 * The tunic of a settler in the sun or in the shade of the rock, where `UNIT_COLORS.villagers` is too bright for it.
 * Lit thatch matches it too, so it reads settlers only where the bare map shows none of it, as at the rock face.
 */
const TUNIC_IN_SHADE = ([r, g, b]) => r > 120 && g > 0.55 * r && g < 0.9 * r && b < 0.3 * r;

/** The violet that the quarry mark mixes into the ground of each marked rock tile. */
const QUARRY_TINT = ([r, g, b]) => b > g + 35 && r > g + 15;

/** Counts the pixels inside `box` of a screenshot `width` pixels wide that `matches` accepts, and their mean row. */
function pixelsIn(png, width, box, matches) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  let count = 0;
  let rows = 0;
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      const i = (y * width + x) * 3;
      if (!matches([pixels[i], pixels[i + 1], pixels[i + 2]])) continue;
      count += 1;
      rows += y;
    }
  }
  return { count, row: count > 0 ? rows / count : NaN };
}

/** Counts the pixels inside `box` where two screenshots of one size differ by more than `threshold` in some channel. */
function changedIn(pngA, pngB, width, box, threshold = SETTLER_THRESHOLD) {
  const a = ffmpeg(['-i', pngA, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const b = ffmpeg(['-i', pngB, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  let count = 0;
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      const i = (y * width + x) * 3;
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > threshold) count += 1;
    }
  }
  return count;
}

/** Takes one of the `GATHER_VIEWS` on a page at the `CLIP` size, from the opening view. */
async function takeView(session, page, view) {
  const middle = { x: CLIP.width / 2, y: CLIP.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.wheel(0, view.wheel);
  await session.still(page);
  const from = { x: middle.x - view.turn.x / 2, y: middle.y - view.turn.y / 2 };
  await session.drag(page, from, { x: from.x + view.turn.x, y: from.y + view.turn.y }, 'right');
  await session.still(page);
  await session.drag(page, { x: middle.x, y: middle.y - view.pan / 2 }, { x: middle.x, y: middle.y + view.pan / 2 });
  await session.still(page);
}

SCENARIOS.gathering = async (session) => {
  const seen = [];
  const spot = ([fx, fy]) => ({ x: Math.round(fx * CLIP.width), y: Math.round(fy * CLIP.height) });
  const status = (page) => page.getByRole('status', { name: 'Order' });
  const expectSaid = async (page, name, pattern) => {
    const ok = await status(page).filter({ hasText: pattern }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    session.check(name, ok, `the status line reads "${(await status(page).textContent()) ?? ''}"`);
  };
  const mark = async (page, key, [from, to]) => {
    await page.keyboard.press(key);
    await session.drag(page, spot(from), spot(to));
  };
  const count = (png, box, matches) => pixelsIn(png, CLIP.width, box, matches).count;
  const chopPins = (png) => count(png, GATHER_VIEWS.grove.box, (rgb) => distance(rgb, ORDER_RGB.chop) < ORDER_TOLERANCE);


  const grove = await session.open(CLIP, { record: true, clock: 'paused' });
  await takeView(session, grove.page, GATHER_VIEWS.grove);
  const groveFrom = grove.since();
  await mark(grove.page, 'KeyC', GATHER_VIEWS.grove.area);
  await expectSaid(grove.page, 'a Chop drag marks the grove', /^12 trees marked for felling/);
  await grove.page.keyboard.press('Escape');
  await session.still(grove.page);
  const marked = await session.screenshot(grove.page, 'gathering-grove-marked');
  await session.reach(grove.page, GROVE_CLEARED);
  await session.still(grove.page);
  const cleared = await session.screenshot(grove.page, 'gathering-grove-cleared');
  const groveTo = grove.since();
  await session.finishClips(grove.context, grove.page, [{ label: 'gathering-grove', from: groveFrom, to: groveTo, ...GATHER_CLIP }]);
  seen.push(...grove.errors);

  const pins = { before: chopPins(marked), after: chopPins(cleared) };
  session.check('the marked grove shows its pins', pins.before >= GATHER_LEAST.pins, `${pins.before} pure chop pixels in the grove, needs ${GATHER_LEAST.pins}`);
  session.check(
    `by ${GROVE_CLEARED.time} the settlers have felled every marked tree`,
    pins.after <= GATHER_MOST.leftover,
    `${pins.after} pure chop pixels left in the grove, from ${pins.before}; needs at most ${GATHER_MOST.leftover}`,
  );
  const logs = { before: count(marked, GATHER_VIEWS.grove.box, GOOD_COLORS.logs), after: count(cleared, GATHER_VIEWS.grove.box, GOOD_COLORS.logs) };
  session.check(
    'the felled trees leave logs on the ground',
    logs.before <= GATHER_MOST.goodsBefore && logs.after >= GATHER_LEAST.logs,
    `${logs.before} log pixels in the grove before and ${logs.after} after, needs at most ${GATHER_MOST.goodsBefore} and then ${GATHER_LEAST.logs}`,
  );

  const rock = await session.open(CLIP, { record: true, clock: 'paused', search: `?${NO_DEER}` });
  await takeView(session, rock.page, GATHER_VIEWS.rock);
  await mark(rock.page, 'KeyM', GATHER_VIEWS.rock.area);
  await expectSaid(rock.page, 'a Quarry drag marks the rock face', /^21 rock tiles marked for quarrying/);
  await rock.page.keyboard.press('Escape');
  await session.still(rock.page);
  const face = await session.screenshot(rock.page, 'gathering-rock-marked');
  const cuts = [];
  const shots = {};
  for (const [name, when] of GATHER_STOPS) {
    if (name === 'dusk' || name === 'dawn') {
      await session.reach(rock.page, when.from);
      const from = rock.since();
      await session.reach(rock.page, when.to, { speed: '2' });
      cuts.push({ label: `gathering-${name}`, from, to: rock.since(), ...GATHER_CLIP });
      continue;
    }
    if (name === 'spent') {
      const from = rock.since();
      await session.reach(rock.page, when, { speed: '3' });
      await session.still(rock.page);
      shots.spent = await session.screenshot(rock.page, 'gathering-rock-spent');
      cuts.push({ label: 'gathering-quarry', from, to: rock.since(), ...GATHER_CLIP });
      continue;
    }
    await session.reach(rock.page, when);
    await session.still(rock.page);
    shots[name] = await session.screenshot(rock.page, `gathering-${name}`);
  }
  await session.finishClips(rock.context, rock.page, cuts);
  seen.push(...rock.errors);

  const bare = await session.open(CLIP, { search: `?swarm=off&${NO_DEER}`, clock: 'paused' });
  await takeView(session, bare.page, GATHER_VIEWS.rock);
  const empty = {};
  for (const [name, when] of GATHER_STOPS) {
    if (!['working', 'night', 'back'].includes(name)) continue;
    await session.reach(bare.page, when);
    await session.still(bare.page);
    empty[name] = await session.screenshot(bare.page, `gathering-bare-${name}`);
  }
  await bare.context.close();
  seen.push(...bare.errors);

  const atCamp = (name) => changedIn(empty[name], shots[name], CLIP.width, GATHER_VIEWS.rock.camp);
  const atRock = (name) => pixelsIn(shots[name], CLIP.width, GATHER_VIEWS.rock.box, TUNIC_IN_SHADE);
  const camp = { working: atCamp('working'), night: atCamp('night'), back: atCamp('back') };
  const workers = { working: atRock('working').count, back: atRock('back').count };
  const noWorkers = { working: count(empty.working, GATHER_VIEWS.rock.box, TUNIC_IN_SHADE), back: count(empty.back, GATHER_VIEWS.rock.box, TUNIC_IN_SHADE) };
  const when = Object.fromEntries(GATHER_STOPS.map(([name, stop]) => [name, stop.time ?? stop.to?.time]));
  session.check(
    'the bare rock face shows nothing in the color of a tunic',
    noWorkers.working <= GATHER_MOST.tunicsOnBare && noWorkers.back <= GATHER_MOST.tunicsOnBare,
    `${noWorkers.working} tunic pixels at the rock face of the bare map at ${when.working} and ${noWorkers.back} at ${when.back}, needs at most ${GATHER_MOST.tunicsOnBare}`,
  );
  session.check(
    `at ${when.working} the settlers quarry the rock face, away from the camp`,
    workers.working >= GATHER_LEAST.workers && camp.working <= GATHER_MOST.campByDay,
    `${workers.working} tunic pixels at the rock face, needs ${GATHER_LEAST.workers}; ${camp.working} pixels at the camp differ from the bare map, needs at most ${GATHER_MOST.campByDay}`,
  );
  session.check(
    `at ${when.night} the settlers have left the work and stand at the camp`,
    camp.night >= GATHER_LEAST.campAtNight,
    `${camp.night} pixels at the camp differ from the bare map, needs ${GATHER_LEAST.campAtNight}`,
  );
  session.check(
    `at ${when.back} on day 2 the settlers are back at the rock face`,
    workers.back >= GATHER_LEAST.workers && camp.back <= GATHER_MOST.campByDay,
    `${workers.back} tunic pixels at the rock face, needs ${GATHER_LEAST.workers}; ${camp.back} pixels at the camp differ from the bare map, needs at most ${GATHER_MOST.campByDay}`,
  );
  const stone = { before: count(face, GATHER_VIEWS.rock.box, GOOD_COLORS.stone), after: count(shots.spent, GATHER_VIEWS.rock.box, GOOD_COLORS.stone) };
  session.check(
    'quarried rock leaves stone in front of the rock face',
    stone.before <= GATHER_MOST.goodsBefore && stone.after >= GATHER_LEAST.stone,
    `${stone.before} stone pixels at the rock face before and ${stone.after} at ${when.spent} on day 2, needs at most ${GATHER_MOST.goodsBefore} and then ${GATHER_LEAST.stone}`,
  );
  const tint = { back: count(shots.back, GATHER_VIEWS.rock.box, QUARRY_TINT), spent: count(shots.spent, GATHER_VIEWS.rock.box, QUARRY_TINT) };
  session.check(
    `by ${when.spent} on day 2 rock tiles are spent and lose their mark`,
    tint.spent <= tint.back * (1 - GATHER_LEAST.tintLost),
    `${tint.back} quarry-tinted pixels at the rock face at ${when.back} and ${tint.spent} at ${when.spent}, needs ${GATHER_LEAST.tintLost * 100}% fewer`,
  );
  const climb = atRock('back').row - atRock('spent').row;
  session.check(
    `by ${when.spent} the settlers stand on the spent tiles to quarry the rock behind them`,
    climb >= GATHER_LEAST.climb,
    `the settlers at the rock face moved ${climb.toFixed(1)} pixels up the screen, toward the rock, from ${when.back}; needs ${GATHER_LEAST.climb}`,
  );
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * Every hauling page takes the grove view of `GATHER_VIEWS` on seed 7 and clears the grove before it marks a stockpile,
 * so that the 24 logs of the 12 felled trees lie in the grove when the carrying starts. The drags are shares of the
 * viewport: `near` is 20 tiles of grass between the grove and the camp, `small` is 2 tiles there, and `far` is 20
 * tiles near the lake, a long walk from the grove. The boxes are in clip pixels: the near stockpile with the stacks
 * that rise above it, the open grass that the carriers cross between the grove and the far stockpile, and the camp
 * disc. The route box ends 8 pixels short of the felled grove, whose shadows change, and short of the far stockpile.
 */
const HAUL_SPOTS = {
  near: [[0.35, 0.53], [0.39, 0.6]],
  small: [[0.37, 0.54], [0.371, 0.55]],
  far: [[0.15, 0.56], [0.19, 0.63]],
};
const HAUL_BOXES = {
  near: { x: 325, y: 250, width: 70, height: 85 },
  route: { x: 205, y: 190, width: 150, height: 90 },
  camp: { x: 440, y: 320, width: 75, height: 70 },
};
/**
 * The clip keeps the Stockpiles panel, the time, the grove, and the near stockpile. It runs 25 s of video, half of it
 * at 1× while `reach` closes in on a stop, and at 560 by 380 pixels in 64 colors it took 6.0 MB. 40 colors and this
 * crop keep it near 4 MB, and the logs, the carriers, and the totals still read.
 */
const HAUL_CLIP = { crop: { x: 0, y: 0, width: 510, height: 345 }, width: 510, colors: 40 };
/**
 * On seed 7, with the grove cleared and the near stockpile marked at 13:30, the panel read 6 logs at 14:30, 8 at 15:30,
 * 16 at 16:30, 22 at 17:30, and 24 at 18:30. The 2-tile stockpile was full by 16:30. With the far stockpile marked at
 * 15:30 the panel read 0 at 17:00 and 8 at 19:05, all night, and at 07:00 on day 2, and 24 by 11:00 on day 2.
 * `GOOD_COLORS` matches the logs in the sun until 17:30 and no longer at 18:30, so every log count stops in daylight.
 */
const HAUL_STOPS = {
  cleared: { day: 1, time: '13:30' },
  rising: { day: 1, time: '15:00' },
  stacked: { day: 1, time: '17:30' },
  full: { day: 1, time: '17:00' },
  stillFull: { day: 2, time: '10:00' },
  farMarked: { day: 1, time: '15:30' },
  beforeDusk: { day: 1, time: '19:05' },
  afterDusk: { day: 1, time: '19:30' },
  night: { day: 1, time: '21:00' },
  beforeDawn: { day: 2, time: '04:30' },
  carried: { day: 2, time: '11:00' },
};
/**
 * On the owner's Mac the grove box held 117 log pixels at 13:30 and 0 at 17:30, and the near stockpile's box 0, 89, and
 * 218 at 13:30, 15:00, and 17:30. Beside the full stockpile the carriers take the front logs first, and the 8 left lie
 * in the deep shade under the crowns at the back, where the sky colors the pale wood near (100, 96, 78) and
 * `GOOD_COLORS.logs` matches none of it. There the grove box held 91 pixels of `LOGS_IN_A_CLEARED_GROVE_BY_DAY` at
 * 17:00 and 100 at 10:00 on day 2, about 12 for each log, 332 with all 24 logs at 13:30, and 0 in the emptied grove
 * at 17:30. Before the far stockpile the route held 31 log pixels, all of them pink flowers that the bare map shows
 * too, and differed from the bare map in 0 pixels. It differed in 193 at 19:05 and in 143 at 21:00. The camp box
 * differed from the bare map in 324 pixels at 21:00. After dawn the carriers lift the dropped units between 06:00 and
 * 09:00 while the low sun brightens, so a reading then catches the scene in motion: in a pylon the route read 149, 1,
 * 33, 10, and 32 more log pixels than the bare map at 06:00, 06:30, 07:00, 07:30, and 09:00, and 20 at 07:00 with the
 * scenario's own stops. By 11:00 the route is clear again, and it and the bare map both read 1. With the dropped units never carried on it held 35 log
 * pixels at 11:00 against 1 on the bare map.
 */
const HAUL_LEAST = { lying: 100, rising: 40, stacked: 150, noPlace: 50, routeByDusk: 100, droppedAtNight: 50, campAtNight: 150 };
const HAUL_MOST = { goodsBefore: 10, leftInGrove: 0.5, emptyGrove: 5, routeBefore: 20 };
/**
 * The wood of a log in the sun or in the blue shade under a crown. Blossom, flowers, and the forest in the evening
 * match it too, so it reads logs only in a grove that is felled, by day, and beside a reading of the same grove empty.
 */
const LOGS_IN_A_CLEARED_GROVE_BY_DAY = ([r, g, b]) => r > 90 && g > 0.72 * r && g < 1.02 * r && b > 0.45 * r && b < 0.84 * r;
/** A log put down at night differs from the bare ground by about 25 in its brightest channel, too little for `SETTLER_THRESHOLD`. */
const NIGHT_THRESHOLD = 12;

SCENARIOS.hauling = async (session) => {
  const seen = [];
  const spot = ([fx, fy]) => ({ x: Math.round(fx * CLIP.width), y: Math.round(fy * CLIP.height) });
  const status = (page) => page.getByRole('status', { name: 'Order' });
  const said = async (page, pattern) => {
    await status(page).filter({ hasText: pattern }).waitFor({ timeout: 15_000 }).catch(() => {});
    return (await status(page).textContent()) ?? '';
  };
  const totals = async (page) => {
    const text = (await page.getByRole('status', { name: 'Stockpiles' }).textContent()) ?? '';
    const read = /Logs(\d+)Stone(\d+)/.exec(text);
    if (!read) fail(`the Stockpiles panel reads "${text}", not a Logs and a Stone total`);
    return { logs: Number(read[1]), stone: Number(read[2]) };
  };
  const mark = async (page, key, [from, to]) => {
    await page.keyboard.press(key);
    await session.drag(page, spot(from), spot(to));
  };
  const logsIn = (png, box) => pixelsIn(png, CLIP.width, box, GOOD_COLORS.logs).count;
  const at = async (page, when, label) => {
    await session.reach(page, when);
    await session.still(page);
    return { png: label && (await session.screenshot(page, label)), totals: await totals(page) };
  };
  const clearGrove = async (page) => {
    await takeView(session, page, GATHER_VIEWS.grove);
    await mark(page, 'KeyC', GATHER_VIEWS.grove.area);
    const chopped = await said(page, /^12 trees marked for felling/);
    await page.keyboard.press('Escape');
    return chopped;
  };
  const markStockpile = async (page, area) => {
    await mark(page, 'KeyP', area);
    const line = await said(page, /tiles? joins? the stockpile zone/);
    await page.keyboard.press('Escape');
    await session.still(page);
    const read = /^(\d+) tiles? joins? the stockpile zone/.exec(line);
    return { line, places: read ? Number(read[1]) * 8 : 0 };
  };
  const grove = GATHER_VIEWS.grove.box;
  const when = (stop) => `${HAUL_STOPS[stop].day > 1 ? `day ${HAUL_STOPS[stop].day} ` : ''}${HAUL_STOPS[stop].time}`;

  const fill = await session.open(CLIP, { record: true, clock: 'paused' });
  const chopped = await clearGrove(fill.page);
  session.check('a Chop drag marks the grove', chopped.startsWith('12 trees marked for felling'), `the status line reads "${chopped}"`);
  const cleared = await at(fill.page, HAUL_STOPS.cleared, 'hauling-grove-cleared');
  const fillFrom = fill.since();
  const near = await markStockpile(fill.page, HAUL_SPOTS.near);
  session.check('a Stockpile drag beside the grove makes room for all 24 logs', near.places >= 24, `the status line reads "${near.line}", ${near.places} places`);
  const rising = await at(fill.page, HAUL_STOPS.rising, 'hauling-grove-rising');
  const stacked = await at(fill.page, HAUL_STOPS.stacked, 'hauling-grove-stacked');
  await session.finishClips(fill.context, fill.page, [{ label: 'hauling-grove', from: fillFrom, to: fill.since(), ...HAUL_CLIP }]);
  seen.push(...fill.errors);

  const lying = logsIn(cleared.png, grove);
  session.check(
    `at ${when('cleared')}, with no stockpile, the felled logs lie in the grove and the panel counts none`,
    cleared.totals.logs === 0 && cleared.totals.stone === 0 && lying >= HAUL_LEAST.lying,
    `Logs ${cleared.totals.logs}, Stone ${cleared.totals.stone}, needs 0 and 0; ${lying} log pixels in the grove, needs ${HAUL_LEAST.lying}`,
  );
  session.check(
    `the Logs total rises from ${when('cleared')} to ${when('rising')} to ${when('stacked')}`,
    cleared.totals.logs === 0 && rising.totals.logs > 0 && stacked.totals.logs > rising.totals.logs,
    `Logs ${cleared.totals.logs}, then ${rising.totals.logs}, then ${stacked.totals.logs}`,
  );
  const piled = { before: logsIn(cleared.png, HAUL_BOXES.near), rising: logsIn(rising.png, HAUL_BOXES.near), stacked: logsIn(stacked.png, HAUL_BOXES.near) };
  session.check(
    'the logs stack up inside the stockpile',
    piled.before <= HAUL_MOST.goodsBefore && piled.rising >= HAUL_LEAST.rising && piled.stacked >= HAUL_LEAST.stacked,
    `${piled.before}, ${piled.rising}, and ${piled.stacked} log pixels in the stockpile, needs at most ${HAUL_MOST.goodsBefore}, then ${HAUL_LEAST.rising}, then ${HAUL_LEAST.stacked}`,
  );
  const left = logsIn(stacked.png, grove);
  session.check(
    `by ${when('stacked')} the logs have left the grove`,
    left <= lying * HAUL_MOST.leftInGrove,
    `${left} log pixels in the grove, from ${lying}; needs at most ${HAUL_MOST.leftInGrove * 100}% of them`,
  );

  const full = await session.open(CLIP, { clock: 'paused' });
  await clearGrove(full.page);
  await session.reach(full.page, HAUL_STOPS.cleared);
  const small = await markStockpile(full.page, HAUL_SPOTS.small);
  session.check('a Stockpile drag makes fewer places than the 24 logs', small.places > 0 && small.places < 24, `the status line reads "${small.line}", ${small.places} places`);
  const filled = await at(full.page, HAUL_STOPS.full, 'hauling-full-filled');
  const stillFull = await at(full.page, HAUL_STOPS.stillFull, 'hauling-full');
  await full.context.close();
  seen.push(...full.errors);
  session.check(
    `the full stockpile holds as many logs as it has places at ${when('full')} and at ${when('stillFull')}`,
    filled.totals.logs === small.places && stillFull.totals.logs === small.places,
    `Logs ${filled.totals.logs} and then ${stillFull.totals.logs}, needs ${small.places} both times`,
  );
  const shadedLogsIn = (png) => pixelsIn(png, CLIP.width, grove, LOGS_IN_A_CLEARED_GROVE_BY_DAY).count;
  const outside = { filled: shadedLogsIn(filled.png), stillFull: shadedLogsIn(stillFull.png), emptied: shadedLogsIn(stacked.png) };
  session.check(
    `at ${when('full')} and at ${when('stillFull')} the logs with no place still lie in the grove`,
    outside.filled >= HAUL_LEAST.noPlace && outside.stillFull >= HAUL_LEAST.noPlace && outside.emptied <= HAUL_MOST.emptyGrove,
    `${outside.filled} and then ${outside.stillFull} log pixels in the grove, needs ${HAUL_LEAST.noPlace} both times; ` +
      `${outside.emptied} in the grove that the first stockpile emptied by ${when('stacked')}, needs at most ${HAUL_MOST.emptyGrove}`,
  );

  const walk = await session.open(CLIP, { clock: 'paused' });
  await clearGrove(walk.page);
  const route = await at(walk.page, HAUL_STOPS.farMarked, 'hauling-route-before');
  const far = await markStockpile(walk.page, HAUL_SPOTS.far);
  session.check('a Stockpile drag far from the grove makes room for all 24 logs', far.places >= 24, `the status line reads "${far.line}", ${far.places} places`);
  const beforeDusk = await at(walk.page, HAUL_STOPS.beforeDusk, 'hauling-dusk-before');
  const afterDusk = await at(walk.page, HAUL_STOPS.afterDusk);
  const night = await at(walk.page, HAUL_STOPS.night, 'hauling-dusk-after');
  const beforeDawn = await at(walk.page, HAUL_STOPS.beforeDawn);
  const carried = await at(walk.page, HAUL_STOPS.carried, 'hauling-dawn-carried');
  await walk.context.close();
  seen.push(...walk.errors);

  const bare = await session.open(CLIP, { search: '?swarm=off', clock: 'paused' });
  await takeView(session, bare.page, GATHER_VIEWS.grove);
  const empty = {};
  for (const stop of ['farMarked', 'beforeDusk', 'night', 'carried']) empty[stop] = (await at(bare.page, HAUL_STOPS[stop], `hauling-bare-${stop}`)).png;
  await bare.context.close();
  seen.push(...bare.errors);

  const onRoute = (stop, png, threshold) => changedIn(empty[stop], png, CLIP.width, HAUL_BOXES.route, threshold);
  const routeBefore = { logs: logsIn(route.png, HAUL_BOXES.route), bare: logsIn(empty.farMarked, HAUL_BOXES.route), changed: onRoute('farMarked', route.png) };
  session.check(
    `at ${when('farMarked')}, before the far stockpile, nothing lies on the route`,
    routeBefore.logs - routeBefore.bare <= HAUL_MOST.goodsBefore && routeBefore.changed <= HAUL_MOST.routeBefore,
    `${routeBefore.logs} log pixels on the route and ${routeBefore.bare} on the bare map, needs at most ${HAUL_MOST.goodsBefore} more; ${routeBefore.changed} pixels differ from the bare map, needs at most ${HAUL_MOST.routeBefore}`,
  );
  const carrying = onRoute('beforeDusk', beforeDusk.png);
  session.check(
    `at ${when('beforeDusk')} carriers walk the route`,
    carrying >= HAUL_LEAST.routeByDusk,
    `${carrying} pixels on the route differ from the bare map, needs ${HAUL_LEAST.routeByDusk}`,
  );
  const dropped = onRoute('night', night.png, NIGHT_THRESHOLD);
  const camp = changedIn(empty.night, night.png, CLIP.width, HAUL_BOXES.camp);
  session.check(
    `at ${when('night')} the units lie on the route where the carriers put them down, and the settlers stand at the camp`,
    dropped >= HAUL_LEAST.droppedAtNight && camp >= HAUL_LEAST.campAtNight,
    `${dropped} pixels on the route differ from the bare map by more than ${NIGHT_THRESHOLD}, needs ${HAUL_LEAST.droppedAtNight}; ${camp} pixels at the camp differ, needs ${HAUL_LEAST.campAtNight}`,
  );
  const nightTotals = [afterDusk, night, beforeDawn].map((stop) => stop.totals.logs);
  session.check(
    `the totals do not change from ${when('afterDusk')} to ${when('beforeDawn')}`,
    nightTotals.every((logs) => logs === nightTotals[0]) && beforeDusk.totals.logs <= nightTotals[0],
    `Logs ${beforeDusk.totals.logs} at ${when('beforeDusk')}, then ${nightTotals.join(', ')}`,
  );
  const routeLogs = { carried: logsIn(carried.png, HAUL_BOXES.route), bare: logsIn(empty.carried, HAUL_BOXES.route) };
  session.check(
    `after dawn the settlers carry the dropped units on by ${when('carried')}`,
    routeLogs.carried - routeLogs.bare <= HAUL_MOST.goodsBefore && carried.totals.logs > nightTotals[0],
    `${routeLogs.carried} log pixels on the route and ${routeLogs.bare} on the bare map at ${when('carried')}, needs at most ${HAUL_MOST.goodsBefore} more; Logs ${nightTotals[0]} at night and ${carried.totals.logs} at ${when('carried')}`,
  );

  const layout = await session.open(WIDE);
  for (const size of [WIDE, CLIP]) {
    await layout.page.setViewportSize(size);
    await session.settle(layout.page);
    await layout.page.keyboard.press('KeyP');
    await said(layout.page, /Drag over open ground/);
    await session.still(layout.page);
    const panel = layout.page.getByRole('status', { name: 'Stockpiles' });
    const boxes = {
      stockpiles: await panel.boundingBox(),
      clock: await layout.page.getByRole('region', { name: 'Clock' }).boundingBox(),
      status: await status(layout.page).boundingBox(),
      toolbar: await layout.page.getByRole('toolbar', { name: 'Orders' }).boundingBox(),
      hint: await layout.page.getByRole('complementary', { name: 'Camera controls' }).boundingBox(),
    };
    const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
    const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    const others = Object.entries(boxes).filter(([name]) => name !== 'stockpiles');
    const ok = inside(boxes.stockpiles) && others.every(([, box]) => box && disjoint(boxes.stockpiles, box));
    const detail = Object.entries(boxes).map(([name, box]) => `${name} ${box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing'}`).join('; ');
    session.check(`the Stockpiles panel keeps clear of the clock, the status line, the toolbar, and the camera hint at ${size.width}x${size.height}`, ok, detail);
    const labels = await Promise.all(['Logs', 'Stone'].map((label) => panel.getByText(label, { exact: true }).isVisible()));
    session.check(`the Stockpiles panel shows Logs and Stone at ${size.width}x${size.height}`, labels.every(Boolean), `Logs ${labels[0] ? 'shown' : 'missing'}, Stone ${labels[1] ? 'shown' : 'missing'}; reads "${await panel.textContent()}"`);
    await session.screenshot(layout.page, `hauling-${size.width}x${size.height}`);
    await layout.page.keyboard.press('Escape');
  }
  await layout.context.close();
  seen.push(...layout.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The building pages look north over the camp on seed 7 at 960 by 540, from the opening view: a wheel step in, a turn
 * of half a radian by a right-drag, and a pan forward, as `takeView` takes them. The rock face lies to the north-west,
 * the grove to the east, and the camp below the middle. The drags are in clip pixels, and each picks its corner tile
 * exactly. Chop covers tiles (139, 120) to (142, 126), 7 trees and 14 logs. Quarry covers (117, 111) to (124, 115), 23
 * rock tiles. The stockpile covers (131, 120) to (132, 121), 4 tiles between the site and the grove. The house page
 * then zooms in by `BUILD_CLOSER` toward the middle, to 31 m, and places the house on center tile (128, 120) from
 * there. The label page places it on the same tile from the first view.
 */
const BUILD_VIEW = { wheel: -500, turn: { x: 100, y: 0 }, pan: 60 };
const BUILD_CLOSER = -400;
const BUILD_SPOTS = {
  chop: [{ x: 619, y: 278 }, { x: 671, y: 316 }],
  quarry: [{ x: 377, y: 181 }, { x: 449, y: 238 }],
  stockpile: [{ x: 525, y: 286 }, { x: 537, y: 292 }],
  closerHouse: { x: 499, y: 286 },
  house: { x: 490, y: 279 },
};
/**
 * The boxes are in clip pixels of the closer view: the house, which is as wide as its nine tiles, up to the top of
 * its roof, the nine tiles below the site's label, and the land a tile or two around them, with the near edge of the
 * stockpile. The walkers beside the house are those in `around` and not in `site`. The goods are counted in `tiles`,
 * because the fill of the label's work bar has the color of a log and the label's edge the color of stone. The roof
 * is counted in `roof`, the band of both its slopes that lies below the label and above the walls of a house at half
 * its work, whose timber in shade has the colors of thatch in shade.
 */
const BUILD_BOXES = {
  site: { x: 445, y: 195, width: 112, height: 120 },
  roof: { x: 455, y: 236, width: 90, height: 22 },
  tiles: { x: 460, y: 240, width: 80, height: 75 },
  around: { x: 425, y: 185, width: 150, height: 150 },
};
/** The clip keeps the clock, the site with its label, the stockpile, the camp's edge, and the rock face's foot. */
const BUILD_CLIP = { crop: { x: 230, y: 0, width: 480, height: 440 }, width: 480, colors: 64, decimate: true, speed: 2 };
/**
 * The marks go down at 08:15 and the house at 11:30, once carriers have stocked logs, so that the site takes some of
 * its units from the stockpile. Both are `reach` stops, so each command lands on the same tick on every run. On
 * rj-firebat the site held 4 logs and 2 stone at 12:29, 12 and 6 by 16:38, and became a house at 17:53. The
 * settlers carry stone past the house after dawn on day 2, and those stops have full daylight, as the evening stops
 * after 17:53 do not.
 */
const BUILD_STOPS = {
  marked: { day: 1, time: '08:15' },
  placed: { day: 1, time: '11:30' },
  around: [{ day: 2, time: '08:30' }, { day: 2, time: '09:30' }, { day: 2, time: '10:30' }],
  day: { day: 1, time: '12:00' },
  midnight: { day: 2, time: '00:00' },
};
/** Wheel pixels that reach the nearest view of 14 m and the farthest of 243 m from any view. */
const READ_WHEELS = { near: -3000, far: 3000 };
/**
 * The thatch of the house roof in the afternoon. The house was finished at 17:23 in one run and at 17:55 in another
 * when `reach` stopped within two game minutes of its time; it now stands at the 17:55 stop on every run. The sunlit slope
 * reads near (174, 114, 42) and then near (174, 102, 30). The slope in shade is olive at 17:23, near (78, 66, 30),
 * and warm at 17:55, near (90, 66, 18). The three clauses are the sunlit slope, the warm shade, and the olive shade.
 * A tunic there reads near (126, 90, 18), yellower than the sunlit slope, and timber has more blue than the shade.
 */
const HOUSE_ROOF = ([r, g, b]) =>
  (r > 110 && r < 200 && g > 0.53 * r && g < 0.7 * r && b > 0.1 * r && b < 0.3 * r) ||
  (r >= 60 && r <= 110 && g > 0.58 * r && g < 0.8 * r && b < 0.3 * r) ||
  (r >= 68 && r <= 100 && g >= 0.78 * r && g < 0.93 * r && b > 0.25 * r && b < 0.45 * r);
/** The timber of a site's scaffold and of the walls that rise inside it, in the afternoon light. */
const SITE_TIMBER = ([r, g, b]) => r > 40 && r < 140 && g > 0.5 * r && g < 0.78 * r && b < 0.5 * r;
/** The label's text is near white, on a dark panel. */
const LABEL_INK = ([r, g, b]) => Math.min(r, g, b) > 200;
/**
 * On the owner's Mac the stockpile held 5 logs at 11:30. Two runs are given, the first with the house finished at
 * 17:55 and the second at 17:23. The site's tiles held 194 and 295 log and 134 and 137 stone pixels half supplied. At
 * half the work the walls and the scaffold hide most of the 12 logs, and 85 and 87 log pixels showed beside them. The
 * house's box held 97 and 213 timber pixels half supplied and 1952 and 2548 at half the work. The roof's band of 1980
 * pixels held 26 and 30 roof pixels at half the work and 1150 and 1060 once the house stood, and the house's tiles 0
 * log pixels. Beside the house stood at most 63 and 112 villager pixels at the three stops of day 2, a carrier or two
 * in a tunic. Each label held 149 to 157 near-white text pixels.
 */
const BUILD_LEAST = { stocked: 1, logs: 80, logsAtWork: 40, stone: 80, timber: 40, roof: 730, walkers: 45, ink: 60 };
const BUILD_MOST = { goodsBefore: 10, roofBefore: 100, goodsAfter: 10 };

/** Game minutes between the stops at which the site driver reads a site's label. */
const SITE_STEP = 5;

function siteDriver(session) {
  const site = (page) => page.getByRole('status', { name: 'House site' });
  const order = (page) => page.getByRole('status', { name: 'Order' });
  const said = async (page, pattern) => {
    await order(page).filter({ hasText: pattern }).waitFor({ timeout: 15_000 }).catch(() => {});
    return (await order(page).textContent()) ?? '';
  };
  const reads = async (page) => {
    // One round trip: a label that a count saw can be gone before a second call reads it, when the house is finished in between.
    const text = await site(page).evaluateAll((labels) => (labels.length === 0 ? null : labels[0].innerText));
    if (text === null) return null;
    const read = /Logs\s*(\d+)\/12\s*Stone\s*(\d+)\/6\s*(?:(Waiting for materials)|(\d+)%)/.exec(text);
    if (!read) fail(`the site label reads "${text}", not the logs, the stone, and the work`);
    return { text: text.replace(/\s+/g, ' '), logs: Number(read[1]), stone: Number(read[2]), waiting: Boolean(read[3]), percent: read[4] === undefined ? null : Number(read[4]) };
  };
  const totals = async (page) => {
    const text = (await page.getByRole('status', { name: 'Stockpiles' }).textContent()) ?? '';
    const read = /Logs(\d+)Stone(\d+)/.exec(text);
    if (!read) fail(`the Stockpiles panel reads "${text}", not a Logs and a Stone total`);
    return { logs: Number(read[1]), stone: Number(read[2]) };
  };
  const placeHouse = async (page, at) => {
    await page.keyboard.press('KeyH');
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();
    const line = await said(page, /House site placed/);
    await session.settle(page);
    const placedLabel = page.getByRole('status', { name: 'House site', includeHidden: true });
    const asideWithTool = (await placedLabel.count()) === 1 && (await placedLabel.isHidden());
    await page.keyboard.press('Escape');
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
    return { line, asideWithTool, shownAfter: await site(page).isVisible() };
  };
  // Steps the clock `SITE_STEP` game minutes at a time until the label shows what `done` waits for, for at most two days.
  const runUntil = async (page, what, done) => {
    const until = clockAt((await session.gameMinutes(page)) + 2 * MINUTES_PER_DAY);
    const met = await session.runUntil(page, async () => done(await reads(page)), { every: SITE_STEP, until });
    if (!met) fail(`the site never ${what} by ${clockText(clockMinutes(until))}; the label reads "${(await reads(page))?.text ?? 'nothing'}"`);
    await session.still(page);
  };
  const markWork = async (page) => {
    await takeView(session, page, BUILD_VIEW);
    const marked = [];
    for (const [key, name, pattern] of [
      ['KeyC', 'Chop', /^7 trees marked for felling/],
      ['KeyM', 'Quarry', /^23 rock tiles marked for quarrying/],
      ['KeyP', 'Stockpile', /^4 tiles join the stockpile zone/],
    ]) {
      await page.keyboard.press(key);
      await session.drag(page, ...BUILD_SPOTS[name.toLowerCase()]);
      marked.push({ name, pattern, line: await said(page, pattern) });
      await page.keyboard.press('Escape');
    }
    return marked;
  };
  return { site, said, reads, totals, placeHouse, runUntil, markWork };
}

SCENARIOS.building = async (session) => {
  const seen = [];
  const { site, reads, totals, placeHouse, runUntil, markWork } = siteDriver(session);
  const barOf = async (page) => {
    const bar = site(page).getByRole('progressbar', { name: 'Building work' });
    if ((await bar.count()) === 0 || !(await bar.isVisible())) return null;
    const outer = await bar.boundingBox();
    const fill = await bar.locator(':scope > *').first().boundingBox();
    return { now: Number(await bar.getAttribute('aria-valuenow')), share: outer && fill ? fill.width / outer.width : NaN };
  };
  const stop = async (page, label) => ({
    png: await session.screenshot(page, label),
    label: await reads(page),
    bar: await barOf(page),
    totals: await totals(page),
    at: clockText(await session.gameMinutes(page)),
  });
  const count = (png, box, matches) => pixelsIn(png, CLIP.width, box, matches).count;
  const labelText = (label) => label?.text ?? 'no label';

  const build = await session.open(CLIP, { record: true, clock: 'paused' });
  const { page } = build;
  await session.reach(page, BUILD_STOPS.marked);
  for (const { name, pattern, line } of await markWork(page)) {
    session.check(`a ${name} drag marks its tiles`, pattern.test(line), `the status line reads "${line}"`);
  }
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, BUILD_CLOSER);
  await session.still(page);
  await session.reach(page, BUILD_STOPS.placed);
  const stocked = await totals(page);
  const placed = await placeHouse(page, BUILD_SPOTS.closerHouse);
  session.check('a House click places the site', /^House site placed/.test(placed.line), `the status line reads "${placed.line}"`);
  session.check(
    'the label makes way while the House tool is active and shows once Escape puts it away',
    placed.asideWithTool && placed.shownAfter,
    `${placed.asideWithTool ? 'hidden' : 'not hidden'} with the tool, ${placed.shownAfter ? 'shown' : 'not shown'} after Escape`,
  );
  const from = build.since();
  const empty = await stop(page, 'building-empty');
  await runUntil(page, 'held some but not all of each good', (label) => label && label.logs >= 4 && label.stone >= 1 && label.logs < 12 && label.stone < 6);
  const half = await stop(page, 'building-half-supplied');
  await runUntil(page, 'got half its work done', (label) => label?.percent >= 50);
  const work = await stop(page, 'building-work');
  await runUntil(page, 'was finished', (label) => label === null);
  const done = await stop(page, 'building-finished');
  const to = build.since() + 2;
  await page.waitForTimeout(2000);
  const around = [];
  for (const when of BUILD_STOPS.around) {
    await session.reach(page, when);
    await session.still(page);
    around.push(await stop(page, `building-around-${when.time.replace(':', '')}`));
  }
  await session.finishClips(build.context, page, [{ label: 'building', from, to, ...BUILD_CLIP }]);
  seen.push(...build.errors);

  session.check(
    `at ${empty.at} the empty site's label reads 0 of 12 logs and 0 of 6 stone, and no work`,
    empty.label?.logs === 0 && empty.label.stone === 0 && empty.label.waiting,
    `the label reads "${labelText(empty.label)}"`,
  );
  const goods = (shot) => ({ logs: count(shot.png, BUILD_BOXES.tiles, GOOD_COLORS.logs), stone: count(shot.png, BUILD_BOXES.tiles, GOOD_COLORS.stone) });
  const goodsAt = { empty: goods(empty), half: goods(half), work: goods(work), done: goods(done) };
  session.check(
    `at ${empty.at} nothing lies on the site`,
    goodsAt.empty.logs <= BUILD_MOST.goodsBefore && goodsAt.empty.stone <= BUILD_MOST.goodsBefore,
    `${goodsAt.empty.logs} log and ${goodsAt.empty.stone} stone pixels on the site, needs at most ${BUILD_MOST.goodsBefore} of each`,
  );
  session.check(
    `at ${half.at} the label shows some but not all of each good`,
    half.label?.logs > 0 && half.label.logs < 12 && half.label.stone > 0 && half.label.stone < 6 && half.label.waiting,
    `the label reads "${labelText(half.label)}"`,
  );
  session.check(
    `at ${half.at} the delivered units lie on the site's tiles`,
    goodsAt.half.logs >= BUILD_LEAST.logs && goodsAt.half.stone >= BUILD_LEAST.stone,
    `${goodsAt.half.logs} log and ${goodsAt.half.stone} stone pixels on the site, needs ${BUILD_LEAST.logs} and ${BUILD_LEAST.stone}`,
  );
  const leastStocked = Math.min(half.totals.logs, work.totals.logs);
  session.check(
    'the site takes logs from the stockpile',
    stocked.logs >= BUILD_LEAST.stocked && leastStocked < stocked.logs,
    `Logs ${stocked.logs} in the stockpile when the house was placed, ${half.totals.logs} at ${half.at}, and ${work.totals.logs} at ${work.at}`,
  );
  session.check(
    `at ${work.at} every unit has arrived and the work bar reads above 0 and below 100`,
    work.label?.logs === 12 && work.label.stone === 6 && work.label.percent > 0 && work.label.percent < 100,
    `the label reads "${labelText(work.label)}"`,
  );
  session.check(
    `at ${work.at} the work bar is shown and filled to the work's share`,
    work.bar !== null && work.bar.now === work.label?.percent && Math.abs(work.bar.share - work.bar.now / 100) <= 0.05,
    work.bar ? `aria-valuenow ${work.bar.now}, the fill spans ${(work.bar.share * 100).toFixed(1)}% of the bar, the label reads ${work.label?.percent}%` : 'no visible bar',
  );
  const timber = { half: count(half.png, BUILD_BOXES.site, SITE_TIMBER), work: count(work.png, BUILD_BOXES.site, SITE_TIMBER) };
  session.check(
    `at ${work.at} the walls have risen in their scaffold on the site`,
    timber.work >= timber.half + BUILD_LEAST.timber,
    `${timber.half} timber pixels on the site at ${half.at} and ${timber.work} at ${work.at}, needs ${BUILD_LEAST.timber} more`,
  );
  const roof = { work: count(work.png, BUILD_BOXES.roof, HOUSE_ROOF), done: count(done.png, BUILD_BOXES.roof, HOUSE_ROOF) };
  session.check(
    `at ${done.at} the label is gone and the house stands on the site`,
    done.label === null && roof.work <= BUILD_MOST.roofBefore && roof.done >= BUILD_LEAST.roof,
    `${done.label ? `the label reads "${done.label.text}"` : 'no label'}; ${roof.work} roof pixels above the walls at ${work.at} and ${roof.done} at ${done.at}, needs at most ${BUILD_MOST.roofBefore} and then ${BUILD_LEAST.roof}`,
  );
  session.check(
    `at ${done.at} no log is drawn on the house's tiles any more`,
    goodsAt.work.logs >= BUILD_LEAST.logsAtWork && goodsAt.done.logs <= BUILD_MOST.goodsAfter,
    `${goodsAt.work.logs} log pixels on the site at ${work.at} and ${goodsAt.done.logs} at ${done.at}, needs ${BUILD_LEAST.logsAtWork} and then at most ${BUILD_MOST.goodsAfter}`,
  );
  const walkers = around.map((shot) => ({
    at: shot.at,
    beside: count(shot.png, BUILD_BOXES.around, UNIT_COLORS.villagers) - count(shot.png, BUILD_BOXES.site, UNIT_COLORS.villagers),
  }));
  session.check(
    'on the morning of day 2 settlers walk beside the house',
    Math.max(...walkers.map((stop) => stop.beside)) >= BUILD_LEAST.walkers,
    walkers.map((stop) => `${stop.beside} villager pixels around the house at ${stop.at}`).join(', ') + `; needs ${BUILD_LEAST.walkers} at one of them`,
  );

  const labels = await session.open(CLIP, { clock: 'paused' });
  await takeView(session, labels.page, BUILD_VIEW);
  await placeHouse(labels.page, BUILD_SPOTS.house);
  for (const stopName of ['day', 'midnight']) {
    await session.reach(labels.page, BUILD_STOPS[stopName]);
    for (const zoom of ['near', 'far']) {
      await labels.page.mouse.wheel(0, READ_WHEELS[zoom]);
      await session.still(labels.page);
      const png = await session.screenshot(labels.page, `building-label-${stopName}-${zoom}`);
      const label = await reads(labels.page);
      const box = await site(labels.page).boundingBox();
      const inside = box && box.x >= 0 && box.y >= 0 && box.x + box.width <= CLIP.width && box.y + box.height <= CLIP.height;
      const ink = inside ? count(png, { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.width), height: Math.floor(box.height) }, LABEL_INK) : 0;
      const when = clockText(clockMinutes(BUILD_STOPS[stopName]));
      session.check(
        `at ${when}, at the ${zoom} zoom, the label lies inside the window and its text reads`,
        Boolean(inside) && label?.logs === 0 && label.stone === 0 && label.waiting && ink >= BUILD_LEAST.ink,
        `${box ? `box ${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'no box'}; reads "${labelText(label)}"; ${ink} near-white text pixels in the box, needs ${BUILD_LEAST.ink}`,
      );
    }
  }
  await labels.context.close();
  seen.push(...labels.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `look` scenario builds the house of `building` from the same marks, views, and stops, so the settlement it shows
 * is the one that scenario measures. The dusk clip runs at 1× from before the settlers stop work until they stand at
 * the camp. Each view is shot at the nearest zoom of 14 m, at the 22 m that was the nearest zoom on `main`, where the
 * checks read it and the pictures line up with those of `main`, and at the farthest zoom: the first midnight, the next
 * noon, and a noon and a midnight of winter, which starts on day 10.
 */
const LOOK_STOPS = {
  dusk: { from: { day: 1, time: '18:45' }, to: { day: 1, time: '19:40' } },
  views: [
    { name: 'midnight', when: { day: 2, time: '00:00' } },
    { name: 'noon', when: { day: 2, time: '12:00' } },
    { name: 'winter-noon', when: { day: 10, time: '12:00' } },
    { name: 'winter-midnight', when: { day: 11, time: '00:00' } },
  ],
};
const LOOK_CLIP = { crop: { x: 60, y: 40, width: 560, height: 420 }, width: 560, colors: 64 };
/** Pixels the land is dragged up once the house is placed, so the near view holds the camp below the house. */
const LOOK_PAN = 40;
/**
 * Pixels the land is dragged west in the same drag, so the house and the camp stand west of the winter readiness
 * panel, which from the first day of autumn covers the page from x 464 to 792 and from y 108 to 234 at 960 by 540.
 * Before the panel the drag was straight up and the house's box lay under it: at the winter noon it read 140 thatch
 * pixels against the 1900 needed. In a run with this drag the near view at noon on day 2 moved the house's thatch by
 * (-150, -24) pixels and the midnight flame by (-187, -22), and the boxes below moved with them.
 */
const LOOK_SHIFT = 105;
/** Wheel pixels from the nearest view of 14 m out to the near view of 22 m, and from there back to the 31 m the house is placed from. */
const LOOK_NEAR_WHEEL = Math.log(22 / 14) / 0.0015;
const LOOK_BACK_WHEEL = Math.log(31.1 / 22) / 0.0015;
/**
 * The boxes are in clip pixels of the near view: the house up to its ridge, the fire in the middle of the camp, the
 * camp with all the ground that the fire lights, and the land clear of the panels.
 */
const LOOK_BOXES = {
  house: { x: 305, y: 126, width: 115, height: 125 },
  fire: { x: 253, y: 308, width: 50, height: 50 },
  camp: { x: 203, y: 258, width: 145, height: 153 },
  land: { x: 0, y: 60, width: 640, height: 420 },
};
/** The thatch of the house roof in daylight: a dull gold, yellower than timber and soil. Its sunlit slope is as bright as a tunic. */
const THATCH = ([r, g, b]) => r > 120 && g > 0.6 * r && g < 0.8 * r && b > 0.15 * r && b < 0.4 * r;
/**
 * The flame of the campfire is the one thing that no light changes. It is drawn in two colors, 0xff7a1a and 0xffd35a,
 * and the edge between them blends the two, so its blue follows its green.
 */
const FLAME = ([r, g, b]) => r > 240 && g > 113 && g < 220 && Math.abs(b - (26 + (64 * (g - 122)) / 89)) < 14;
/** What the fire lights at night, and the flame itself: the ground, the tents, and the settlers near it are bright and warm. A tunic in daylight is too. */
const FIRELIT = ([r, g, b]) => r > 200 && g > 90 && g < 220 && b < 110 && r > g + 30;
/**
 * On the owner's Mac the house's box held 3711 thatch pixels at the spring noon and 4108 at the winter noon, and 222
 * on a site with no house, where goods and tunics match. The land around the house held 573 and 1065 villager pixels.
 * At both midnights the fire's box held 182 flame pixels and the rest of the land 0. The camp held 3011 and 3264
 * firelit pixels beside the flame, and the land away from the camp 0.
 */
const LOOK_LEAST = { thatch: 1900, settlers: 150, flame: 100, firelit: 1500 };
/**
 * A frame draws each kind of thing in one call, and once more into the shadow map for a kind that casts a shadow.
 * `main` drew 20 to 22 calls and the first models 22 to 24. The sea and its bed, two more kinds of tree, five kinds
 * of ground cover, the settlers' legs, and the smoke brought a frame to 36 to 38 calls, and to 42 on the owner's GPU
 * with a site and its marks in view. A count that grew with the number of trees or settlers would be in the
 * thousands.
 */
const LOOK_MOST = { flameElsewhere: 5, firelitElsewhere: 5, calls: 46 };

SCENARIOS.look = async (session) => {
  const seen = [];
  const { placeHouse, runUntil, markWork } = siteDriver(session);
  const draws = [];
  const shots = {};
  const shot = async (page, label) => {
    shots[label] = await session.screenshot(page, label);
    draws.push({ label, ...(await session.drawsPerFrame(page)) });
  };
  const count = (label, box, matches) => pixelsIn(shots[label], CLIP.width, box, matches).count;
  const zoom = async (page, wheel) => {
    await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
    await page.mouse.wheel(0, wheel);
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
  };

  const town = await session.open(CLIP, { record: true, search: FED, clock: 'paused' });
  const { page } = town;
  const notice = await page.locator('.models-notice').allTextContents();
  session.check('the game draws the models, not stand-in shapes', notice.length === 0, notice.join(' ') || 'no notice on the page');
  await session.reach(page, BUILD_STOPS.marked);
  await markWork(page);
  await zoom(page, BUILD_CLOSER);
  await session.reach(page, BUILD_STOPS.placed);
  await placeHouse(page, BUILD_SPOTS.closerHouse);
  await session.drag(page, { x: CLIP.width / 2, y: CLIP.height / 2 + LOOK_PAN / 2 }, { x: CLIP.width / 2 - LOOK_SHIFT, y: CLIP.height / 2 - LOOK_PAN / 2 });
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  await runUntil(page, 'held some but not all of each good', (label) => label && label.logs >= 4 && label.stone >= 1 && label.logs < 12 && label.stone < 6);
  await shot(page, 'look-site-supplied');
  await zoom(page, READ_WHEELS.near);
  await zoom(page, LOOK_NEAR_WHEEL);
  await shot(page, 'look-site-supplied-near');
  await zoom(page, LOOK_BACK_WHEEL);
  await runUntil(page, 'got half its work done', (label) => label?.percent >= 50);
  await shot(page, 'look-site-half-built');
  await runUntil(page, 'was finished', (label) => label === null);
  await shot(page, 'look-house-finished');
  await session.reach(page, LOOK_STOPS.dusk.from);
  const from = town.since();
  await session.reach(page, LOOK_STOPS.dusk.to, { speed: '1' });
  const to = town.since();
  for (const { name, when } of LOOK_STOPS.views) {
    await session.reach(page, when);
    await zoom(page, READ_WHEELS.near);
    await shot(page, `look-${name}-nearest`);
    await zoom(page, LOOK_NEAR_WHEEL);
    await shot(page, `look-${name}-near`);
    await zoom(page, READ_WHEELS.far);
    await shot(page, `look-${name}-far`);
  }
  await session.finishClips(town.context, page, [{ label: 'look-dusk', from, to, ...LOOK_CLIP }]);
  seen.push(...town.errors);

  const crowd = await session.open(CLIP, { search: SWARM });
  await takeView(session, crowd.page, BUILD_VIEW);
  await shot(crowd.page, 'look-swarm');
  await crowd.context.close();
  seen.push(...crowd.errors);

  for (const season of ['', 'winter-']) {
    const noon = `look-${season}noon-near`;
    const midnight = `look-${season}midnight-near`;
    const roof = count(noon, LOOK_BOXES.house, THATCH);
    session.check(`${noon} shows the house under its thatch`, roof >= LOOK_LEAST.thatch, `${roof} thatch pixels on the house, needs ${LOOK_LEAST.thatch}`);
    const settlers = count(noon, LOOK_BOXES.land, UNIT_COLORS.villagers) - count(noon, LOOK_BOXES.house, UNIT_COLORS.villagers);
    session.check(
      `${noon} shows the settlers in their tunics`,
      settlers >= LOOK_LEAST.settlers,
      `${settlers} villager pixels on the land around the house, needs ${LOOK_LEAST.settlers}`,
    );
    const flame = count(midnight, LOOK_BOXES.fire, FLAME);
    const otherFlames = count(midnight, LOOK_BOXES.land, FLAME) - flame;
    session.check(
      `${midnight} shows the flame of the fire at the camp, and no other`,
      flame >= LOOK_LEAST.flame && otherFlames <= LOOK_MOST.flameElsewhere,
      `${flame} flame pixels at the fire and ${otherFlames} on the rest of the land, needs ${LOOK_LEAST.flame} and at most ${LOOK_MOST.flameElsewhere}`,
    );
    const inCamp = count(midnight, LOOK_BOXES.camp, FIRELIT);
    const firelit = inCamp - count(midnight, LOOK_BOXES.camp, FLAME);
    const awayFromCamp = count(midnight, LOOK_BOXES.land, FIRELIT) - inCamp;
    session.check(
      `${midnight} shows the fire lighting the camp, and nothing away from the camp as bright`,
      firelit >= LOOK_LEAST.firelit && awayFromCamp <= LOOK_MOST.firelitElsewhere,
      `${firelit} firelit pixels in the camp beside the flame and ${awayFromCamp} away from the camp, needs ${LOOK_LEAST.firelit} and at most ${LOOK_MOST.firelitElsewhere}`,
    );
  }
  for (const { label, calls, triangles } of draws) {
    session.check(
      `${label} takes few draw calls, so its repeated shapes are instanced`,
      calls > 0 && calls <= LOOK_MOST.calls,
      `${calls} draw calls and ${triangles} triangles a frame, needs at most ${LOOK_MOST.calls} calls`,
    );
  }
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/** Each case is sampled this many times for this long, at 1×, so the units move and their shapes are posed on every tick. */
const FRAME_SAMPLES = { count: 5, ms: 4000 };

SCENARIOS.frames = async (session) => {
  const { placeHouse, runUntil, markWork } = siteDriver(session);
  const measure = async (name, page) => {
    await page.keyboard.press('1');
    const samples = [];
    for (let sample = 0; sample < FRAME_SAMPLES.count; sample++) samples.push(await session.frameWork(page, FRAME_SAMPLES.ms));
    await session.pause(page);
    const { calls, triangles } = await session.drawsPerFrame(page);
    const means = samples.map((sample) => sample.mean).sort((a, b) => a - b);
    const rates = samples.map((sample) => sample.perSecond).sort((a, b) => a - b);
    const middle = Math.floor(samples.length / 2);
    session.check(
      `${name}: frames are drawn and timed`,
      samples.every((sample) => sample.frames > 0),
      `median ${means[middle].toFixed(2)} ms of work a frame, ${means[0].toFixed(2)} to ${means.at(-1).toFixed(2)} ms over ${samples.length} samples of ${FRAME_SAMPLES.ms / 1000} s; ` +
        `median ${rates[middle].toFixed(0)} frames a second, ${rates[0].toFixed(0)} to ${rates.at(-1).toFixed(0)}; ${calls} draw calls and ${triangles} triangles a frame`,
    );
  };

  const town = await session.open(CLIP, { clock: 'paused' });
  await session.reach(town.page, BUILD_STOPS.marked);
  await markWork(town.page);
  await session.reach(town.page, BUILD_STOPS.placed);
  await placeHouse(town.page, BUILD_SPOTS.house);
  await runUntil(town.page, 'held some but not all of each good', (label) => label && label.logs >= 4 && label.stone >= 1 && label.logs < 12 && label.stone < 6);
  await measure('the settlement at work', town.page);
  await town.context.close();

  const crowd = await session.open(CLIP, { search: SWARM });
  await takeView(session, crowd.page, BUILD_VIEW);
  await measure('the swarm', crowd.page);
  await crowd.context.close();
  session.check('no page errors', town.errors.length + crowd.errors.length === 0, [...town.errors, ...crowd.errors].join(' | ') || 'none');
};
SCENARIOS.frames.gpu = true;

/** Where each order goes on the opening view of seed 7, as shares of the viewport's width and height. */
const ORDER_SPOTS = {
  chop: [[0.577, 0.488], [0.63, 0.571]],
  quarry: [[0.371, 0.429], [0.398, 0.531]],
  stockpile: [[0.447, 0.388], [0.5, 0.479]],
  houseFits: [0.472, 0.476],
  houseOnStockpile: [0.455, 0.442],
  houseOnRock: [0.386, 0.502],
  houseInForest: [0.67, 0.562],
  cancel: [[0.476, 0.435], [0.476, 0.496]],
};
/** The clips zoom in by one wheel step of this many pixels first, to 66 m, so that a house site reads in the GIF. */
const CLIP_WHEEL = -400;
const CLIP_SPOTS = {
  chop: [[0.639, 0.478], [0.759, 0.642]],
  quarry: [[0.258, 0.368], [0.294, 0.563]],
  stockpile: [[0.411, 0.314], [0.5, 0.463]],
  houseFits: [0.45, 0.456],
  houseOnStockpile: [0.421, 0.397],
  cancel: [[0.459, 0.387], [0.455, 0.493]],
};
const TOOL_NAMES = ['Chop', 'Quarry', 'Stockpile', 'House', 'Cancel'];
/** Wheel pixels from the opening view of 120 m to a near view of 36 m, then out to the farthest view, then back to 120 m. */
const NEAR_WHEEL = -800;
const FAR_WHEEL = 2000;
const BACK_WHEEL = Math.log(120 / 243.2) / 0.0015;
/** The fewest outline and pin pixels that each kind of mark must draw in a 1280x720 view, at each zoom. */
const MARKS_AT_LEAST = { mid: 20, near: 50, far: 10 };
/**
 * The fewest pixels of the red outline of a house that cannot stand, at the opening view. Over rock it read 104 to
 * 155. Over the forest the crowns cover part of it and sway with the tick, and it read 57 at the spring midnight and
 * 110 to 123 at the other three stops.
 */
const REFUSED_AT_LEAST = { rock: 60, forest: 50 };


/**
 * Two house sites go down at 08:15 on day 1, above and left of the camp, with 26 trees and 136 rock tiles marked and a
 * 4-tile stockpile, so that the settlers have the 24 logs and 12 stone the two need. On rj-firebat at 483188b the last
 * label was gone at the stop at 16:35 on day 2, so households 0 and 1 have homes at the dusk of day 2 and households 2
 * and 3 do not.
 */
const HOME_ORDERS = [
  ['KeyC', /^26 trees marked for felling/, { x: 590, y: 220 }, { x: 730, y: 360 }],
  ['KeyM', /^136 rock tiles marked for quarrying/, { x: 340, y: 150 }, { x: 470, y: 240 }],
  ['KeyP', /^4 tiles join the stockpile zone/, BUILD_SPOTS.stockpile[0], BUILD_SPOTS.stockpile[1]],
];
const HOME_SPOTS = [BUILD_SPOTS.house, { x: 400, y: 330 }];
/** The closer view is zoomed in toward this point of the building view, between the two houses and the camp. */
const HOME_FOCUS = { x: 450, y: 300 };
/**
 * The stops after the clip fall on day 4, the first day of summer, whose dawn is at 03:36. 03:40 is 4 game minutes,
 * about 8 ticks, after it, so a settler that came out of a house has walked at most about a tile and a half from its
 * door, while the camp lies 4 tiles and more from either house.
 */
/** Game minutes between the stops that look for the house sites' labels to go. */
const HOME_STEP = 5;
const HOME_STOPS = {
  dusk: { day: 2, time: '19:00' },
  walked: { day: 2, time: '19:50' },
  night: { day: 3, time: '04:35' },
  dawn: { day: 3, time: '05:05' },
  midnight: { day: 4, time: '00:00' },
  beforeDawn: { day: 4, time: '03:30' },
  afterDawn: { day: 4, time: '03:40' },
};

/**
 * In clip pixels of the closer view: the camp's ring and fire, and the land beside each house, which leaves out the
 * camp. The settlers walk home from the quarry above, so they go in, and come out, on the near sides of the houses.
 */
const HOME_BOXES = {
  camp: { x: 395, y: 315, width: 130, height: 110 },
  upperHouse: { x: 420, y: 190, width: 160, height: 125 },
  leftHouse: { x: 240, y: 285, width: 150, height: 170 },
};
/**
 * In the pylon the camp box differed from the bare map at midnight in 882 pixels with two households at home and in
 * 1632 with all 8 settlers at the camp, a share of 0.54, in both of two runs. At 03:30 the land beside the upper and
 * the left house held 0 and 0 tunic pixels, and at 03:40 they held 97 and 100. The same boxes of the page with no
 * houses held 0 and 15 at 03:40, where those of the left box are the bare ground's.
 */
const HOME_LIMITS = { campShare: [0.3, 0.75], tunicsBefore: 5, tunicsAfter: 40, tunicsWithoutHomes: 30 };
const HOME_CLIP = { crop: { x: 180, y: 0, width: 480, height: 455 }, width: 480, colors: 64 };

SCENARIOS.households = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const sites = (page) => page.getByRole('status', { name: 'House site' });
  const closer = async (page) => {
    await page.mouse.move(HOME_FOCUS.x, HOME_FOCUS.y);
    await page.mouse.wheel(0, BUILD_CLOSER);
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
  };
  const stops = ['midnight', 'beforeDawn', 'afterDawn'];
  const visit = async (page, label) => {
    const shots = {};
    for (const name of stops) {
      await session.reach(page, HOME_STOPS[name]);
      await session.still(page);
      shots[name] = await session.screenshot(page, `${label}-${name}`);
    }
    return shots;
  };

  const town = await session.open(CLIP, { record: true, clock: 'paused' });
  const { page } = town;
  await takeView(session, page, BUILD_VIEW);
  await session.reach(page, BUILD_STOPS.marked);
  for (const [key, pattern, from, to] of HOME_ORDERS) {
    await page.keyboard.press(key);
    await session.drag(page, from, to);
    const line = await said(page, pattern);
    session.check(`the ${key.slice(3)} order is given`, pattern.test(line), `the status line reads "${line}"`);
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('KeyH');
  for (const [index, spot] of HOME_SPOTS.entries()) {
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.up();
    const line = await said(page, /House site placed/);
    session.check(`house site ${index + 1} is placed`, /^House site placed/.test(line), `the status line reads "${line}"`);
    await page.mouse.move(spot.x + 200, spot.y + 150);
    await session.settle(page);
  }
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const finished = await session.runUntil(page, async () => (await sites(page).count()) === 0 && session.gameMinutes(page), {
    every: HOME_STEP,
    until: HOME_STOPS.dusk,
  });
  session.check(
    'both houses are finished before the dusk of day 2',
    finished !== null && finished < clockMinutes(HOME_STOPS.dusk),
    finished === null ? `a site label still stood at ${clockText(clockMinutes(HOME_STOPS.dusk))}` : `the last site label was gone at the stop at ${clockText(finished)}`,
  );
  await closer(page);
  await session.screenshot(page, 'households-homes');
  await session.reach(page, HOME_STOPS.dusk);
  const from = town.since();
  await session.reach(page, HOME_STOPS.walked, { speed: '1' });
  await session.reach(page, HOME_STOPS.night);
  await session.reach(page, HOME_STOPS.dawn, { speed: '1' });
  const to = town.since();
  const homes = await visit(page, 'households');
  await session.finishClips(town.context, page, [{ label: 'households-dusk-and-dawn', from, to, ...HOME_CLIP }]);
  seen.push(...town.errors);

  const others = {};
  for (const [label, search] of [['plain', ''], ['bare', '?swarm=off']]) {
    const opened = await session.open(CLIP, { search, clock: 'paused' });
    await takeView(session, opened.page, BUILD_VIEW);
    await closer(opened.page);
    others[label] = await visit(opened.page, label);
    await opened.context.close();
    seen.push(...opened.errors);
  }
  const housed = changedIn(homes.midnight, others.bare.midnight, CLIP.width, HOME_BOXES.camp);
  const everyone = changedIn(others.plain.midnight, others.bare.midnight, CLIP.width, HOME_BOXES.camp);
  const share = housed / everyone;
  session.check(
    'at midnight the two households without a home stand at the camp, and the two with one do not',
    share >= HOME_LIMITS.campShare[0] && share <= HOME_LIMITS.campShare[1],
    `the camp differs from the bare map in ${housed} pixels with two households at home and in ${everyone} with all 8 settlers there, ` +
      `a share of ${share.toFixed(2)}, needs ${HOME_LIMITS.campShare.join(' to ')}`,
  );
  const tunics = (png, box) => pixelsIn(png, CLIP.width, box, TUNIC_IN_SHADE).count;
  for (const house of ['upperHouse', 'leftHouse']) {
    const before = tunics(homes.beforeDawn, HOME_BOXES[house]);
    const after = tunics(homes.afterDawn, HOME_BOXES[house]);
    const without = tunics(others.plain.afterDawn, HOME_BOXES[house]);
    session.check(
      `at dawn the household of the ${house === 'upperHouse' ? 'upper' : 'left'} house comes out beside it`,
      before <= HOME_LIMITS.tunicsBefore && after >= HOME_LIMITS.tunicsAfter && without <= HOME_LIMITS.tunicsWithoutHomes,
      `${before} tunic pixels beside the house at ${clockText(clockMinutes(HOME_STOPS.beforeDawn))} and ${after} at ` +
        `${clockText(clockMinutes(HOME_STOPS.afterDawn))}, and ${without} in the same box on the page with no houses; needs at most ` +
        `${HOME_LIMITS.tunicsBefore}, at least ${HOME_LIMITS.tunicsAfter}, and at most ${HOME_LIMITS.tunicsWithoutHomes}`,
    );
  }
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The hunger scenario's stops on seed 7 with no orders. The camp's 24 food last the dusks of days 1 to 3, so the clip
 * runs from just before the last meal, at the spring dusk of day 3 at 19:12, at 8× until the settlement has died out
 * at the summer dusk of day 6 at 20:24. The settler's panel is read by day, when a settler is easy to click, on the
 * days between its first and its third missed meal.
 */
const HUNGER_STOPS = {
  firstDusk: { day: 1, time: '22:00' },
  secondDusk: { day: 2, time: '22:00' },
  lastMeal: { day: 3, time: '18:55' },
  oneMissed: { day: 5, time: '12:00' },
  twoMissed: { day: 6, time: '12:00' },
};
const HUNGER_SEARCH = '?seed=7';
const HUNGER_NAMES = ['Merek', 'Elsi', 'Ulvar', 'Ysa', 'Jorrin', 'Fenna', 'Dorran', 'Nella'];
/** The clip leaves out the camera controls at the bottom and plays 3 times as fast as it was recorded. */
const HUNGER_CLIP = { crop: { x: 0, y: 0, width: 960, height: 496 }, width: 640, colors: 48, speed: 3 };
/** Wheel pixels from the opening view of about 120 m in to about 49 m, so the settlers at the camp show in the clip. */
const HUNGER_WHEEL = -600;
/**
 * From the last meal the clock steps a game hour at a time, reading the news and the camp, until the end shows, by day
 * 7 at most. Each stop adds a pause to the clip, and with stops every 30 minutes it took 8.4 MB.
 */
const HUNGER_RUN = { every: 60, until: { day: 7, time: '12:00' } };

function hungerDriver(session) {
  const stockpiles = (page) => page.getByRole('status', { name: 'Stockpiles' });
  const news = (page) => page.getByRole('log', { name: 'Settlement news' });
  const diedOut = (page) => page.getByRole('alertdialog', { name: 'The settlement has died out' });
  const food = async (page) =>
    stockpiles(page).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { camp: Number(rows['Barn and camp food']), homes: Number(rows['Food in homes']) };
    });
  const lines = async (page) => (await news(page).count()) > 0 ? news(page).locator('p').allTextContents() : [];
  return { stockpiles, news, diedOut, food, lines };
}

SCENARIOS.hunger = async (session) => {
  const seen = [];
  const { diedOut, food, lines } = hungerDriver(session);
  const { reads, text, tunics, click } = selectionDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));

  const town = await session.open(CLIP, { record: true, search: HUNGER_SEARCH, clock: 'paused' });
  const { page } = town;
  const opening = await food(page);
  session.check('the camp opens with 24 food and the homes with none', opening.camp === 24 && opening.homes === 0, `at ${await at(page)} the Stockpiles panel reads ${opening.camp} food at the camp and ${opening.homes} in homes`);
  for (const [stop, left] of [['firstDusk', 16], ['secondDusk', 8]]) {
    await session.reach(page, HUNGER_STOPS[stop]);
    const read = await food(page);
    session.check(`after the dusk of day ${HUNGER_STOPS[stop].day} the camp holds ${left} food`, read.camp === left, `at ${await at(page)} the panel reads ${read.camp} food at the camp`);
  }
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, HUNGER_WHEEL);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  await session.reach(page, HUNGER_STOPS.lastMeal);
  const beforeLast = await food(page);
  session.check('before the last meal the camp holds 8 food', beforeLast.camp === 8, `at ${await at(page)} the panel reads ${beforeLast.camp}`);

  const from = town.since();
  const heard = new Map();
  const camps = [];
  const listen = async () => {
    for (const line of await lines(page)) if (!heard.has(line)) heard.set(line, await at(page));
    camps.push((await food(page)).camp);
    return diedOut(page).isVisible();
  };
  if (!(await session.runUntil(page, listen, HUNGER_RUN))) fail(`the settlement had not died out by ${await at(page)}`);
  const to = town.since() + 3;
  const ended = await session.gameMinutes(page);
  await page.waitForTimeout(3000);
  const later = await session.gameMinutes(page);
  session.check('the clock stops when the settlement has died out', later === ended, `the clock read ${clockText(ended)} when the message showed and ${clockText(later)} 3 s later`);
  session.check('the settlement dies out at the dusk of day 6', clockText(ended).startsWith('day 6 2'), `the message showed at ${clockText(ended)}`);
  await session.screenshot(page, 'hunger-died-out');
  const message = (await diedOut(page).textContent()).trim();
  session.check('the message says that the settlement has died out and offers a new map', /died out/.test(message) && (await diedOut(page).getByRole('button', { name: 'New map' }).count()) === 1, `the dialog reads "${message}"`);

  const said = [...heard.entries()].map(([line, when]) => `"${line}" by ${when}`);
  const named = (pattern) => HUNGER_NAMES.filter((name) => [...heard.keys()].some((line) => pattern.test(line) && line.includes(name)));
  const hungry = named(/went hungry/);
  const starved = named(/starved/);
  session.check('the news names all 8 settlers as they go hungry', hungry.length === 8, `named ${hungry.join(', ') || 'nobody'}; heard ${said.join('; ')}`);
  session.check('the news names all 8 settlers as they starve', starved.length === 8, `named ${starved.join(', ') || 'nobody'}`);
  session.check('the camp is empty from the last meal on', camps.slice(-1)[0] === 0 && camps.every((left, i) => i === 0 || left <= camps[i - 1]), `the camp read ${[...new Set(camps)].join(', ')} food while the clock ran`);

  await diedOut(page).getByRole('button', { name: 'New map' }).click();
  await page.getByRole('status', { name: 'Date' }).filter({ hasText: /^Day 1/ }).waitFor();
  await session.settle(page);
  const fresh = await food(page);
  const seed = new URL(page.url()).searchParams.get('seed');
  session.check('New map opens a new map with 24 food at the camp', fresh.camp === 24 && seed !== '7' && (await diedOut(page).count()) === 0, `the page opened seed ${seed} with ${fresh.camp} food at the camp`);
  await session.finishClips(town.context, page, [{ label: 'hunger-last-meal-to-death', from, to, ...HUNGER_CLIP }]);
  seen.push(...town.errors);

  const panel = await session.open(CLIP, { search: HUNGER_SEARCH, clock: 'paused' });
  await session.reach(panel.page, HUNGER_STOPS.oneMissed);
  await session.still(panel.page);
  const aim = await session.screenshot(panel.page, 'hunger-settler-aim');
  let picked = { read: null };
  for (const spot of (await tunics(panel.page, aim)).slice(0, 8)) {
    const read = await click(panel.page, { x: spot.x, y: spot.y });
    picked = { spot, read };
    if (settlerPanel(read)) break;
  }
  session.check(`at ${await at(panel.page)} a settler that missed its first meal reads hungry`, picked.read?.rows['Missed meals'] === '1, hungry', `the panel reads "${text(picked.read)}"`);
  await session.screenshot(panel.page, 'hunger-settler-panel');
  await session.reach(panel.page, HUNGER_STOPS.twoMissed);
  const second = await reads(panel.page);
  session.check(`at ${await at(panel.page)} the same settler has missed two meals`, second?.title === picked.read?.title && second?.rows['Missed meals'] === '2, hungry', `the panel reads "${text(second)}"`);
  await panel.context.close();
  seen.push(...panel.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The aging scenario. A settler's age follows from its birth tick: 5 years of age in a game year, so a year of age is
 * 7,200 ticks. A starting settler of age `a` is born at tick `-a * 7200`, so every settler of a new game turns a year
 * older at tick 7,200, 17:36 on day 3, and dies of old age at the first dawn at which it has reached its life span.
 * `scripts/ages.ts` prints the ages and spans the seed gives, from the game's own modules. The `settlers` setting, which
 * only a page with `clock=paused` takes, starts the map with settlers of stated ages and spans.
 */
const AGES = join(ROOT, 'scripts/ages.ts');
const AGING_SEARCH = '?seed=7';
/** Household 1's man is 70 with a span of 70, so he has reached it at the first tick and dies at the first dawn. */
const OLD_SETTLERS = 'm70:70,w66:80;m68:80,w67:80;m64:80,w69:80;m72:80,w61:80';
const OLD_AGES = [70, 66, 68, 67, 64, 69, 72, 61];
const AGING_STOPS = {
  beforeTurn: { day: 3, time: '17:30' },
  turnUntil: { day: 3, time: '17:45' },
  turn: { day: 3, time: '17:36' },
  beforeDawn: { day: 2, time: '04:40' },
  dawnUntil: { day: 2, time: '05:00' },
};
/** Wheel pixels in from the opening view, so the settlers wandering near the camp at noon stand apart enough to click one by one. */
const AGING_WHEEL = -900;
const AGING_CLIP = { width: 640, colors: 64 };
const AGE_READING = /^(Man|Woman), (\d+)$/;

function agingDriver(session) {
  const { reads, text, tunics, click } = selectionDriver(session);
  const ageOf = (read) => Number(AGE_READING.exec(read?.rows?.['Sex and age'] ?? '')?.[2] ?? NaN);
  const seedAges = (seed) => {
    const run = spawnSync('bun', [AGES, '--seed', String(seed), '--json'], { cwd: ROOT, encoding: 'utf8' });
    if (run.status !== 0) fail(`ages.ts failed: ${run.stderr}`);
    return JSON.parse(run.stdout);
  };
  /** Zooms in on the camp and clicks every tunic of a paused frame, and returns the distinct settlers' panels by name. Read at noon, when the settlers have wandered apart. */
  const readAll = async (page, label) => {
    await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
    await page.mouse.wheel(0, AGING_WHEEL);
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
    const png = await session.screenshot(page, label);
    const panels = new Map();
    for (const spot of (await tunics(page, png)).slice(0, 24)) {
      const read = await click(page, { x: spot.x, y: spot.y });
      if (settlerPanel(read) && !panels.has(read.title)) panels.set(read.title, read);
    }
    return panels;
  };
  /** Clicks the tunics of a paused frame until the panel of the settler named `title` opens, and returns its panel or null. */
  const selectNamed = async (page, title, label) => {
    const png = await session.screenshot(page, label);
    for (const spot of (await tunics(page, png)).slice(0, 24)) {
      const read = await click(page, { x: spot.x, y: spot.y });
      if (read?.title === title) return read;
    }
    return null;
  };
  return { reads, text, ageOf, seedAges, readAll, selectNamed };
}

SCENARIOS.aging = async (session) => {
  const seen = [];
  const { reads, text, ageOf, seedAges, readAll, selectNamed } = agingDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const seeded = seedAges(7);
  const byName = new Map(seeded.map((row) => [row.name, row]));
  const agreeing = (panels, wanted) => [...panels.values()].map((read) => ({ read, wanted: wanted(read) })).map(({ read, wanted }) => ({ name: read.title, reads: read.rows['Sex and age'], wanted, ok: ageOf(read) === wanted }));
  const describe = (rows) => rows.map(({ name, reads, wanted }) => `${name} "${reads}" against ${wanted}`).join(', ') || 'nobody';

  const seed = await session.open(CLIP, { record: true, search: AGING_SEARCH });
  const panels = await readAll(seed.page, 'aging-seed-settlers');
  const seedRows = agreeing(panels, (read) => byName.get(read.title)?.age);
  session.check(
    `on a verification page without the settlers setting, every settler clicked at ${await at(seed.page)} reads the age seed 7 gives it, from 18 to 30`,
    seedRows.length >= 6 && seedRows.every(({ ok, wanted }) => ok && wanted >= 18 && wanted <= 30),
    `${seedRows.length} of ${seeded.length} settlers read: ${describe(seedRows)}`,
  );
  const chosen = await selectNamed(seed.page, [...panels.keys()][0], 'aging-seed-aim');
  if (!chosen) fail('no click selected the first settler read again');
  await session.reach(seed.page, AGING_STOPS.beforeTurn);
  const from = seed.since();
  const ages = [];
  const turned = await session.runUntil(
    seed.page,
    async () => {
      const read = await reads(seed.page);
      ages.push({ at: await at(seed.page), title: read?.title, age: ageOf(read) });
      return ages.length > 1 && ages.at(-1).age !== ages.at(-2).age ? ages.at(-1) : null;
    },
    { every: 1, until: AGING_STOPS.turnUntil },
  );
  await session.screenshot(seed.page, 'aging-turned');
  const before = ages.at(-2);
  session.check(
    `the selected settler's age turns a year older at ${clockText(clockMinutes(AGING_STOPS.turn))}, tick 7,200, which is its birth tick plus its age on day 1 and one more year of 7,200 ticks`,
    Boolean(turned) && turned.title === chosen?.title && turned.at === clockText(clockMinutes(AGING_STOPS.turn)) && before?.age === byName.get(chosen?.title)?.age && turned.age === before.age + 1,
    `${chosen?.title} read ${ages.map(({ at, age }) => `${age} at ${at}`).join(', ')}`,
  );
  await session.reach(seed.page, { day: 3, time: '17:40' });
  await session.finishClips(seed.context, seed.page, [{ label: 'aging-age-turns', from, to: seed.since(), ...AGING_CLIP }]);
  seen.push(...seed.errors);

  const player = await session.open(CLIP, { search: `${AGING_SEARCH}&settlers=${OLD_SETTLERS}`, clock: 'player' });
  await session.pause(player.page);
  await session.reach(player.page, { day: 1, time: '12:00' });
  const playerRows = agreeing(await readAll(player.page, 'aging-player-settlers'), (read) => byName.get(read.title)?.age);
  session.check(
    "a player's page, without clock=paused, ignores the settlers setting and its settlers have the ages seed 7 gives",
    playerRows.length >= 6 && playerRows.every(({ ok }) => ok),
    `at ${await at(player.page)}, ${playerRows.length} settlers read: ${describe(playerRows)}`,
  );
  await player.context.close();
  seen.push(...player.errors);

  const old = await session.open(CLIP, { record: true, search: `${AGING_SEARCH}&settlers=${OLD_SETTLERS}` });
  const { page } = old;
  const stated = await readAll(page, 'aging-old-settlers');
  const statedAges = [...stated.values()].map(ageOf);
  session.check(
    'the settlers setting starts the map with the stated ages',
    stated.size >= 6 && statedAges.every((age) => OLD_AGES.includes(age)),
    `${stated.size} settlers read ${[...stated.values()].map((read) => `${read.title} "${read.rows['Sex and age']}"`).join(', ')}`,
  );
  const eldest = [...stated.values()].find((read) => ageOf(read) === 70);
  if (!eldest || !(await selectNamed(page, eldest.title, 'aging-old-aim'))) fail(`no click selected the settler of 70; read ${[...stated.keys()].join(', ')}`);
  await session.reach(page, AGING_STOPS.beforeDawn);
  const dawnFrom = old.since();
  const heard = new Map();
  const readings = [];
  const died = await session.runUntil(
    page,
    async () => {
      for (const line of (await page.getByRole('log', { name: 'Settlement news' }).count()) > 0 ? await page.getByRole('log', { name: 'Settlement news' }).locator('p').allTextContents() : []) if (!heard.has(line)) heard.set(line, await at(page));
      const read = await reads(page);
      readings.push({ at: await at(page), doing: read?.rows.Doing });
      return read?.rows.Doing?.startsWith('Died') ? { read, at: await at(page) } : null;
    },
    { every: 1, until: AGING_STOPS.dawnUntil },
  );
  const deathLine = `Day 2, 04:48. ${eldest.title} died of old age.`;
  session.check(
    `${eldest.title}, 70 with a span of 70, dies of old age at the first dawn, 04:48 on day 2, and the first stop after it shows it`,
    died?.at === 'day 2 04:49' && died.read.rows.Doing === 'Died of old age at 70' && died.read.rows['Sex and age'] === 'Man, 70',
    `the panel read ${readings.map(({ at, doing }) => `"${doing}" at ${at}`).join(', ')}; at the end "${text(died?.read)}"`,
  );
  session.check(`the news says "${deathLine}" at the dawn it happens`, heard.has(deathLine), `heard ${[...heard.entries()].map(([line, when]) => `"${line}" by ${when}`).join('; ') || 'nothing'}`);
  await session.reach(page, { day: 2, time: '04:52' });
  const dawnTo = old.since();
  await session.screenshot(page, 'aging-died-of-old-age');
  const { uiBoxes, apart } = selectionDriver(session);
  const after = await reads(page);
  for (const size of READY_SIZES) {
    await page.setViewportSize(size);
    await session.settle(page);
    await session.still(page);
    const { ok, detail } = apart(await uiBoxes(page));
    session.check(`at ${size.width}x${size.height} the panel of the settler who died of old age covers no other panel`, ok && after?.rows.Doing === 'Died of old age at 70', `${text(after)}; ${detail}`);
    await session.screenshot(page, `aging-dead-panel-${size.width}x${size.height}`);
  }
  await page.setViewportSize(CLIP);
  await session.settle(page);
  await session.finishClips(old.context, page, [{ label: 'aging-dies-of-old-age', from: dawnFrom, to: dawnTo, ...AGING_CLIP }]);
  seen.push(...old.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The eating scenario. On seed 7 the camp opens empty, with `?food=0`, and the player gives #27's first-year orders at
 * 08:00 on day 1, with the page paused at its first tick: the forager's hut on (136, 127) and a Chop on each of its
 * four log trees, from the view of `foraging`. The hut stands by midday, its two foragers bring food in that afternoon
 * and put it down at dusk, so 6 settlers miss their first meal. On day 2 the foragers' units reach the camp in the
 * morning. The scenario selects the first hungry settler a click finds.
 */
const EATING_SEARCH = '?seed=7&food=0';
const EATING_STOPS = {
  look: [{ day: 2, time: '07:30' }, { day: 2, time: '08:00' }, { day: 2, time: '08:30' }],
  last: { day: 2, time: '15:00' },
  pair: { day: 2, time: '15:30' },
};
/** Game minutes between two reads of the panel while the settler may set out, so a walk of a few tiles shows at two stops at least. */
const EATING_STEP = 3;
/** Wall seconds of the recording kept before the walk starts and after the meal. */
const EATING_MARGIN = 2;
const EATING_CLIP = { crop: { x: 0, y: 0, width: 760, height: 490 }, width: 640, colors: 48 };
const EATING_WALK = 'Walking to the camp to eat';

SCENARIOS.eating = async (session) => {
  const { reads, text, uiBoxes, skipOf, tunicPixels, click } = selectionDriver(session);
  const { said } = siteDriver(session);
  const { food } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const play = await session.open(CLIP, { record: true, search: EATING_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page);
  const opening = await food(page);
  session.check('the camp opens with no food', opening.camp === 0, `at ${await at(page)} the Stockpiles panel reads ${opening.camp} food at the camp`);
  await page.keyboard.press('KeyC');
  for (const spot of FORAGE_SPOTS.trees) await page.mouse.click(spot.x, spot.y);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await page.keyboard.press('KeyG');
  await page.mouse.move(FORAGE_SPOTS.hut.x, FORAGE_SPOTS.hut.y, { steps: 3 });
  await page.mouse.click(FORAGE_SPOTS.hut.x, FORAGE_SPOTS.hut.y);
  const placed = await said(page, /^Forager's hut site placed/);
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const siteCount = await page.getByRole('status', { name: "Forager's hut site" }).count();
  session.check("the player's orders place the hut site", siteCount === 1, `${siteCount} forager's hut site labels at ${await at(page)}, after the status line read "${placed}"`);

  // Settlers who stand together make one patch of tunic, so the clicks aim at the fullest cells of 12 pixels.
  const select = async (shot) => {
    const png = await session.screenshot(page, shot);
    const boxes = skipOf(await uiBoxes(page));
    const cells = new Map();
    for (const { x, y } of await tunicPixels(page, png)) {
      if (boxes.some((box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)) continue;
      const key = `${Math.floor(x / 12)},${Math.floor(y / 12)}`;
      const cell = cells.get(key) ?? { count: 0, x: 0, y: 0 };
      cells.set(key, { count: cell.count + 1, x: cell.x + x, y: cell.y + y });
    }
    for (const cell of [...cells.values()].sort((a, b) => b.count - a.count).slice(0, 16)) {
      const read = await click(page, { x: cell.x / cell.count, y: cell.y / cell.count });
      clicked.push(`${shot}: ${read?.title ?? 'nothing'} ${read?.rows?.['Missed meals'] ?? ''}`);
      if (settlerPanel(read) && read.rows['Missed meals'] === '1, hungry') return read;
    }
    return null;
  };
  const clicked = [];
  let hungry = null;
  for (const stop of EATING_STOPS.look) {
    await session.reach(page, stop);
    await session.still(page);
    hungry = await select(`eating-aim-${stop.time.replace(':', '')}`);
    if (hungry) break;
  }
  if (!hungry) fail(`no click found a hungry settler by ${clockText(clockMinutes(EATING_STOPS.look.at(-1)))}: ${clicked.join('; ')}`);
  const panel = page.getByRole('region', { name: 'Selection' });
  const width = async () => (await panel.boundingBox())?.width ?? 0;
  const widths = [await width()];
  const name = hungry.title;
  session.check(`${name} missed the meal of the first dusk and reads hungry`, hungry.rows['Missed meals'] === '1, hungry', `at ${await at(page)} the panel reads "${text(hungry)}"`);
  await session.screenshot(page, 'eating-hungry');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);

  const seen = [];
  let walking = null;
  let fed = null;
  let from = null;
  let to = null;
  let now = await session.gameMinutes(page);
  while (!fed && now < clockMinutes(EATING_STOPS.last)) {
    await session.reach(page, clockAt(now + EATING_STEP));
    now = await session.gameMinutes(page);
    const read = await reads(page);
    const camp = (await food(page)).camp;
    seen.push(`${clockText(now)} ${read?.rows.Doing} (${read?.rows['Missed meals']}, camp ${camp})`);
    if (read?.title !== name) break;
    if (!walking && read.rows.Doing === EATING_WALK) {
      walking = { read, camp, when: now };
      from = play.since() - EATING_MARGIN - 3;
      widths.push(await width());
      await session.screenshot(page, 'eating-walking');
    }
    if (read.rows['Missed meals'] === 'None') {
      fed = { read, when: now };
      widths.push(await width());
      await session.screenshot(page, 'eating-fed');
      to = play.since() + EATING_MARGIN;
    }
  }
  session.check(
    `with food at the camp by day, ${name} walks there to eat`,
    walking !== null && walking.camp > 0,
    walking ? `at ${clockText(walking.when)} the panel reads "${text(walking.read)}" and the camp holds ${walking.camp}` : `never read "${EATING_WALK}": ${seen.join('; ')}`,
  );
  session.check(
    `${name} eats at the camp by day, which clears the missed meal`,
    fed !== null && walking !== null && fed.when > walking.when && fed.when < clockMinutes({ day: 2, time: '18:00' }),
    fed ? `at ${clockText(fed.when)} the panel reads "${text(fed.read)}"` : `still hungry at ${clockText(now)}: ${seen.join('; ')}`,
  );
  session.check('the panel keeps its width while the settler walks to eat', widths.every((value) => Math.abs(value - widths[0]) < 1), `widths ${widths.map((value) => value.toFixed(1)).join(', ')} px`);
  session.check('the panel read at each stop', seen.length > 0, seen.join('; '));

  await session.reach(page, EATING_STOPS.pair);
  const pair = await reads(page);
  session.check(`at ${await at(page)} ${name}'s panel reads no missed meal`, pair?.title === name && pair.rows['Missed meals'] === 'None', `the panel reads "${text(pair)}"`);
  await session.screenshot(page, 'eating-pair');
  if (from !== null && to !== null) await session.finishClips(play.context, page, [{ label: 'eating-walk-to-eat', from: Math.max(from, 0), to, ...EATING_CLIP }]);
  else await play.context.close();
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

SCENARIOS.orders = async (session) => {
  const seen = [];
  const spot = (viewport, [fx, fy]) => ({ x: Math.round(fx * viewport.width), y: Math.round(fy * viewport.height) });
  const toolbar = (page) => page.getByRole('toolbar', { name: 'Orders' });
  const tool = (page, name) => toolbar(page).getByRole('button', { name, exact: true });
  const status = (page) => page.getByRole('status', { name: 'Order' });
  const pressedTools = async (page) => {
    const states = await Promise.all(TOOL_NAMES.map(async (name) => [name, await tool(page, name).getAttribute('aria-pressed')]));
    return states.filter(([, state]) => state === 'true').map(([name]) => name).join(', ');
  };
  const expectTool = async (page, name, wanted) => {
    const pressed = await pressedTools(page);
    session.check(name, pressed === wanted, `pressed: ${pressed || 'no tool'}`);
  };
  const expectSaid = async (page, name, pattern) => {
    const said = status(page).filter({ hasText: pattern });
    const ok = await said.waitFor({ timeout: 15_000 }).then(() => true, () => false);
    session.check(name, ok, `the status line reads "${(await status(page).textContent()) ?? ''}"`);
  };
  const marksIn = async (page, png) => session.orderPixels(png, page.viewportSize().width, await toolbar(page).boundingBox());
  const expectMarks = async (page, name, png, least) => {
    const counted = await marksIn(page, png);
    counted.preview = counted.fits + counted.blocks;
    const short = Object.entries(least).filter(([kind, fewest]) => counted[kind] < fewest);
    session.check(name, short.length === 0, Object.entries(least).map(([kind, fewest]) => `${kind} ${counted[kind]} of at least ${fewest}`).join(', '));
    return counted;
  };
  const dragOn = async (page, viewport, [from, to]) => {
    await session.drag(page, spot(viewport, from), spot(viewport, to));
  };
  const coverBox = (page, box, margin = COVER_MARGIN) => {
    const { width, height } = page.viewportSize();
    return {
      region: 'order',
      left: Math.max(0, Math.floor(((box.x - margin) * PROBE.width) / width)),
      top: Math.max(0, Math.floor(((box.y - margin) * PROBE.height) / height)),
      right: Math.min(PROBE.width, Math.ceil(((box.x + box.width + margin) * PROBE.width) / width)),
      bottom: Math.min(PROBE.height, Math.ceil(((box.y + box.height + margin) * PROBE.height) / height)),
    };
  };
  const boxOf = (viewport, [from, to]) => {
    const a = spot(viewport, from);
    const b = spot(viewport, to);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
  };
  const statusCover = async (page) => coverBox(page, (await status(page).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 });

  const clip = await session.open(CLIP, { record: true });
  const { page } = clip;
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, CLIP_WHEEL);
  await session.still(page);
  const start = await session.screenshot(page, 'orders-01-start');
  const cuts = [];

  let from = clip.since();
  await page.keyboard.press('KeyC');
  await expectTool(page, 'the C key picks Chop', 'Chop');
  await expectSaid(page, 'Chop says what a drag does', /Drag over trees/);
  const chop = boxOf(CLIP, CLIP_SPOTS.chop);
  await page.mouse.move(spot(CLIP, CLIP_SPOTS.chop[0]).x, spot(CLIP, CLIP_SPOTS.chop[0]).y);
  await page.mouse.down();
  await page.mouse.move(spot(CLIP, CLIP_SPOTS.chop[1]).x, spot(CLIP, CLIP_SPOTS.chop[1]).y, { steps: 6 });
  await expectSaid(page, 'a Chop drag counts the trees before the release', /Release to mark \d+ trees?/);
  await session.screenshot(page, 'orders-02-chop-dragging');
  await page.mouse.up();
  await expectSaid(page, 'a Chop drag marks trees', /\d+ trees? marked for felling/);
  await session.still(page);
  const chopped = await session.screenshot(page, 'orders-03-chopped');
  await expectMarks(page, 'marked trees show pins and outlines', chopped, { chop: 50 });
  const untouched = unionOf(unionOf(coverBox(page, chop, 60), await statusCover(page)), coverBox(page, (await toolbar(page).boundingBox())));
  session.expectSameOutside('a main-button drag with a tool marks instead of moving the camera', start, chopped, untouched, 0.5);
  cuts.push({ label: 'orders-chop', from, to: clip.since() });

  from = clip.since();
  await page.keyboard.press('KeyM');
  await expectTool(page, 'the M key picks Quarry', 'Quarry');
  await dragOn(page, CLIP, CLIP_SPOTS.quarry);
  await expectSaid(page, 'a Quarry drag marks rock', /\d+ rock tiles? marked for quarrying/);
  await session.still(page);
  await expectMarks(page, 'marked rock shows its outline', await session.screenshot(page, 'orders-04-quarried'), { quarry: 50 });
  cuts.push({ label: 'orders-quarry', from, to: clip.since() });

  from = clip.since();
  await page.keyboard.press('KeyP');
  await expectTool(page, 'the P key picks Stockpile', 'Stockpile');
  await dragOn(page, CLIP, CLIP_SPOTS.stockpile);
  await expectSaid(page, 'a Stockpile drag makes a zone', /\d+ tiles? joins? the stockpile zone/);
  await session.still(page);
  const stocked = await session.screenshot(page, 'orders-05-stockpile');
  await expectMarks(page, 'the stockpile zone shows its outline', stocked, { stockpile: 50 });
  cuts.push({ label: 'orders-stockpile', from, to: clip.since() });

  from = clip.since();
  await page.keyboard.press('KeyH');
  await expectTool(page, 'the H key picks House', 'House');
  const fits = spot(CLIP, CLIP_SPOTS.houseFits);
  await page.mouse.move(fits.x, fits.y, { steps: 3 });
  await expectSaid(page, 'a house that fits says so before it is placed', /Click to place the house site here/);
  await session.still(page);
  await expectMarks(page, 'a house that fits previews green', await session.screenshot(page, 'orders-06-house-fits'), { fits: 30 });
  await page.mouse.click(fits.x, fits.y);
  await expectSaid(page, 'a click places the house site', /House site placed/);
  await session.still(page);
  await expectMarks(page, 'the house site shows its outline', await session.screenshot(page, 'orders-07-house-placed'), { site: 30 });
  const refused = spot(CLIP, CLIP_SPOTS.houseOnStockpile);
  await page.mouse.move(refused.x, refused.y, { steps: 3 });
  await expectSaid(page, 'a house over the stockpile says why it does not fit before it is placed', /Cannot build here\. A stockpile stands in the way/);
  await session.still(page);
  const refusedBefore = await session.screenshot(page, 'orders-08-house-refused-preview');
  await expectMarks(page, 'a house that does not fit previews red', refusedBefore, { blocks: 10 });
  const coverBefore = await statusCover(page);
  await page.mouse.click(refused.x, refused.y);
  await expectSaid(page, 'a refused house says why after the click', /Cannot build here\. A stockpile stands in the way/);
  await session.still(page);
  const refusedAfter = await session.screenshot(page, 'orders-09-house-refused');
  session.expectSameOutside('a refused house changes nothing on the map', refusedBefore, refusedAfter, unionOf(coverBefore, await statusCover(page)), 0.05);
  cuts.push({ label: 'orders-house', from, to: clip.since() });

  from = clip.since();
  await page.keyboard.press('Delete');
  await expectTool(page, 'the Delete key picks Cancel', 'Cancel');
  await dragOn(page, CLIP, CLIP_SPOTS.cancel);
  await expectSaid(page, 'a Cancel drag removes orders', /Orders removed from \d+ tiles?/);
  const removed = Number(/from (\d+) tile/.exec((await status(page).textContent()) ?? '')?.[1] ?? 0);
  session.check('Cancel removes stockpile tiles as well as the nine of the site', removed > 9, `${removed} tiles removed`);
  await page.mouse.move(CLIP.width / 2, 20);
  await session.still(page);
  const cancelled = await expectMarks(page, 'Cancel leaves the other marks', await session.screenshot(page, 'orders-10-cancelled'), { chop: 50, quarry: 50 });
  session.check('Cancel removes the house site', cancelled.site < 30, `${cancelled.site} site pixels, needs fewer than 30`);
  await page.keyboard.press('Escape');
  await expectTool(page, 'Escape puts the tool away', '');
  session.check('the status line hides without a tool', await status(page).isHidden(), 'hidden');
  cuts.push({ label: 'orders-cancel', from, to: clip.since() + 1 });
  await session.finishClips(clip.context, page, cuts.map((cut) => ({ ...cut, width: 800 })));
  seen.push(...clip.errors);

  // Settlers fell marked trees and quarry marked rock while the clock runs, so the marks would not last to winter.
  const wide = await session.open(WIDE, { search: '?swarm=off' });
  const view = wide.page;
  await session.still(view);
  const bare = await session.screenshot(view, 'orders-11-bare');
  const none = await marksIn(view, bare);
  session.check('the map draws no order colors before any order', Object.values(none).every((count) => count < 30), JSON.stringify(none));
  for (const [key, order] of [['KeyC', 'chop'], ['KeyM', 'quarry'], ['KeyP', 'stockpile']]) {
    await view.keyboard.press(key);
    await dragOn(view, WIDE, ORDER_SPOTS[order]);
    await expectSaid(view, `the ${order} order lands on the 1280x720 view`, /marked|joins? the stockpile/);
  }
  await view.keyboard.press('KeyH');
  const placed = spot(WIDE, ORDER_SPOTS.houseFits);
  await view.mouse.click(placed.x, placed.y);
  await expectSaid(view, 'the house site lands on the 1280x720 view', /House site placed/);
  const hover = spot(WIDE, ORDER_SPOTS.houseOnStockpile);
  await view.mouse.move(hover.x, hover.y, { steps: 3 });
  await expectSaid(view, 'a house over the stockpile edge previews beside the marks', /Cannot build here\. A stockpile stands in the way/);

  // The preview follows the tile under the resting pointer as the view zooms, so it is green on some views and red on others.
  const every = { chop: 1, quarry: 1, stockpile: 1, site: 1, preview: 1 };
  const atLeast = (zoom) => Object.fromEntries(Object.keys(every).map((kind) => [kind, MARKS_AT_LEAST[zoom]]));
  const zooms = async (label) => {
    await session.still(view);
    await expectMarks(view, `every kind of mark reads ${label} at the opening view`, await session.screenshot(view, `orders-marks-${label}-mid`), atLeast('mid'));
    await view.mouse.wheel(0, NEAR_WHEEL);
    await session.still(view);
    await expectMarks(view, `every kind of mark reads ${label} at a near view`, await session.screenshot(view, `orders-marks-${label}-near`), atLeast('near'));
    await view.mouse.wheel(0, FAR_WHEEL);
    await session.still(view);
    await expectMarks(view, `every kind of mark reads ${label} at the farthest view`, await session.screenshot(view, `orders-marks-${label}-far`), atLeast('far'));
    await view.mouse.wheel(0, BACK_WHEEL);
    await session.still(view);
    for (const [where, place, reason] of [
      ['rock', ORDER_SPOTS.houseOnRock, /cannot stand on rock/],
      ['forest', ORDER_SPOTS.houseInForest, /Trees stand in the way/],
    ]) {
      const over = spot(WIDE, place);
      await view.mouse.move(over.x, over.y, { steps: 3 });
      await expectSaid(view, `a house over ${where} says why it does not fit, ${label}`, reason);
      await session.still(view);
      await expectMarks(view, `a refused house reads over ${where}, ${label}`, await session.screenshot(view, `orders-refused-${where}-${label}`), { blocks: REFUSED_AT_LEAST[where] });
    }
    await view.mouse.move(hover.x, hover.y, { steps: 3 });
  };
  await zooms('spring-noon');
  await session.reach(view, { day: 2, time: '00:00' });
  await zooms('spring-midnight');
  await session.reach(view, { day: 10, time: '12:00' });
  await zooms('winter-noon');
  await session.reach(view, { day: 11, time: '00:00' });
  await zooms('winter-midnight');

  await session.still(view);
  const beforeTurn = await session.screenshot(view, 'orders-12-before-turn');
  await session.drag(view, { x: 500, y: 300 }, { x: 700, y: 380 }, 'right');
  await session.still(view);
  session.expectChanged('a right-drag still turns the camera while a tool is active', beforeTurn, await session.screenshot(view, 'orders-13-turned'));
  await expectTool(view, 'the tool stays active through a right-drag', 'House');
  await view.keyboard.press('Escape');
  await expectTool(view, 'Escape puts House away', '');
  await tool(view, 'Chop').click();
  await expectTool(view, 'a click on Chop picks it', 'Chop');
  await tool(view, 'Chop').click();
  await expectTool(view, 'a second click on Chop puts it away', '');
  const inToolbar = () => toolbar(view).evaluate((node) => node.contains(document.activeElement));
  let stops = 0;
  for (; stops < 12 && !(await inToolbar()); stops++) await view.keyboard.press('Tab');
  session.check('the toolbar is one stop in the Tab order', await tool(view, 'Chop').evaluate((node) => node === document.activeElement), `${stops} presses of Tab reached it, at Chop`);
  const focused = () => view.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);
  const toolbarCover = coverBox(view, await toolbar(view).boundingBox());
  const beforeArrow = await session.screenshot(view, 'orders-15a-before-arrow');
  await view.keyboard.press('ArrowDown');
  await session.still(view);
  session.check('ArrowDown moves from Chop to Quarry', await tool(view, 'Quarry').evaluate((node) => node === document.activeElement), 'focus on Quarry');
  let afterArrow = await session.screenshot(view, 'orders-15b-after-arrow');
  session.expectSameOutside('an arrow key in the toolbar leaves the camera alone', beforeArrow, afterArrow, toolbarCover, 0.2);
  const column = await toolbar(view).getByRole('button').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  for (const [key, step, way] of [['ArrowRight', 1, 'below'], ['ArrowLeft', -1, 'above']]) {
    const before = afterArrow;
    const from = await focused();
    const to = column[(column.indexOf(from) + step + column.length) % column.length];
    await session.hold(view, key, 600);
    await session.still(view);
    const at = await focused();
    session.check(`a held ${key} in the toolbar moves the focus to the tool ${way}`, at === to, `from ${from} to ${at}, needs ${to}`);
    afterArrow = await session.screenshot(view, `orders-15c-after-${key}`);
    session.expectSameOutside(`a held ${key} in the toolbar leaves the camera alone`, before, afterArrow, toolbarCover, 0.2);
  }
  await view.keyboard.press('Enter');
  await expectTool(view, 'Tab, ArrowDown, and Enter pick Quarry', 'Quarry');
  await view.keyboard.press('Escape');
  await view.locator(WORLD).focus().catch(() => {});
  await session.still(view);
  const beforePan = await session.screenshot(view, 'orders-14-before-pan');
  await session.drag(view, { x: 800, y: 300 }, { x: 500, y: 450 });
  await session.still(view);
  session.expectChanged('a main-button drag with no tool moves the camera', beforePan, await session.screenshot(view, 'orders-15-panned'));
  const away = await focused();
  session.check('a drag on the map takes the focus out of the toolbar', !(await inToolbar()), `focus on ${away}`);
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    await session.still(view);
    const before = await session.screenshot(view, `orders-15d-before-${key}`);
    await session.hold(view, key, 600);
    await session.still(view);
    session.expectChanged(`a held ${key} pans the camera while the toolbar does not have focus`, before, await session.screenshot(view, `orders-15e-after-${key}`));
  }

  const panels = async (page) => ({
    clock: await page.getByRole('region', { name: 'Clock' }).boundingBox(),
    controls: await page.getByRole('complementary', { name: 'Camera controls' }).boundingBox(),
    toolbar: await toolbar(page).boundingBox(),
    status: await status(page).boundingBox(),
  });
  const expectApart = async (page, viewport) => {
    const boxes = await panels(page);
    const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
    const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    const named = Object.entries(boxes);
    const ok = named.every(([, box]) => inside(box)) && named.every(([a, boxA], i) => named.slice(i + 1).every(([, boxB]) => disjoint(boxA, boxB)));
    const detail = named.map(([name, box]) => `${name} ${box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing'}`).join('; ');
    session.check(`the toolbar, status line, clock, and camera controls fit apart at ${viewport.width}x${viewport.height}`, ok, detail);
  };
  await view.keyboard.press('KeyH');
  await view.mouse.move(hover.x, hover.y, { steps: 3 });
  await expectApart(view, WIDE);
  await wide.context.close();
  seen.push(...wide.errors);

  const narrow = await session.open({ width: 960, height: 600 });
  for (const size of [{ width: 960, height: 600 }, { width: 960, height: 540 }]) {
    await narrow.page.setViewportSize(size);
    await session.settle(narrow.page);
    await narrow.page.keyboard.press('KeyH');
    const at = spot(size, ORDER_SPOTS.houseFits);
    await narrow.page.mouse.move(at.x, at.y, { steps: 3 });
    await expectSaid(narrow.page, `House previews a site at ${size.width}x${size.height}`, /Click to place the house site here/);
    await session.still(narrow.page);
    await expectApart(narrow.page, size);
    const date = await narrow.page.getByRole('status', { name: 'Date' }).boundingBox();
    const time = await narrow.page.getByRole('timer', { name: 'Time of day' }).boundingBox();
    session.check(`the date stays on one line at ${size.width}x${size.height}`, date.height < time.height, `date ${date.height.toFixed(0)} px tall, time ${time.height.toFixed(0)} px`);
    await session.screenshot(narrow.page, `orders-${size.width}x${size.height}`);
    await narrow.page.keyboard.press('Escape');
  }
  await narrow.context.close();
  seen.push(...narrow.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `selecting` scenario selects what a player can read: a settler at work, a house site, the house it becomes, and
 * the camp. Settlers are found the way a player finds them, by the yellow of their tunics in a paused screenshot, and
 * the camp by its flame at night. The mark is the accent `#ffd27a` over the edge `#1b1f26`, drawn without light, so
 * both are counted by their exact colors, as what a selection adds to the same paused frame.
 */
const MARK_ACCENT = ([r, g, b]) => r >= 243 && Math.abs(g - 210) <= 12 && Math.abs(b - 122) <= 14;
const MARK_EDGE = ([r, g, b]) => Math.abs(r - 27) <= 8 && Math.abs(g - 31) <= 8 && Math.abs(b - 38) <= 8;
/** A click this far beside a settler's tunic still selects it. The game's reach is 16 pixels from the body. */
const SELECT_OFFSET = 10;
/** Pixels a press may travel before it is a drag. The game's limit is 5. */
const SELECT_DRAG = 80;
/** A click here is at least this far from every tunic, so it lands on bare ground. */
const BARE_CLEARANCE = 90;
/**
 * The follow steps the clock from 08:15, when the marks go down, `every` game minutes, and reads the panel at each
 * paused stop, until the settler has done this many different things or the clock reaches the stop.
 */
const FOLLOW = { distinct: 5, until: { day: 1, time: '11:20' }, every: 2 };
const SELECT_STOPS = {
  // At 08:00 all 8 settlers stand in the camp's 2 m, so at the opening view a click beside one lands among the others,
  // and at the nearest view it lands on the camp, where a settler wins a click only within 4 px of its body. By 09:00
  // every one has walked out of it, and the nearest view picks there.
  nearest: { day: 1, time: '09:00' },
  springMidnight: { day: 2, time: '00:00' },
  winterNoon: { day: 10, time: '12:00' },
  winterMidnight: { day: 11, time: '00:00' },
};
/** Where a click on the camp may land at the opening view: around the fire at 479, 266, well inside the camp's 2 m, 11 pixels at 120 m. */
const CAMP_FIRE = { x: 479, y: 266 };
const CAMP_AIM = { x: CAMP_FIRE.x - 8, y: CAMP_FIRE.y - 6, width: 16, height: 12 };
/**
 * A settler standing in the camp wins a click within 4 pixels of its body, so the scenario clicks the camp as a
 * player would, again when a settler took the click: first the blue tent, then the points around the fire farthest
 * from every lit tunic, at most this many times.
 */
const CAMP_TRIES = 6;
/** The dusty blue cloth of the tent behind the fire at the opening view, by day. */
const TENT_BLUE = ([r, g, b]) => b > r + 25 && b >= g && r > 70;
/** A turn of the camera by a right drag, so picking is tried at another camera yaw. */
const SELECT_TURN = 300;
const SELECT_CLIP = { crop: { x: 0, y: 0, width: 960, height: 540 }, width: 640, colors: 64 };
/**
 * The settler clip keeps the frames the page drew, at most 200 of them. How many frames the page draws in the follow
 * depends on the game minutes it runs, not on the wall time a slow machine takes: 342 at normal load on rj-firebat and
 * 327 under 12 busy processes. The cap bounds a faster machine too.
 */
const SELECT_SETTLER_CLIP = { ...SELECT_CLIP, width: 560, decimate: true, frames: 200 };
/**
 * The least that the mark adds to a paused frame, in pixels of each of its two colors. At its smallest the mark is a
 * ring of 12 pixels' radius with an accent band of 3 pixels, about 225 accent pixels, and an edge of 2 pixels on each
 * side. Tents, settlers, and the house hide part of it. On rj-firebat it added 144 and 164 by day on grass, 100 and
 * 100 on snow, 65 and 80 on the camp at spring midnight, and 65 and 77 on the camp at winter midnight.
 */
const MARK_LEAST = { accent: 40, edge: 40 };
/** The mark's center lies this near a tunic: it rings the selected settler. */
const MARK_ON_SETTLER = 30;
/** The mark's center moves at least this far while the settler walks to its work. */
const MARK_MOVES = 15;

/** Clusters of the pixels that `matches` accepts, in cells of 12 pixels, leaving out the `skip` boxes. Largest first. */
function spotsOf(png, { width, height }, matches, skip = []) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const cell = 12;
  const columns = Math.ceil(width / cell);
  const cells = new Map();
  const skipped = (x, y) => skip.some((box) => box && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (!matches([pixels[i], pixels[i + 1], pixels[i + 2]]) || skipped(x, y)) continue;
      const key = Math.floor(y / cell) * columns + Math.floor(x / cell);
      const found = cells.get(key) ?? { count: 0, x: 0, y: 0 };
      found.count += 1;
      found.x += x;
      found.y += y;
      cells.set(key, found);
    }
  }
  const spots = [];
  const seen = new Set();
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    const spot = { count: 0, x: 0, y: 0 };
    const open = [start];
    seen.add(start);
    while (open.length > 0) {
      const key = open.pop();
      const found = cells.get(key);
      spot.count += found.count;
      spot.x += found.x;
      spot.y += found.y;
      for (const dy of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          const next = key + dy * columns + dx;
          if (cells.has(next) && !seen.has(next) && Math.abs((next % columns) - (key % columns)) <= 1) {
            seen.add(next);
            open.push(next);
          }
        }
      }
    }
    spots.push({ count: spot.count, x: spot.x / spot.count, y: spot.y / spot.count });
  }
  return spots.sort((a, b) => b.count - a.count);
}

/** The points of `box`, in steps of 2 pixels, from the one farthest from every one of `points` to the nearest. */
function clearestIn(box, points) {
  const aims = [];
  for (let y = box.y; y <= box.y + box.height; y += 2) {
    for (let x = box.x; x <= box.x + box.width; x += 2) {
      aims.push({ x, y, clearance: points.reduce((least, point) => Math.min(least, Math.hypot(point.x - x, point.y - y)), Infinity) });
    }
  }
  return aims.sort((a, b) => b.clearance - a.clearance);
}

function selectionDriver(session) {
  const panel = (page) => page.getByRole('region', { name: 'Selection' });
  /** The panel as one round trip, so a frame from the worker cannot change it between two reads. */
  const reads = async (page) => {
    const found = await panel(page).evaluateAll((nodes) => {
      const node = nodes.find((candidate) => !candidate.hidden);
      if (!node) return null;
      const rows = {};
      // A control's buttons sit beside its value, so a row reads only the value before them.
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.firstChild?.textContent.trim() ?? '';
      return { title: node.querySelector('h2')?.textContent.trim() ?? '', note: node.querySelector('p')?.textContent.trim() ?? null, rows };
    });
    return found;
  };
  const text = (read) => (read ? [read.title, read.note, ...Object.entries(read.rows).map(([name, value]) => `${name}: ${value}`)].filter(Boolean).join('; ') : 'no panel');
  const boxOf = async (locator) => ((await locator.count()) > 0 && (await locator.first().isVisible()) ? locator.first().boundingBox() : null);
  /** The interface boxes that pixel searches leave out and that the panel must not cover. */
  const uiBoxes = async (page) => ({
    clock: await boxOf(page.getByRole('region', { name: 'Clock' })),
    toolbar: await boxOf(page.getByRole('toolbar', { name: 'Orders' })),
    stockpiles: await boxOf(page.getByRole('status', { name: 'Stockpiles' })),
    hints: await boxOf(page.getByRole('complementary', { name: 'Camera controls' })),
    status: await boxOf(page.getByRole('status', { name: 'Order' })),
    selection: await boxOf(panel(page)),
    news: await boxOf(page.getByRole('log', { name: 'Settlement news' })),
    readiness: await boxOf(page.getByRole('status', { name: 'Winter readiness' })),
  });
  const skipOf = (boxes) => Object.values(boxes).filter(Boolean);
  const tunics = async (page, png) => spotsOf(png, page.viewportSize(), UNIT_COLORS.villagers, skipOf(await uiBoxes(page)));
  const tunicPixels = async (page, png) => {
    const { width, height } = page.viewportSize();
    const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    const found = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        if (UNIT_COLORS.villagers([pixels[i], pixels[i + 1], pixels[i + 2]])) found.push({ x, y });
      }
    }
    return found;
  };
  const markOf = (page, png, boxes) => {
    const skip = skipOf(boxes);
    const accent = spotsOf(png, page.viewportSize(), MARK_ACCENT, skip);
    const count = accent.reduce((sum, spot) => sum + spot.count, 0);
    const center = count > 0 ? { x: accent.reduce((sum, s) => sum + s.x * s.count, 0) / count, y: accent.reduce((sum, s) => sum + s.y * s.count, 0) / count } : null;
    const edge = spotsOf(png, page.viewportSize(), MARK_EDGE, skip).reduce((sum, spot) => sum + spot.count, 0);
    return { accent: count, edge, center };
  };
  /** Clicks without moving between press and release, as a player clicks. */
  const click = async (page, at) => {
    await page.mouse.click(at.x, at.y);
    await session.still(page);
    return reads(page);
  };
  /** Selects the settler whose tunic shows most, clicking `offset` pixels to its right, from a paused frame. */
  const clickSettler = async (page, label, offset = SELECT_OFFSET) => {
    const png = await session.screenshot(page, label);
    const spots = await tunics(page, png);
    if (spots.length === 0) return { spot: null, read: null, png };
    const spot = spots[0];
    return { spot, read: await click(page, { x: spot.x + offset, y: spot.y }), png };
  };
  /** A point of the world far from every tunic and from every interface box. */
  const bareSpot = async (page, png) => {
    const spots = await tunics(page, png);
    const boxes = skipOf(await uiBoxes(page));
    const { width, height } = page.viewportSize();
    for (const at of [{ x: width / 2, y: height * 0.22 }, { x: width * 0.3, y: height * 0.3 }, { x: width * 0.7, y: height * 0.3 }, { x: width * 0.3, y: height * 0.75 }, { x: width * 0.7, y: height * 0.75 }]) {
      const clear = spots.every((spot) => Math.hypot(spot.x - at.x, spot.y - at.y) >= BARE_CLEARANCE);
      const free = boxes.every((box) => at.x < box.x - 20 || at.x > box.x + box.width + 20 || at.y < box.y - 20 || at.y > box.y + box.height + 20);
      if (clear && free) return at;
    }
    return null;
  };
  const apart = (boxes) => {
    const { selection, ...rest } = boxes;
    const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    const others = Object.entries(rest).filter(([, box]) => box);
    const ok = Boolean(selection) && others.every(([, box]) => disjoint(selection, box));
    const describe = (box) => (box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing');
    return { ok, detail: [`panel ${describe(selection)}`, ...others.map(([name, box]) => `${name} ${describe(box)}`)].join('; ') };
  };
  return { panel, reads, text, uiBoxes, skipOf, tunics, tunicPixels, markOf, click, clickSettler, bareSpot, apart };
}

/**
 * Whether a panel is a settler's: its title is the settler's name, and only a settler's panel has the Sex and age
 * row and the Household row, which names the household's living couple or counts its children. Before households the title was the word Settler,
 * before ages the row was Sex, and before births the Household row began with the household's number.
 */
const settlerPanel = (read) =>
  Boolean(read?.title) && /^(Man|Woman|Girl|Boy), \d+$/.test(read.rows?.['Sex and age'] ?? '') && /^(\S+( and \S+)?|\d+ child(ren)?)(, .+)?$/.test(read.rows?.Household ?? '');

const PANEL_ROWS = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/panelRows.ts');

/**
 * The readings of each row of each panel kind that `panelRows.ts` lists from the game's `PANELS`, as candidates of which
 * the page keeps the tallest, and the first of those as tall. `words` holds every reading that the game builds from its
 * word tables, as `panelRows.ts` prints them, and the rows here add the readings that the game builds at run time from
 * names and counts, at their longest. `name`, `woman`, and `man` are the widest names of any settler, of a woman, and of
 * a man, and the counts are the swarm's: 1,500 settlers in 750 households, whose names repeat, so two workers can share
 * a name. A household reads as its living couple, a man and a woman named in that order, then its other members and its
 * dead by count; 3 living children is the most a house of 5 holds, and 12 dead counts its dead with two digits. A
 * child's title names its parents. The camp's people split the 1,500 living between children and workers with four
 * digits on one side, the other in the plural or the singular. Its year counts each birth and each death in a row of the
 * villagers table's 4,096, one of which at least holds a settler the map started with, so a year has at most 4,095
 * births and 4,096 deaths. A farm's doing names each doing of its two farmers once, so every pair of its words is a
 * candidate. A site's goods read what it needs of each, and its builders the most a site takes, as `panelRows.ts`
 * prints them. A squad's title is the name of any squad the levy can form, and its men and its wounded count the most a
 * squad holds.
 */
const panelReadings = ({ name, woman, man, mostSettlers, mostBuilders, words, born, squadTitles, squadMen }) => {
  const settlers = [String(mostSettlers)];
  const couple = `${man} and ${woman}`;
  const household = [`${couple}, 3 children, 12 died`, `${couple}, 1 child, 1 died`, `${couple}, 3 kin, 12 died`];
  const farmerDoing = words.farm.Doing;
  const farmersDoing = farmerDoing.flatMap((first) => farmerDoing.filter((second) => second !== first).map((second) => `${first}; ${second}`));
  const workplace = (workers, places, rows) => ({ rows: { [workers]: places === 1 ? [name] : [`${name} and ${name}`], Places: [`${places} of ${places}`], ...rows } });
  const counted = {
    villager: {
      title: [...born.map((word) => `${name}, ${word} of ${couple}`), name],
      rows: { Household: household, 'Missed meals': ['2, hungry'], 'Cold nights': ['2, cold, clothed'] },
    },
    house: { rows: { Household: household, Food: ['16 of 16'], Firewood: ['6 of 6'] } },
    hut: workplace('Foragers', 2),
    lodge: workplace('Hunters', 2),
    woodshed: workplace('Woodcutter', 1, { Firewood: ['40 of 40'] }),
    tailor: workplace('Tailor', 1, { Clothing: ['8 of 8'] }),
    spearmaker: workplace('Spearmaker', 1, { Spears: ['12 of 12'] }),
    farm: workplace('Farmers', 2, { Doing: farmersDoing }),
    barn: { rows: { Food: ['120 of 120'] } },
    camp: {
      rows: {
        'Settlers here': settlers,
        Food: ['65535 of 65535'],
        Firewood: ['12 of 12'],
        Children: [String(mostSettlers)],
        Workers: [String(mostSettlers)],
        '50 or older': [String(mostSettlers)],
        'This year': ['4095 born, 4096 died'],
      },
    },
    site: { rows: { Work: ['100%'], Builders: [String(mostBuilders)] } },
    squad: { title: squadTitles, rows: { Men: [String(squadMen)], Wounded: [String(squadMen)] } },
  };
  return Object.fromEntries(
    [...new Set([...Object.keys(counted), ...Object.keys(words)])].map((kind) => {
      const rows = { ...counted[kind]?.rows };
      for (const [label, read] of Object.entries(words[kind] ?? {})) rows[label] = [...read, ...(rows[label] ?? [])];
      return [kind, { ...counted[kind], rows }];
    }),
  );
};

/**
 * Fills a copy of the open selection panel with the longest readings of each panel kind in `kinds`, or of every kind,
 * and measures each copy where the panel stands. A kind or a row without readings in `panelReadings` fails the run.
 * With `keep`, the copies stay on the page in place of the panel, for a screenshot, until `dropPanelCopies`.
 */
async function measurePanels(page, kinds = null, keep = false) {
  const run = spawnSync('bun', [PANEL_ROWS], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`panelRows.ts failed: ${run.stderr}`);
  const listed = JSON.parse(run.stdout);
  const node = page.getByRole('region', { name: 'Selection', includeHidden: true });
  const widest = await node.evaluate((node, names) => {
    const copy = node.cloneNode(false);
    copy.removeAttribute('aria-label');
    copy.hidden = false;
    const value = copy.appendChild(document.createElement('dl')).appendChild(document.createElement('dd'));
    const span = value.appendChild(Object.assign(document.createElement('span'), { style: 'white-space: nowrap' }));
    node.after(copy);
    const widths = names.map((name) => {
      span.textContent = name;
      return { name, width: span.getBoundingClientRect().width };
    });
    copy.remove();
    return widths.sort((x, y) => y.width - x.width).map(({ name }) => name);
  }, [...listed.women, ...listed.men]);
  const readings = panelReadings({ name: widest[0], woman: widest.find((name) => listed.women.includes(name)), man: widest.find((name) => listed.men.includes(name)), mostSettlers: listed.mostSettlers, mostBuilders: listed.mostBuilders, words: listed.words, born: listed.born, squadTitles: listed.squadTitles, squadMen: listed.squadMen });
  const panels = listed.kinds
    .filter(({ kind }) => !kinds || kinds.includes(kind))
    .map(({ kind, title, note, rows, needs }) => {
      const table = needs ? { rows: { ...Object.fromEntries(Object.entries(needs).map(([good, count]) => [good, [`${count}/${count}`]])), ...readings.site.rows } } : readings[kind];
      const titles = title === null ? table?.title : [title];
      if (!titles) fail(`panelReadings has no longest title for the ${kind} panel`);
      const missing = rows.filter(({ label }) => !table.rows[label]).map(({ label }) => label);
      if (missing.length > 0) fail(`panelReadings has no longest reading for the ${kind} panel's rows ${missing.join(', ')}`);
      return { kind, titles, note, rows: rows.map(({ label, buttons }) => ({ label, buttons, readings: table.rows[label] })) };
    });
  return node.evaluate((node, { panels, keep }) => {
    const keepLongest = (element, measured, texts) => {
      let best = null;
      for (const text of texts) {
        element.textContent = text;
        const { height } = measured.getBoundingClientRect();
        if (!best || height > best.height) best = { text, height };
      }
      element.textContent = best.text;
      return best.text;
    };
    return panels.map(({ kind, titles, note, rows }) => {
      const copy = node.cloneNode(true);
      copy.removeAttribute('aria-label');
      copy.removeAttribute('role');
      copy.hidden = false;
      copy.dataset.panelCopy = '';
      const title = copy.querySelector('h2');
      const noteLine = copy.querySelector('p');
      const list = copy.querySelector('dl');
      noteLine.textContent = note ?? '';
      noteLine.hidden = note === null;
      list.hidden = rows.length === 0;
      const values = rows.map(() => document.createElement('span'));
      const faced = [];
      list.replaceChildren(
        ...rows.flatMap(({ label, buttons }, row) => {
          const name = Object.assign(document.createElement('dt'), { textContent: label });
          const value = document.createElement('dd');
          const controls = buttons.map(({ text, name }) => Object.assign(document.createElement('button'), { type: 'button', textContent: text, ariaLabel: name }));
          buttons.forEach(({ faces }, index) => faces && faced.push({ button: controls[index], faces }));
          value.append(values[row], ...controls);
          return [name, value];
        }),
      );
      node.after(copy);
      // A switch's button changes its face with the switch, so each copy wears the widest face it can show.
      for (const { button, faces } of faced) {
        const widths = faces.map((face) => {
          button.textContent = face;
          return { face, width: button.getBoundingClientRect().width };
        });
        button.textContent = widths.sort((a, b) => b.width - a.width)[0].face;
      }
      const chosen = { title: keepLongest(title, title, titles) };
      rows.forEach(({ label, readings }, row) => (chosen[label] = keepLongest(values[row], values[row].parentElement, readings)));
      const { x, y, width, height } = copy.getBoundingClientRect();
      const fit = { kind, box: { x, y, width, height }, shown: copy.clientHeight, holds: copy.scrollHeight, wide: copy.clientWidth, needs: copy.scrollWidth, rows: rows.length, chosen };
      if (keep) node.style.visibility = 'hidden';
      else copy.remove();
      return fit;
    });
  }, { panels, keep });
}

const dropPanelCopies = (page) =>
  page.getByRole('region', { name: 'Selection', includeHidden: true }).evaluate((node) => {
    for (const copy of document.querySelectorAll('[data-panel-copy]')) copy.remove();
    node.style.visibility = '';
  });

/** Whether a measured copy of a panel shows every row: its content fits its height and its width. */
const showsEveryRow = (fit) => fit.holds <= fit.shown && fit.needs <= fit.wide;

SCENARIOS.selecting = async (session) => {
  const seen = [];
  const sites = siteDriver(session);
  const { reads, text, uiBoxes, skipOf, tunics, tunicPixels, markOf, click, clickSettler, bareSpot, apart } = selectionDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const fitsApart = async (page, what) => {
    const { ok, detail } = apart(await uiBoxes(page));
    session.check(`at 960x540 the ${what} panel covers no other panel`, ok, detail);
  };
  const markAdded = (page, before, after, boxes) => {
    const was = markOf(page, before, boxes);
    const now = markOf(page, after, boxes);
    return { accent: now.accent - was.accent, edge: now.edge - was.edge, center: now.center };
  };
  const expectMark = (where, mark) =>
    session.check(
      `${where} the mark shows in both of its colors`,
      mark.accent >= MARK_LEAST.accent && mark.edge >= MARK_LEAST.edge,
      `the selection adds ${mark.accent} accent and ${mark.edge} edge pixels, needs ${MARK_LEAST.accent} and ${MARK_LEAST.edge}`,
    );

  // A settler at work, a site, and the house it becomes, on one recorded page.
  const work = await session.open(CLIP, { record: true, clock: 'paused' });
  const { page } = work;
  await session.reach(page, BUILD_STOPS.marked);
  for (const { name, pattern, line } of await sites.markWork(page)) {
    session.check(`a ${name} drag marks its tiles`, pattern.test(line), `the status line reads "${line}"`);
  }
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, BUILD_CLOSER);
  await session.still(page);
  const followFrom = work.since();
  const unselected = await session.screenshot(page, 'selecting-before');
  const picked = await clickSettler(page, 'selecting-settler-aim');
  session.check(
    `at ${await at(page)} a click ${SELECT_OFFSET} px beside a settler selects it`,
    settlerPanel(picked.read),
    `${picked.spot ? `tunic at ${picked.spot.x.toFixed(0)},${picked.spot.y.toFixed(0)}` : 'no tunic found'}; the panel reads "${text(picked.read)}"`,
  );
  const firstBoxes = await uiBoxes(page);
  const firstShot = await session.screenshot(page, 'selecting-settler-start');
  const firstMark = markAdded(page, unselected, firstShot, firstBoxes);
  const firstTunics = await tunics(page, firstShot);
  const ringed = (mark, spots) => (mark.center ? Math.min(...spots.map((spot) => Math.hypot(spot.x - mark.center.x, spot.y - mark.center.y))) : Infinity);
  expectMark(`at ${await at(page)}, by day over the grass,`, firstMark);
  session.check(
    'the mark rings the selected settler',
    ringed(firstMark, firstTunics) <= MARK_ON_SETTLER,
    `the mark's center lies ${ringed(firstMark, firstTunics).toFixed(0)} px from the nearest tunic, needs at most ${MARK_ON_SETTLER}`,
  );

  const readings = [];
  const followed = async () => {
    const read = await reads(page);
    const doing = read?.rows.Doing;
    if (doing && readings.at(-1)?.doing !== doing) readings.push({ doing, carries: read.rows.Carries });
    return !read || new Set(readings.map((reading) => reading.doing)).size >= FOLLOW.distinct;
  };
  await session.runUntil(page, followed, FOLLOW);
  await session.still(page);
  const followTo = work.since();
  const followShot = await session.screenshot(page, 'selecting-settler');
  const followRead = await reads(page);
  const followBoxes = await uiBoxes(page);
  const followMark = markOf(page, followShot, followBoxes);
  const doings = readings.map((reading) => reading.doing);
  session.check(
    'the settler panel follows what the settler does',
    new Set(doings).size >= 3 && doings.some((doing) => /^Walking to /.test(doing)) && doings.some((doing) => /^(Chopping a tree|Quarrying stone|Building a house)$/.test(doing)),
    `it read, in order: ${doings.join(' > ') || 'nothing'}`,
  );
  const carriesMatch = ({ doing, carries }) => {
    const held = /^Carrying (a log|stone) /.exec(doing);
    return held ? carries === (held[1] === 'a log' ? '1 log' : '1 stone') : carries === 'Nothing';
  };
  session.check(
    'the Carries row agrees with what the settler is doing at every reading',
    readings.length > 0 && readings.every(carriesMatch),
    readings.map((reading) => `${reading.doing} / ${reading.carries}`).join(', ') || 'no readings',
  );
  const followTunics = await tunics(page, followShot);
  const moved = followMark.center && firstMark.center ? Math.hypot(followMark.center.x - firstMark.center.x, followMark.center.y - firstMark.center.y) : 0;
  session.check(
    `at ${await at(page)} the mark has followed the settler`,
    moved >= MARK_MOVES && ringed(followMark, followTunics) <= MARK_ON_SETTLER,
    `the mark moved ${moved.toFixed(0)} px, needs ${MARK_MOVES}; its center lies ${ringed(followMark, followTunics).toFixed(0)} px from the nearest tunic, needs at most ${MARK_ON_SETTLER}`,
  );
  await page.waitForTimeout(1000);
  const pausedRead = await reads(page);
  session.check('while paused the settler panel holds still', text(pausedRead) === text(followRead), `"${text(followRead)}" then "${text(pausedRead)}"`);
  await fitsApart(page, 'settler');
  for (const size of [CLIP, { width: 960, height: 600 }, WIDE]) {
    await page.setViewportSize(size);
    await session.settle(page);
    const [longest, squad] = await measurePanels(page, ['villager', 'squad']);
    const stockpilesBox = (await uiBoxes(page)).stockpiles;
    for (const [what, fit] of [['settler', longest], ['squad', squad]]) {
      session.check(
        `at ${size.width}x${size.height} the ${what} panel, with every row at its longest reading, stays clear of the Stockpiles panel and shows every row`,
        Boolean(stockpilesBox) && fit.box.y >= stockpilesBox.y + stockpilesBox.height && showsEveryRow(fit),
        `the panel of ${fit.rows} rows titled "${fit.chosen.title}" would be ${fit.box.width.toFixed(0)}x${fit.box.height.toFixed(0)} from y ${fit.box.y.toFixed(0)}, its rows taking ${fit.holds} px; the Stockpiles panel ends at y ${stockpilesBox ? (stockpilesBox.y + stockpilesBox.height).toFixed(0) : 'missing'}`,
      );
    }
  }
  await page.setViewportSize(CLIP);
  await session.still(page);

  await session.reach(page, BUILD_STOPS.placed);
  const placed = await sites.placeHouse(page, BUILD_SPOTS.closerHouse);
  session.check('a House click places the site and leaves the selection alone', /^House site placed/.test(placed.line) && settlerPanel(await reads(page)), `the status line reads "${placed.line}"; the panel reads "${text(await reads(page))}"`);
  const siteRead = await click(page, BUILD_SPOTS.closerHouse);
  session.check(
    `at ${await at(page)} a click on the site selects it and its panel reads what has arrived`,
    siteRead?.title === 'House site' && siteRead.rows.Logs === '0/12' && siteRead.rows.Stone === '0/6' && siteRead.rows.Work === 'Waiting for materials' && siteRead.rows.Builders === '0',
    `the panel reads "${text(siteRead)}"`,
  );
  await sites.runUntil(page, 'got half its work done', (label) => label?.percent >= 50);
  const siteFrom = work.since();
  await session.screenshot(page, 'selecting-site');
  const half = { label: await sites.reads(page), read: await reads(page) };
  const builders = Number(half.read?.rows.Builders);
  session.check(
    `at ${await at(page)} the site panel agrees with the site's label and counts the builders`,
    half.read?.title === 'House site' && half.read.rows.Logs === '12/12' && half.read.rows.Stone === '6/6' && half.read.rows.Work === `${half.label?.percent}%` && builders >= 1 && builders <= 4,
    `the label reads "${half.label?.text ?? 'nothing'}"; the panel reads "${text(half.read)}"`,
  );
  await fitsApart(page, 'site');
  await sites.runUntil(page, 'was finished', (label) => label === null);
  const houseShot = await session.screenshot(page, 'selecting-house');
  const houseRead = await reads(page);
  session.check(
    `at ${await at(page)} the selected site has become a house in the panel`,
    houseRead?.title === 'House' && houseRead.note === 'A finished house.',
    `the panel reads "${text(houseRead)}"`,
  );
  const houseMark = markOf(page, houseShot, await uiBoxes(page));
  session.check(
    'the mark rings the house',
    houseMark.accent >= MARK_LEAST.accent && houseMark.center && Math.hypot(houseMark.center.x - BUILD_SPOTS.closerHouse.x, houseMark.center.y - BUILD_SPOTS.closerHouse.y) <= 40,
    `${houseMark.accent} accent pixels centered at ${houseMark.center ? `${houseMark.center.x.toFixed(0)},${houseMark.center.y.toFixed(0)}` : 'nowhere'}, the house at ${BUILD_SPOTS.closerHouse.x},${BUILD_SPOTS.closerHouse.y}`,
  );
  await page.keyboard.press('Escape');
  await session.still(page);
  const cleared = await reads(page);
  session.check('Escape clears the selection', cleared === null, `the panel reads "${text(cleared)}"`);
  const reclicked = await click(page, BUILD_SPOTS.closerHouse);
  session.check('a click on the finished house selects the house', cleared === null && reclicked?.title === 'House', `after Escape the panel reads "${text(cleared)}", after the click "${text(reclicked)}"`);
  const siteTo = work.since() + 1;
  await page.waitForTimeout(1000);
  await session.finishClips(work.context, page, [
    { label: 'selecting-settler', from: followFrom, to: followTo, ...SELECT_SETTLER_CLIP },
    { label: 'selecting-site-to-house', from: siteFrom, to: siteTo, ...SELECT_CLIP },
  ]);
  seen.push(...work.errors);

  // A cancelled site clears its selection, and one Escape puts a tool away before the next clears the selection.
  const cancel = await session.open(CLIP, { clock: 'paused' });
  await takeView(session, cancel.page, BUILD_VIEW);
  await sites.placeHouse(cancel.page, BUILD_SPOTS.house);
  const chosen = await click(cancel.page, BUILD_SPOTS.house);
  await cancel.page.keyboard.press('KeyH');
  await cancel.page.mouse.click(BUILD_SPOTS.house.x, BUILD_SPOTS.house.y);
  const refused = await sites.said(cancel.page, /Another house stands in the way/);
  const withTool = await reads(cancel.page);
  await cancel.page.keyboard.press('Escape');
  const afterOneEscape = await reads(cancel.page);
  session.check(
    'with House active a click on the site places nothing and selects nothing, and one Escape puts the tool away and keeps the selection',
    chosen?.title === 'House site' && /Another house stands in the way/.test(refused) && withTool?.title === 'House site' && afterOneEscape?.title === 'House site' && !(await cancel.page.getByRole('button', { name: 'House', pressed: true }).count()),
    `selected "${text(chosen)}"; the status line read "${refused}"; with the tool "${text(withTool)}"; after Escape "${text(afterOneEscape)}"`,
  );
  await cancel.page.keyboard.press('Delete');
  await session.drag(cancel.page, { x: BUILD_SPOTS.house.x - 25, y: BUILD_SPOTS.house.y - 25 }, { x: BUILD_SPOTS.house.x + 25, y: BUILD_SPOTS.house.y + 25 });
  const removed = await sites.said(cancel.page, /^Orders removed/);
  await cancel.page.keyboard.press('Escape');
  await session.still(cancel.page);
  session.check('cancelling the selected site clears the selection', /^Orders removed/.test(removed) && (await reads(cancel.page)) === null, `the status line read "${removed}"; the panel reads "${text(await reads(cancel.page))}"`);
  await cancel.context.close();
  seen.push(...cancel.errors);

  // The camp, chosen at noon, when the settlers have wandered off it, and kept to midnight, and the mark by day, at night, and on snow, from the opening view.
  const camp = await session.open(CLIP, { search: `${FED}&${NO_STRAYS}` });
  const c = camp.page;
  const measureMark = async (where, label) => {
    const withMark = await session.screenshot(c, `selecting-${label}`);
    const boxes = await uiBoxes(c);
    await c.keyboard.press('Escape');
    await session.still(c);
    const without = await session.screenshot(c, `selecting-${label}-unselected`);
    expectMark(where, markAdded(c, without, withMark, boxes));
  };
  const selectCamp = async () => {
    const png = await session.screenshot(c, `selecting-camp-aim-${(await at(c)).replace(/\D/g, '')}`);
    const tent = spotsOf(png, CLIP, TENT_BLUE, []).find((spot) => Math.hypot(spot.x - CAMP_FIRE.x, spot.y - CAMP_FIRE.y) <= 24);
    const near = await tunicPixels(c, png);
    const aims = [...(tent ? [{ x: Math.round(tent.x), y: Math.round(tent.y) }] : []), ...clearestIn(CAMP_AIM, near)].slice(0, CAMP_TRIES);
    for (const [index, aim] of aims.entries()) {
      const read = await click(c, aim);
      if (read?.title === 'Camp') return { aim, read, tries: index + 1 };
    }
    return { aim: null, read: await reads(c), tries: aims.length };
  };
  const morning = await selectCamp();
  const morningAt = await at(c);
  session.check(
    `at ${morningAt} a click on the camp selects the camp`,
    morning.read?.title === 'Camp' && /^\d$/.test(morning.read.rows['Settlers here'] ?? ''),
    `${morning.aim ? `clicked ${morning.aim.x},${morning.aim.y}` : 'no click selected the camp'} after ${morning.tries} of at most ${CAMP_TRIES} clicks; the panel reads "${text(morning.read)}"`,
  );
  await session.reach(c, SELECT_STOPS.springMidnight);
  await session.still(c);
  const springRead = await reads(c);
  session.check(
    'the camp stays selected until midnight, and its panel then counts all 8 settlers there',
    springRead?.title === 'Camp' && springRead.rows['Settlers here'] === '8',
    `selected at ${morningAt}; at ${await at(c)} the panel reads "${text(springRead)}"`,
  );
  await fitsApart(c, 'camp');
  await measureMark('at spring midnight', 'camp');

  await session.reach(c, SELECT_STOPS.winterNoon);
  await session.still(c);
  const snowPick = await clickSettler(c, 'selecting-winter-aim');
  session.check('at winter noon a click beside a settler selects it', settlerPanel(snowPick.read), `the panel reads "${text(snowPick.read)}"`);
  await measureMark('at winter noon, over snow,', 'winter-noon');
  const winterCamp = await selectCamp();
  session.check('at winter noon a click on the camp selects it again', winterCamp.read?.title === 'Camp', `after ${winterCamp.tries} of at most ${CAMP_TRIES} clicks the panel reads "${text(winterCamp.read)}"`);
  await session.reach(c, SELECT_STOPS.winterMidnight);
  await session.still(c);
  const winterRead = await reads(c);
  session.check('at winter midnight the camp panel counts all 8 settlers there', winterRead?.title === 'Camp' && winterRead.rows['Settlers here'] === '8', `the panel reads "${text(winterRead)}"`);
  await measureMark('at winter midnight', 'winter-midnight');

  await c.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await c.mouse.wheel(0, READ_WHEELS.far);
  await session.still(c);
  const farPng = await session.screenshot(c, 'selecting-pick-farthest');
  const firelit = spotsOf(farPng, CLIP, FIRELIT, skipOf(await uiBoxes(c)))[0];
  const farRead = firelit ? await click(c, firelit) : null;
  session.check(
    'at the farthest zoom a click on the firelit camp selects one of the settlers ringed there',
    settlerPanel(farRead),
    `${firelit ? `firelit ground of ${firelit.count} px at ${firelit.x.toFixed(0)},${firelit.y.toFixed(0)}` : 'no firelit ground found'}; the panel reads "${text(farRead)}"`,
  );
  await camp.context.close();
  seen.push(...camp.errors);

  // Picking at the opening view and at the nearest zoom turned, a bare click, and a drag.
  const views = await session.open(CLIP, { clock: 'paused' });
  const v = views.page;
  const pickIn = async (name) => {
    const { spot, read, png } = await clickSettler(v, `selecting-pick-${name.replace(' ', '-')}`);
    session.check(
      `at the ${name} view a click ${SELECT_OFFSET} px beside a settler selects it`,
      settlerPanel(read),
      `${spot ? `tunic of ${spot.count} px at ${spot.x.toFixed(0)},${spot.y.toFixed(0)}` : 'no tunic found'}; the panel reads "${text(read)}"`,
    );
    const bare = await bareSpot(v, png);
    const cleared = bare ? await click(v, bare) : 'no bare spot';
    session.check(`at the ${name} view a click on bare ground clears the selection`, cleared === null, bare ? `clicked ${bare.x.toFixed(0)},${bare.y.toFixed(0)}; the panel reads "${text(cleared)}"` : 'no spot lies 90 px from every tunic');
    return spot;
  };
  const opening = await pickIn('opening');
  if (opening) {
    const before = await session.screenshot(v, 'selecting-drag-before');
    await session.drag(v, opening, { x: opening.x + SELECT_DRAG, y: opening.y + SELECT_DRAG / 2 });
    await session.still(v);
    const after = await session.screenshot(v, 'selecting-drag-after');
    session.check('a drag that starts on a settler moves the camera and selects nothing', (await reads(v)) === null && difference(before, after) > 2, `the panel reads "${text(await reads(v))}"; mean pixel difference ${difference(before, after).toFixed(2)}`);
  }
  await session.reach(v, SELECT_STOPS.nearest);
  await v.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await v.mouse.wheel(0, READ_WHEELS.near);
  await session.still(v);
  await session.drag(v, { x: CLIP.width / 2 - SELECT_TURN / 2, y: CLIP.height / 2 }, { x: CLIP.width / 2 + SELECT_TURN / 2, y: CLIP.height / 2 }, 'right');
  await session.still(v);
  await pickIn('nearest turned');
  await views.context.close();
  seen.push(...views.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `foraging` scenario plays the first year's hut of `src/sim/firstYear.ts` through the page, on seed 7 with the
 * camp's own 24 food: the forager's hut anchored on (136, 127), east of the camp at the forest's edge, and a Chop on
 * each of the four trees whose 8 logs build it. The view looks east from 23 m over the camp to the hut and the forest's
 * edge the foragers work on day 2, so a settler stands about 28 pixels tall and no tree stands between the camp and the
 * hut. `scripts/aim.ts` found the spots, each tile's center at that view, where the game's picker takes that tile:
 * `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7 '{"wheel":-1100,"turn":{"x":424,"y":20},"target":[132.5,126.5]}'
 * '[[136,127],[137,129],[138,130],[134,131],[135,134],[136.5,127.5,1.2]]'`. The roof spot is 1.2 m over the hut's middle.
 */
const FORAGE_VIEW = { wheel: -1100, turn: { x: 424, y: 20 }, pan: { x: 42, y: 90 } };
const FORAGE_SPOTS = {
  hut: { x: 505, y: 189 },
  roof: { x: 519, y: 154 },
  trees: [{ x: 555, y: 170 }, { x: 578, y: 152 }, { x: 615, y: 221 }, { x: 688, y: 211 }],
  // The middles of Merek's and Ysa's tunics at 08:10 on day 2, read from that paused frame. They walk in the shade of the
  // crowns there, where a tunic is too dark for `tunicPixels`.
  foragers: [{ x: 452, y: 217 }, { x: 560, y: 190 }],
};
const FORAGE_SEARCH = '?seed=7';
/**
 * The orders land at tick 0, 08:00, with the page paused there. The hut stands at 12:18, as in `scripts/first-year.ts`,
 * and Ysa and Jorrin take its places; after Fewer and More places at 12:20, Ysa and Merek hold them. Before sunrise on
 * day 2 only the settlers the fire lights show their tunics, and from 05:30 both foragers pick under the crowns on
 * x 140. At 08:10 both carry their first unit of the day to the camp in the open, on (134.7, 125.5) and
 * (135.6, 129.5). The camp holds 20 food then and 26 at 19:00.
 */
const FORAGE_FINISHED = { after: { day: 1, time: '11:30' }, before: { day: 1, time: '13:30' } };
const FORAGE_STOPS = { morning: { day: 2, time: '08:10' }, dusk: { day: 2, time: '19:00' } };
/** Game minutes between the stops that look for the hut's label to go. */
const FORAGE_STEP = 5;
const FORAGE_RISE = 4;
/** The fewest pixels of the green that previews a fitting site, as `orders` asks of a house. */
const FORAGE_PREVIEW_FITS = 30;
/**
 * The clip keeps the clock, the Stockpiles panel, the panel of the forager it follows, the camp, the hut, and the
 * forest's edge the foragers work on day 2. Played at twice its speed with 32 colors it took 3.3 MB, inside the 4 MB a
 * clip of the stage's demo set may take, where 48 colors took 4.2 MB.
 */
const FORAGE_CLIP = { crop: { x: 0, y: 0, width: 760, height: 490 }, width: 560, colors: 32, speed: 2 };
const FORAGER_DOING = /^(Walking to a tree to forage|Foraging|Carrying food to the camp|Looking for forage)$/;

/** Takes `view`, `FORAGE_VIEW` unless given, from the opening view at the `CLIP` size: a wheel zoom, a right drag that turns and tilts, and a drag that pans. */
async function takeForageView(session, page, view = FORAGE_VIEW) {
  const middle = { x: CLIP.width / 2, y: CLIP.height / 2 };
  const { wheel, turn, pan } = view;
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.wheel(0, wheel);
  await session.still(page);
  for (const [move, button] of [[turn, 'right'], [pan, 'left']]) {
    const from = { x: middle.x - move.x / 2, y: middle.y - move.y / 2 };
    await session.drag(page, from, { x: from.x + move.x, y: from.y + move.y }, button);
    await session.still(page);
  }
}

SCENARIOS.foraging = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, click } = selectionDriver(session);
  const { food, lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const label = (page) => page.getByRole('status', { name: "Forager's hut site" });
  const jobs = async (page) =>
    page.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { withJob: Number(rows['Settlers with a job']), withoutJob: Number(rows['Settlers with no job']) };
    });
  const panelReads = async (page, done) => {
    const deadline = Date.now() + 10_000;
    let read = await reads(page);
    while (!done(read) && Date.now() < deadline) {
      await page.waitForTimeout(100);
      read = await reads(page);
    }
    return read;
  };
  const clickHut = async (page) => {
    let read = null;
    for (const spot of [FORAGE_SPOTS.roof, FORAGE_SPOTS.hut]) {
      read = await click(page, spot);
      if (read?.title === "Forager's hut") break;
    }
    return read;
  };
  // Settlers who stand together make one patch of tunic, so the clicks aim at the fullest cells of 12 pixels instead.
  const clickForager = async (page, shot) => {
    await session.screenshot(page, shot);
    let read = null;
    for (const spot of FORAGE_SPOTS.foragers) {
      read = await click(page, spot);
      if (read?.rows?.Job === 'Forager') return read;
    }
    return read;
  };
  const named = (value) => (value ?? '').split(' and ').filter(Boolean);

  const play = await session.open(CLIP, { record: true, search: FORAGE_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page);
  const opening = { food: await food(page), jobs: await jobs(page) };
  session.check(
    'a new game opens with 24 food at the camp and all 8 settlers without a job',
    opening.food.camp === 24 && opening.jobs.withJob === 0 && opening.jobs.withoutJob === 8,
    `at ${await at(page)} the Stockpiles panel reads ${opening.food.camp} food at the camp, ${opening.jobs.withJob} settlers with a job and ${opening.jobs.withoutJob} with none`,
  );
  await page.keyboard.press('KeyC');
  const chopped = [];
  for (const spot of FORAGE_SPOTS.trees) {
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.up();
    chopped.push(await said(page, /^1 tree marked for felling/));
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await said(page, /Drag over trees/);
  }
  session.check('a Chop click on each of the four trees marks one tree', chopped.every((line) => /^1 tree marked for felling/.test(line)), chopped.map((line) => `"${line}"`).join(', '));
  const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
  await page.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + 2);
  await page.keyboard.press('KeyG');
  const toolPressed = await page.getByRole('button', { name: "Forager's hut", exact: true, pressed: true }).count();
  const hint = await said(page, /forager's hut on 2 by 2 tiles/);
  await page.mouse.move(FORAGE_SPOTS.hut.x, FORAGE_SPOTS.hut.y, { steps: 3 });
  const fits = await said(page, /Click to place the forager's hut site here/);
  await session.still(page);
  const preview = session.orderPixels(await session.screenshot(page, 'foraging-hut-preview'), CLIP.width, toolbar);
  session.check('a hut that fits previews green over its tiles', preview.fits >= FORAGE_PREVIEW_FITS, `${preview.fits} pixels of the fits color, needs ${FORAGE_PREVIEW_FITS}`);
  await page.mouse.down();
  await page.mouse.up();
  const placed = await said(page, /^Forager's hut site placed/);
  session.check(
    "G picks the Forager's hut tool, which previews and places a hut site with a click",
    toolPressed === 1 && /forager's hut on 2 by 2 tiles/.test(hint) && /Click to place the forager's hut site here/.test(fits) && /^Forager's hut site placed/.test(placed),
    `${toolPressed ? 'the tool is pressed' : 'no tool is pressed'}; the status line read "${hint}", then "${fits}", then "${placed}"`,
  );
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const siteLabel = (await label(page).count()) === 1 ? (await label(page).innerText()).replace(/\s+/g, ' ') : null;
  session.check(
    "the hut site's label reads 0 of 8 logs, no stone, and waits for materials",
    siteLabel !== null && /Logs\s*0\/8/.test(siteLabel) && !/Stone/.test(siteLabel) && /Waiting for materials/.test(siteLabel),
    `the label reads "${siteLabel ?? 'nothing'}"`,
  );
  await session.screenshot(page, 'foraging-site');

  const finished = await session.runUntil(page, async () => (await label(page).count()) === 0 && session.gameMinutes(page), {
    every: FORAGE_STEP,
    until: FORAGE_FINISHED.before,
  });
  await session.still(page);
  session.check(
    `the hut is finished on day 1 between ${FORAGE_FINISHED.after.time} and ${FORAGE_FINISHED.before.time}`,
    finished !== null && finished >= clockMinutes(FORAGE_FINISHED.after),
    finished === null ? `the label still stood at ${await at(page)}` : `the label was gone at the stop at ${clockText(finished)}`,
  );

  const hut = await clickHut(page);
  const hired = named(hut?.rows?.Foragers);
  session.check(
    `at ${await at(page)} the hut's panel says what it does and names its two foragers, with both places filled`,
    hut?.title === "Forager's hut" && /within 20 tiles/.test(hut.note ?? '') && hired.length === 2 && hut.rows.Places === '2 of 2',
    `the panel reads "${text(hut)}"`,
  );
  await session.screenshot(page, 'foraging-hut-panel');
  const hiredJobs = await jobs(page);
  session.check(
    'the Stockpiles panel counts 2 settlers with a job and 6 with none',
    hiredJobs.withJob === 2 && hiredJobs.withoutJob === 6,
    `${hiredJobs.withJob} with a job, ${hiredJobs.withoutJob} with none`,
  );
  const hiredNews = await lines(page);
  session.check(
    'the news names the two settlers who became foragers',
    hiredNews.some((line) => /became foragers\.$/.test(line) && hired.every((name) => line.includes(name))),
    `the news reads ${hiredNews.map((line) => `"${line}"`).join(', ') || 'nothing'}`,
  );

  await page.getByRole('button', { name: 'Fewer places' }).click();
  const fewer = await panelReads(page, (read) => read?.rows?.Places === '1 of 2');
  const fewerJobs = await jobs(page);
  const freed = hired.find((name) => !named(fewer?.rows?.Foragers).includes(name));
  const fewerNews = await lines(page);
  await session.screenshot(page, 'foraging-news');
  session.check(
    'Fewer places frees the forager that came last and leaves one place filled',
    fewer?.rows?.Places === '1 of 2' && named(fewer.rows.Foragers).length === 1 && named(fewer.rows.Foragers)[0] === hired[0] && fewerJobs.withJob === 1 && fewerJobs.withoutJob === 7,
    `the panel reads "${text(fewer)}"; the Stockpiles panel counts ${fewerJobs.withJob} with a job and ${fewerJobs.withoutJob} with none`,
  );
  session.check(
    'the news says the freed forager left the hut',
    freed !== undefined && fewerNews.some((line) => line.endsWith(`${freed} left the forager's hut.`)),
    `the news reads ${fewerNews.map((line) => `"${line}"`).join(', ') || 'nothing'}`,
  );
  await page.getByRole('button', { name: 'More places' }).click();
  const more = await panelReads(page, (read) => read?.rows?.Places === '2 of 2');
  const moreJobs = await jobs(page);
  session.check(
    'More places fills the place again by the nearest settler without a job',
    more?.rows?.Places === '2 of 2' && named(more.rows.Foragers).length === 2 && moreJobs.withJob === 2 && moreJobs.withoutJob === 6,
    `the panel reads "${text(more)}"; the Stockpiles panel counts ${moreJobs.withJob} with a job and ${moreJobs.withoutJob} with none`,
  );
  const foragers = named(more?.rows?.Foragers);
  await page.keyboard.press('Escape');

  await session.reach(page, FORAGE_STOPS.morning);
  await session.still(page);
  const forager = await clickForager(page, 'foraging-forager-aim');
  session.check(
    `at ${await at(page)} a forager's panel reads its job and what it does`,
    forager?.rows?.Job === 'Forager' && foragers.includes(forager.title) && FORAGER_DOING.test(forager.rows.Doing ?? ''),
    `the panel reads "${text(forager)}"`,
  );
  const whole = await page.getByRole('region', { name: 'Selection' }).evaluate((node) => ({ shown: node.clientHeight, holds: node.scrollHeight }));
  session.check(
    "at 960x540 the forager's panel shows every one of its rows",
    whole.holds <= whole.shown,
    `the panel is ${whole.shown} px tall and its rows take ${whole.holds} px`,
  );
  await session.screenshot(page, 'foraging-forager-panel');
  const morning = { at: await at(page), food: await food(page) };
  const from = play.since();
  await session.reach(page, FORAGE_STOPS.dusk);
  await session.still(page);
  const to = play.since();
  const dusk = { at: await at(page), food: await food(page), jobs: await jobs(page), forager: await reads(page) };
  await session.screenshot(page, 'foraging-dusk');
  session.check(
    `the food at the camp rises by at least ${FORAGE_RISE} from ${morning.at} to ${dusk.at}`,
    dusk.food.camp - morning.food.camp >= FORAGE_RISE,
    `the camp held ${morning.food.camp} food at ${morning.at} and ${dusk.food.camp} at ${dusk.at}`,
  );
  session.check(
    'the two foragers keep their places through the day',
    dusk.jobs.withJob === 2 && dusk.forager?.title === forager?.title && dusk.forager?.rows?.Job === 'Forager',
    `${dusk.jobs.withJob} settlers with a job at ${dusk.at}; the followed forager's panel reads "${text(dusk.forager)}"`,
  );
  await session.finishClips(play.context, page, [{ label: 'foraging-day', from, to, ...FORAGE_CLIP }]);
  seen.push(...play.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `sowing` scenario plays the first spring of `src/sim/firstYear.ts` `firstSpringCommands` through the page, on
 * seed 7 with the camp's own 24 food: a farm anchored on (136, 127), the hut's anchor, a field of 24 tiles of grass
 * from (129, 122) to (134, 125) north west of it, and a Chop on each of the four trees whose 8 logs build the farm, all
 * at tick 0, in that order. It takes `FORAGE_VIEW`, which looks east from 23 m over the camp, the field, and the farm.
 * `scripts/sowing.ts` plays the same commands in `src/sim` and gives the farm's farmers, the tiles sown at each stop,
 * and where each farmer stands, and `scripts/aim.ts` gives the pixel of each tile and of each farmer at that view.
 */
const SOW_SEARCH = '?seed=7';
const SOW_AIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/aim.ts');
const SOW_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/sowing.ts');
const SOW_TILES = {
  farm: [136, 127],
  roofs: [[136.5, 127.5, 1.5], [136.5, 127.5, 1.0]],
  field: { from: [129, 122], to: [134, 125] },
  forest: { from: [137, 123], to: [140, 124] },
  camp: { from: [126, 126], to: [128, 128] },
  onField: [131, 123],
  trees: [[137, 129], [138, 130], [134, 131], [135, 134]],
  // Grass beside the field on its north and west sides, which no order marks. The camp's trodden ground reaches the
  // tiles (128, 124) and (128, 125) beside the field's south west corner, and reads as soil.
  grass: [[128, 122], [128, 123], [129, 121], [130, 121], [131, 121], [132, 121], [133, 121], [134, 121], [135, 122], [135, 124]],
  // The field's corner on the forest side.
  cancel: [134, 122],
};
/** The middle of a settler's tunic over the ground it stands on, for a click that selects it. */
const SOW_TUNIC_RISE = 0.9;
/**
 * The stops. The farm stands at 12:18 on day 1, so the stop at 12:20 is the first that finds its label gone, and
 * from 12:40 both farmers sow the field's south east corner. Day 1 sows 10 tiles and day 2 the other 14. Day 3 is
 * the last of spring and day 4 the first of summer. The camp's 24 food last the dusks of days 1 to 3. By day the
 * settlers without a job wander over the field, so the cancel waits for the midnight after day 4, when everyone sits
 * at the camp.
 */
const SOW_STOPS = {
  bare: { day: 1, time: '12:00' },
  clipFrom: { day: 1, time: '12:15' },
  sowing: { day: 1, time: '13:00' },
  clipTo: { day: 1, time: '16:00' },
  midnight: { day: 2, time: '00:00' },
  midnightSown: { day: 3, time: '00:00' },
  daySown: { day: 3, time: '12:00' },
  summer: { day: 4, time: '12:00' },
  cancel: { day: 5, time: '00:00' },
};
const SOW_FINISHED = { day: 1, time: '13:30' };
const SOW_STEP = 5;
const FARMER_WORDS = /^(Walking to a field to sow|Sowing a field|Looking for a field to sow|Idle, the fields are sown|Idle, nothing is sown until spring|Idle, no field within 20 tiles of the farm)$/;
/**
 * A field tile draws soil at 75% over the lit ground and, once sown, 3 rows of shoots across it, each 40% of its third,
 * in pure colors that no light changes: the color of `SHOOT_STAGES` for the dawns since its sowing, from `stages` in
 * `src/render/orderMarks.ts`. `SHOOTS` matches the shoots of any stage, and `SOIL` the soil's brown, whose red leads
 * its green and blue as no grass, forest, or rock of the map does by day or by night.
 */
const SHOOT_STAGES = [[0xea, 0xf5, 0xb0], [0xb8, 0xe0, 0x5a], [0x5f, 0xe0, 0x4a], [0x22, 0xb8, 0x4a], [0x0e, 0x7d, 0x3a]];
const SHOOTS = (rgb) => SHOOT_STAGES.some((stage) => distance(rgb, stage) < ORDER_TOLERANCE);
const SOIL = ([r, g, b]) => r > g + 10 && g > b && r - b > 25 && r < 150;
const FIELD_OUTLINE = ([r, g, b]) => distance([r, g, b], [0xff, 0xe1, 0x4d]) < ORDER_TOLERANCE;
/** The half side of the box around a tile's center that the pixel checks read: about half a tile at this view. */
const SOW_HALF = 5;
/**
 * In the box of a sown tile the 3 rows of shoots take 40% of the tile, so about 48 of its 121 pixels, and the first
 * run read 37 to 63. A bare tile and grass draw none. Soil takes the rest of a sown tile's box, about 60%, and all of a
 * bare tile's, less the stones and tufts of grass that the scenery draws over a few tiles: the first run read a mean
 * of 94% on the bare field and 50% on the sown one, and 19% on the sown tile (130, 123) under a stone.
 */
const SOW_LEAST = { shoots: 20, soilBare: 0.85, soilSown: 0.4, outline: 300 };
const SOW_MOST = { shootsBare: 2, soilGrass: 0.05 };
/** The clip keeps the clock, the field, the farm, and the panel of the farmer it follows. */
const SOW_CLIP = { crop: { x: 0, y: 0, width: 640, height: 490 }, width: 560, colors: 48, decimate: true };

/** The pixel of each point at `FORAGE_VIEW` on a 960 by 540 page, from the game's camera rig under `bun`. */
function aimAt(points) {
  const run = spawnSync('bun', [SOW_AIM, '7', JSON.stringify(FORAGE_VIEW), JSON.stringify(points)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`aim.ts failed: ${run.stderr}`);
  const spots = run.stdout.split('\n').filter((line) => / at \{/.test(line)).map((line) => JSON.parse(/ at (\{[^}]*\})/.exec(line)[1]));
  if (spots.length !== points.length) fail(`aim.ts printed ${spots.length} spots for ${points.length} points`);
  return spots;
}

/** For each spot, the shoots, the soil, and the outline in the box of `SOW_HALF` around it, as counts and shares. */
function fieldLook(png, width, spots) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return spots.map(({ x, y }) => {
    const found = { shoots: 0, soil: 0, all: 0 };
    for (let row = y - SOW_HALF; row <= y + SOW_HALF; row++) {
      for (let column = x - SOW_HALF; column <= x + SOW_HALF; column++) {
        const i = (row * width + column) * 3;
        const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
        found.all += 1;
        if (SHOOTS(rgb)) found.shoots += 1;
        else if (SOIL(rgb)) found.soil += 1;
      }
    }
    return { shoots: found.shoots, soil: found.soil / found.all };
  });
}

SCENARIOS.sowing = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, click, uiBoxes } = selectionDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  const describe = (box) => (box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing');
  const tileName = ([x, y]) => `(${x}, ${y})`;
  const label = (page) => page.getByRole('status', { name: 'Farm site', includeHidden: true });

  const stops = Object.values(SOW_STOPS);
  const run = spawnSync('bun', [SOW_SIM, JSON.stringify(stops)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`sowing.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout);
  const simAt = Object.fromEntries(Object.keys(SOW_STOPS).map((name, index) => [name, sim.stops[index]]));
  const fieldTiles = sim.field;
  const [farmSpot, ...roofSpots] = aimAt([SOW_TILES.farm, ...SOW_TILES.roofs]);
  const [fieldFrom, fieldTo, forestFrom, forestTo, campFrom, campTo, onField, cancelSpot] = aimAt([
    SOW_TILES.field.from, SOW_TILES.field.to, SOW_TILES.forest.from, SOW_TILES.forest.to, SOW_TILES.camp.from, SOW_TILES.camp.to, SOW_TILES.onField, SOW_TILES.cancel,
  ]);
  const treeSpots = aimAt(SOW_TILES.trees);
  const fieldSpots = aimAt(fieldTiles);
  const grassSpots = aimAt(SOW_TILES.grass);
  const farmerSpots = (stop) => (stop.farmers.length === 0 ? [] : aimAt(stop.farmers.map(({ x, y }) => [x - 0.5, y - 0.5, SOW_TUNIC_RISE])).map((spot, index) => ({ ...spot, name: stop.farmers[index].name })));
  const sownKey = (tiles) => tiles.map(tileName).join(' ');

  const play = await session.open(CLIP, { record: true, search: SOW_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page);
  const toolbar = page.getByRole('toolbar', { name: 'Orders' });
  const toToolbar = async () => {
    const box = await toolbar.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 2);
  };
  const corner = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const pressedTool = async () => (await toolbar.getByRole('button', { pressed: true }).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))).join(', ');
  const dragHeld = async (from, to, pending) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    const held = await said(page, pending);
    await page.mouse.up();
    return held;
  };

  await toToolbar();
  await page.keyboard.press('KeyO');
  const farmTool = { pressed: await pressedTool(), hint: await said(page, /farm on 2 by 2 tiles/) };
  await page.mouse.move(farmSpot.x, farmSpot.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  const farmPlaced = await said(page, /^Farm site placed\.$/);
  session.check(
    'O picks the Farm tool, and a click on (136, 127) places a farm site',
    farmTool.pressed === 'Farm' && farmTool.hint === `Click to place a farm on 2 by 2 tiles of open, level ground. Its farmers sow the fields within 20 tiles in spring.` && farmPlaced === 'Farm site placed.',
    `pressed: ${farmTool.pressed || 'no tool'}; the status line read "${farmTool.hint}", then "${farmPlaced}"`,
  );
  await page.keyboard.press('Escape');

  await toToolbar();
  await page.keyboard.press('KeyI');
  const fieldTool = { pressed: await pressedTool(), hint: await said(page, /^Drag over grass/) };
  const fieldPending = await dragHeld(fieldFrom, fieldTo, /^Release to add/);
  const fieldDone = await said(page, /join the field\.$/);
  session.check(
    `I picks the Field tool, and a drag from ${tileName(SOW_TILES.field.from)} to ${tileName(SOW_TILES.field.to)} marks the field's ${fieldTiles.length} tiles`,
    fieldTool.pressed === 'Field' &&
      fieldTool.hint === 'Drag over grass to mark a field. Farmers sow it in spring.' &&
      fieldPending === `Release to add ${fieldTiles.length} tiles to the field.` &&
      fieldDone === `${fieldTiles.length} tiles join the field.`,
    `pressed: ${fieldTool.pressed || 'no tool'}; the status line read "${fieldTool.hint}", then "${fieldPending}" while held, then "${fieldDone}"`,
  );
  const refused = [];
  for (const [where, from, to] of [['the forest', forestFrom, forestTo], ['the camp', campFrom, campTo]]) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    refused.push({ where, line: await said(page, /^No unmarked grass/) });
  }
  session.check(
    `a Field drag over ${SOW_TILES.forest.from}-${SOW_TILES.forest.to} in the forest and over the camp marks nothing and says why`,
    refused.every(({ line }) => line === 'No unmarked grass free of goods there can join a field.'),
    refused.map(({ where, line }) => `over ${where} "${line}"`).join('; '),
  );
  await page.keyboard.press('Escape');

  await toToolbar();
  await page.keyboard.press('KeyO');
  await page.mouse.move(onField.x, onField.y, { steps: 3 });
  const onFieldHover = await said(page, /^Cannot build here/);
  await page.mouse.down();
  await page.mouse.up();
  await session.settle(page);
  const sites = await label(page).count();
  session.check(
    `the Farm tool aimed onto the field at ${tileName(SOW_TILES.onField)} is refused with the field's words`,
    onFieldHover === 'Cannot build here. A field lies in the way. Cancel it first.' && sites === 1,
    `the status line read "${onFieldHover}"; after the click ${sites} farm site${sites === 1 ? '' : 's'}`,
  );
  await page.keyboard.press('Escape');

  await toToolbar();
  await page.keyboard.press('KeyC');
  const chopped = [];
  for (const spot of treeSpots) {
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.up();
    chopped.push(await said(page, /^1 tree marked for felling/));
    await corner();
    await said(page, /Drag over trees/);
  }
  session.check('a Chop click on each of the four trees marks one tree', chopped.every((line) => /^1 tree marked for felling/.test(line)), chopped.map((line) => `"${line}"`).join(', '));
  await page.keyboard.press('Escape');
  await corner();
  await session.still(page);
  await session.screenshot(page, 'sowing-orders');

  const lookAt = async (shot) => {
    await session.still(page);
    const png = await session.screenshot(page, shot);
    return { png, tiles: fieldLook(png, CLIP.width, fieldSpots), grass: fieldLook(png, CLIP.width, grassSpots) };
  };
  const shownSown = (look) => fieldTiles.filter((_, index) => look.tiles[index].shoots >= SOW_LEAST.shoots);
  const percent = (share) => `${(share * 100).toFixed(0)}%`;
  const tileReadings = (look) => fieldTiles.map((tile, index) => `${tileName(tile)} ${look.tiles[index].shoots}/${percent(look.tiles[index].soil)}`).join(', ');
  const expectField = async (stop, shot, what) => {
    const look = await lookAt(shot);
    const sown = simAt[stop].sown;
    const sownSet = new Set(sown.map(tileName));
    const shown = shownSown(look);
    const meanSoil = (sownOrNot) => {
      const shares = fieldTiles.filter((tile) => sownSet.has(tileName(tile)) === sownOrNot).map((tile) => look.tiles[fieldTiles.indexOf(tile)].soil);
      return shares.length === 0 ? null : shares.reduce((sum, share) => sum + share, 0) / shares.length;
    };
    const soil = { sown: meanSoil(true), bare: meanSoil(false) };
    const bareOk = fieldTiles.every((tile, index) => sownSet.has(tileName(tile)) || look.tiles[index].shoots <= SOW_MOST.shootsBare);
    session.check(
      `at ${await at(page)} ${what}: the ${sown.length} tiles the rules sow show shoots on soil, the other ${fieldTiles.length - sown.length} bare soil`,
      sownKey(shown) === sownKey(sown) && bareOk && (soil.sown === null || soil.sown >= SOW_LEAST.soilSown) && (soil.bare === null || soil.bare >= SOW_LEAST.soilBare),
      `shoots on ${shown.length}: ${sownKey(shown) || 'none'}; the rules sow ${sown.length}: ${sownKey(sown) || 'none'}; mean soil share ${soil.sown === null ? '' : `${percent(soil.sown)} on the sown tiles, needs ${percent(SOW_LEAST.soilSown)}; `}${soil.bare === null ? '' : `${percent(soil.bare)} on the bare tiles, needs ${percent(SOW_LEAST.soilBare)}; `}shoot pixels/soil share by tile: ${tileReadings(look)}`,
    );
    return look;
  };
  const expectGrass = async (look) => {
    const outline = pixelsIn(look.png, CLIP.width, { x: Math.min(...fieldSpots.map(({ x }) => x)) - 30, y: Math.min(...fieldSpots.map(({ y }) => y)) - 25, width: Math.max(...fieldSpots.map(({ x }) => x)) - Math.min(...fieldSpots.map(({ x }) => x)) + 60, height: Math.max(...fieldSpots.map(({ y }) => y)) - Math.min(...fieldSpots.map(({ y }) => y)) + 50 }, FIELD_OUTLINE).count;
    const grassOk = look.grass.every(({ shoots, soil }) => shoots <= SOW_MOST.shootsBare && soil <= SOW_MOST.soilGrass);
    session.check(
      `at ${await at(page)} the field shows its outline, and the grass beside it shows no soil and no shoots`,
      outline >= SOW_LEAST.outline && grassOk,
      `${outline} pixels of the outline's color around the field, needs ${SOW_LEAST.outline}; grass shoot pixels/soil share: ${SOW_TILES.grass.map((tile, index) => `${tileName(tile)} ${look.grass[index].shoots}/${percent(look.grass[index].soil)}`).join(', ')}`,
    );
  };

  await session.reach(page, SOW_STOPS.bare);
  const bare = await expectField('bare', 'sowing-field-day-bare', 'before the farm stands the field is bare');
  await expectGrass(bare);

  await session.reach(page, SOW_STOPS.clipFrom);
  const clipFrom = play.since();
  const finished = await session.runUntil(page, async () => (await page.getByRole('status', { name: 'Farm site' }).count()) === 0 && session.gameMinutes(page), {
    every: SOW_STEP,
    until: SOW_FINISHED,
  });
  await session.still(page);
  session.check(
    `the farm's label goes at the first stop after ${sim.stands?.at}, when the rules finish it`,
    finished !== null && sim.stands !== null && finished > sim.stands.minute && finished <= sim.stands.minute + SOW_STEP,
    finished === null ? `the label still stood at ${await at(page)}` : `the label was gone at the stop at ${clockText(finished)}`,
  );

  let farm = null;
  for (const spot of [...roofSpots, farmSpot]) {
    farm = await click(page, spot);
    if (farm?.title === 'Farm') break;
  }
  const farmers = (farm?.rows?.Farmers ?? '').split(' and ').filter(Boolean);
  session.check(
    `at ${await at(page)} the farm's panel says what it does and names its two farmers, ${sim.farmers.join(' and ')} as the rules hire them, with both places filled`,
    farm?.title === 'Farm' &&
      farm.note === 'Its farmers sow the fields within 20 tiles in spring and cut the crop once it is ripe.' &&
      farmers.join() === sim.farmers.join() &&
      farm.rows.Places === '2 of 2' &&
      farm.rows.Doing.split('; ').every((words) => FARMER_WORDS.test(words)),
    `the panel reads "${text(farm)}"`,
  );
  const boxes = {
    clock: await page.getByRole('region', { name: 'Clock' }).boundingBox(),
    hint: await page.getByRole('complementary', { name: 'Camera controls' }).boundingBox(),
    stockpiles: await page.getByRole('status', { name: 'Stockpiles' }).boundingBox(),
    selection: await page.getByRole('region', { name: 'Selection' }).boundingBox(),
  };
  const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= CLIP.width && box.y + box.height <= CLIP.height;
  const tools = await toolbar.getByRole('button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { name: node.getAttribute('aria-label'), box: { x, y, width, height } };
    }),
  );
  const toolsApart = tools.every(({ box }, index) => tools.every((other, place) => place === index || disjoint(box, other.box)));
  session.check(
    `the toolbar holds its ${TOOLBAR_TOOLS.length} tools, Field and Farm among them, each inside the page and clear of the others, of the clock, of the camera hint, of the Stockpiles panel, and of the farm's panel, at ${CLIP.width}x${CLIP.height}`,
    tools.map(({ name }) => name).join() === TOOLBAR_TOOLS.join() && tools.every(({ box }) => inside(box) && Object.values(boxes).every((other) => other && disjoint(box, other))) && toolsApart,
    `${tools.map(({ name, box }) => `${name} ${describe(box)}`).join('; ')}; ${Object.entries(boxes).map(([part, box]) => `${part} ${describe(box)}`).join('; ')}`,
  );
  await session.screenshot(page, `sowing-toolbar-${CLIP.width}x${CLIP.height}`);

  await session.reach(page, SOW_STOPS.sowing);
  await session.still(page);
  const farmSowing = await reads(page);
  session.check(
    `at ${await at(page)} the farm's panel reads what its farmers do`,
    farmSowing?.title === 'Farm' && /^(Walking to a field to sow|Sowing a field)(; (Walking to a field to sow|Sowing a field))?$/.test(farmSowing.rows.Doing ?? ''),
    `the panel reads "${text(farmSowing)}"`,
  );
  await session.screenshot(page, 'sowing-farm-panel');
  await page.keyboard.press('Escape');
  const clickFarmer = async (stop) => {
    const boxesNow = Object.values(await uiBoxes(page)).filter(Boolean);
    const clear = (spot) => spot.x > 0 && spot.y > 0 && spot.x < CLIP.width && spot.y < CLIP.height && boxesNow.every((box) => !(spot.x >= box.x && spot.x <= box.x + box.width && spot.y >= box.y && spot.y <= box.y + box.height));
    let read = null;
    for (const spot of farmerSpots(simAt[stop]).filter(clear)) {
      read = await click(page, spot);
      if (read?.rows?.Job === 'Farmer') return read;
    }
    return read;
  };
  const farmer = await clickFarmer('sowing');
  session.check(
    `at ${await at(page)} a farmer's panel reads its job and that it sows`,
    farmer?.rows?.Job === 'Farmer' && sim.farmers.includes(farmer.title) && /^(Walking to a field to sow|Sowing a field)$/.test(farmer.rows.Doing ?? ''),
    `the panel reads "${text(farmer)}"`,
  );
  await session.screenshot(page, 'sowing-farmer-panel');

  await session.reach(page, SOW_STOPS.clipTo);
  await session.still(page);
  const clipTo = play.since();
  const followed = await reads(page);
  await expectField('clipTo', 'sowing-field-clip-end', 'at the end of the clip the field is part sown');
  session.check(
    `at ${await at(page)} the followed farmer still sows, and the rules have sown ${simAt.clipTo.sown.length} tiles`,
    followed?.title === farmer?.title && /^(Walking to a field to sow|Sowing a field)$/.test(followed?.rows?.Doing ?? '') && simAt.clipTo.sown.length >= 3,
    `the panel reads "${text(followed)}"; the rules sow ${sownKey(simAt.clipTo.sown)}`,
  );
  await page.keyboard.press('Escape');
  await corner();

  await session.reach(page, SOW_STOPS.midnight);
  await expectField('midnight', 'sowing-field-midnight', 'at the first midnight the field is part sown');
  await session.reach(page, SOW_STOPS.midnightSown);
  await expectField('midnightSown', 'sowing-field-midnight-sown', 'at the second midnight the field is all sown');
  await session.reach(page, SOW_STOPS.daySown);
  const daySown = await expectField('daySown', 'sowing-field-day-sown', 'on the last day of spring the field is all sown');
  await expectGrass(daySown);
  const done = await clickFarmer('daySown');
  session.check(
    `at ${await at(page)}, the last day of spring, a farmer reads that the fields are sown`,
    done?.rows?.Job === 'Farmer' && done.rows.Doing === 'Idle, the fields are sown',
    `the panel reads "${text(done)}"`,
  );
  await page.keyboard.press('Escape');
  await corner();

  await session.reach(page, SOW_STOPS.summer);
  await session.still(page);
  const summer = await clickFarmer('summer');
  session.check(
    `at ${await at(page)}, the first day of summer, a farmer reads that the crop is growing`,
    summer?.rows?.Job === 'Farmer' && summer.rows.Doing === 'Idle, the crop is growing',
    `the panel reads "${text(summer)}"`,
  );
  await session.screenshot(page, 'sowing-farmer-summer');
  await page.keyboard.press('Escape');
  await corner();

  await session.reach(page, SOW_STOPS.cancel);
  await expectField('cancel', 'sowing-field-night-before-cancel', 'at the midnight after the first day of summer the field still stands sown');

  await toToolbar();
  await page.keyboard.press('Delete');
  await page.mouse.move(cancelSpot.x, cancelSpot.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  const cancelled = await said(page, /^Orders removed from/);
  await page.keyboard.press('Escape');
  await corner();
  const after = await lookAt('sowing-field-cancelled');
  await expectGrass(after);
  const index = fieldTiles.findIndex((tile) => tileName(tile) === tileName(SOW_TILES.cancel));
  const gone = after.tiles[index];
  const rest = fieldTiles.filter((_, other) => other !== index && after.tiles[other].shoots >= SOW_LEAST.shoots).length;
  session.check(
    `a Cancel click on the sown tile ${tileName(SOW_TILES.cancel)} removes its field, and it looks like the grass again while the other ${fieldTiles.length - 1} keep their shoots`,
    cancelled === 'Orders removed from 1 tile.' && gone.shoots <= SOW_MOST.shootsBare && gone.soil <= SOW_MOST.soilGrass && rest === fieldTiles.length - 1,
    `the status line read "${cancelled}"; the tile shows ${gone.shoots} shoot pixels and ${percent(gone.soil)} soil; ${rest} other tiles show shoots`,
  );

  await session.finishClips(play.context, page, [{ label: 'sowing-field', from: clipFrom, to: clipTo, ...SOW_CLIP }]);
  seen.push(...play.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `harvest` scenario plays a field from its sowing to its food in the barn through the page, on seed 7 with a camp
 * that starts with 56 food, enough for the dusks of days 1 to 7: 6.1's farm anchored on (136, 127), a field of 24 tiles
 * of grass from (130, 121) to (135, 124), a barn on (132, 126) between them and the camp, whose middle lies nearer every
 * field tile than the camp's center, and Chop and Quarry on the trees and the rock tile of their logs and stone, all at
 * tick 0. `scripts/harvest.ts` gives these orders and plays them in `src/sim`, with the farm's places taken away on the
 * night of day 6 and given back after the midnight of day 8, so the tiles that ripen at the dawn of day 7 stand ripe
 * through a midnight. `scripts/aim.ts` gives the pixel of each tile and each farmer at `HARVEST_VIEW`.
 */
const HARVEST_SEARCH = '?seed=7&food=56';
const HARVEST_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/harvest.ts');
/**
 * `FORAGE_VIEW`'s zoom and turn, panned to look at (131, 127), so the barn's rock tile at (122, 115) shows too, and the
 * field and the barn's door lie left of and below the `Winter readiness` panel that opens on the first day of autumn.
 */
const HARVEST_VIEW = { wheel: -1100, turn: { x: 424, y: 20 }, pan: { x: 28, y: 60 } };
const HARVEST_TILES = { farmRoofs: [[136.5, 127.5, 1.5], [136.5, 127.5, 1.0], [136.5, 127.5, 0]], barnRoofs: [[132.5, 126.5, 2.0], [132.5, 126.5, 1.0], [132.5, 126.5, 0]] };
/**
 * The stops, from `scripts/harvest.ts`. The farm stands at 12:13 on day 1, its farmers sow 4 tiles by 16:00 and the
 * other 20 on day 2, and the barn stands at 13:40 on day 2. The 10 tiles sown on day 1 ripen at the dawn of day 6,
 * 03:36, and the 14 of day 2 at the dawn of day 7, 04:48. On day 6 the barn holds its first 8 units at 06:40, both
 * farmers cut at 07:50, and Elsi carries food from the middle of the field at 11:50, clear of the barn's pick box. At midnight every settler sits at the camp, so the
 * tile checks of a midnight read every tile; by day a settler can stand on one.
 */
const HARVEST_STOPS = {
  bare: { day: 1, time: '12:00' },
  sownDay1: { day: 1, time: '16:00' },
  midnight2: { day: 2, time: '00:00' },
  day2: { day: 2, time: '12:00' },
  midnight3: { day: 3, time: '00:00' },
  day3: { day: 3, time: '12:00' },
  midnight4: { day: 4, time: '00:00' },
  day4: { day: 4, time: '12:00' },
  midnight5: { day: 5, time: '00:00' },
  day5: { day: 5, time: '12:00' },
  midnight6: { day: 6, time: '00:00' },
  clipFrom: { day: 6, time: '03:30' },
  dawn6: { day: 6, time: '03:40' },
  clipTo: { day: 6, time: '06:40' },
  cutting: { day: 6, time: '07:50' },
  carrying: { day: 6, time: '11:50' },
  day6: { day: 6, time: '12:00' },
  noFarmers: { day: 6, time: '21:00', places: [1, 0] },
  day7: { day: 7, time: '12:00' },
  midnight8: { day: 8, time: '00:00' },
  farmersBack: { day: 8, time: '00:30', places: [1, 2] },
  day8: { day: 8, time: '12:00' },
  midnight9: { day: 9, time: '00:00' },
};
const FIELD_STATES = ['bare', 'sown', 'ripe', 'cut', 'killed'];
/** The crop's colors from `FIELD_LOOK` in `src/render/orderMarks.ts`. The mark layer draws them after the light, so no light changes them. */
const CROP_RGB = { shadow: [0x3f, 0x2a, 0x16], ripe: [0xf0, 0xb4, 0x29], stubble: [0xd9, 0xc5, 0x8a], withered: [0x1f, 0x1c, 0x1a] };
/**
 * Adjacent stages of a sown tile differ by at least this much in the mean color of the tile's box, as a distance in
 * 8-bit RGB, by day and at midnight, so a player tells them apart at a glance.
 */
const STAGE_MARGIN = 20;
/**
 * In the box of 11 by 11 pixels around a tile's center, about half a tile, the rows of a sown tile draw about 48 pixels
 * of shoots, as `sowing` reads, a ripe tile's rows about 73 of gold, a cut tile's about 18 of stubble, a killed tile's
 * about 73 of withered rows, and the shadow about 12 more pixels at each dawn. A bare tile draws none of them, and soil
 * fills its box: `sowing` read a mean of 94% on a bare field. A box with no rows and less soil is hidden by a settler,
 * a sack, or a stone. A settler's dark clothes and a stone read as withered too: a settler at the dawn of day 6 put 28
 * such pixels in a box of `harvest`, and the stones of `HARVEST_STONES` 33 to 50, while a killed tile read 65 to 79.
 */
const CROP_LEAST = { shoots: 20, ripe: 30, stubble: 6, withered: 45, soilBare: 0.6, day: 20 };
/**
 * The scenery draws a stone over the field tile (130, 123), as `sowing`'s gotchas say, whose box reads 15 shoot pixels
 * when sown, and tufts and a stone over (130, 121), whose box reads 55% soil at night when bare. A check may read them
 * as unclear, never as another state. Stones read as dark as a shadow, so the shadow says nothing of a bare tile.
 */
const HARVEST_STONES = ['(130, 121)', '(130, 123)'];
const CROP_MOST = { none: 2 };
/** The clip keeps the clock, the field, the barn, and the barn's panel. */
const HARVEST_CLIP = { crop: { x: 0, y: 0, width: 720, height: 540 }, width: 560, colors: 64, decimate: true };

function cropLook(png, width, spots) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return spots.map(({ x, y }) => {
    const found = { shoots: 0, shadow: 0, ripe: 0, stubble: 0, withered: 0, soil: 0, stages: SHOOT_STAGES.map(() => 0), mean: [0, 0, 0] };
    for (let row = y - SOW_HALF; row <= y + SOW_HALF; row++) {
      for (let column = x - SOW_HALF; column <= x + SOW_HALF; column++) {
        const i = (row * width + column) * 3;
        const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
        for (const [name, color] of Object.entries(CROP_RGB)) if (distance(rgb, color) < ORDER_TOLERANCE) found[name] += 1;
        SHOOT_STAGES.forEach((stage, index) => {
          if (distance(rgb, stage) < ORDER_TOLERANCE) found.stages[index] += 1;
        });
        if (SOIL(rgb)) found.soil += 1;
        rgb.forEach((value, channel) => {
          found.mean[channel] += value;
        });
      }
    }
    const all = (2 * SOW_HALF + 1) ** 2;
    const shoots = found.stages.reduce((sum, count) => sum + count, 0);
    const stage = found.stages.indexOf(Math.max(...found.stages));
    return { ...found, shoots, stage, soil: found.soil / all, mean: found.mean.map((sum) => sum / all) };
  });
}

/** The state a tile's box reads, or `unclear` when a settler or a stone hides too much of it to tell. */
function cropState({ shoots, ripe, stubble, withered, soil }) {
  if (ripe >= CROP_LEAST.ripe) return 'ripe';
  if (ripe > CROP_MOST.none) return 'unclear';
  if (shoots >= CROP_LEAST.shoots) return 'sown';
  if (stubble >= CROP_LEAST.stubble && shoots <= CROP_MOST.none) return 'cut';
  if (withered >= CROP_LEAST.withered && shoots <= CROP_MOST.none && stubble <= CROP_MOST.none) return 'killed';
  if (shoots <= CROP_MOST.none && stubble <= CROP_MOST.none && soil >= CROP_LEAST.soilBare) return 'bare';
  return 'unclear';
}

SCENARIOS.harvest = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, click, uiBoxes } = selectionDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const tileName = ([x, y]) => `(${x}, ${y})`;

  const stops = Object.values(HARVEST_STOPS);
  const run = spawnSync('bun', [HARVEST_SIM, JSON.stringify(stops)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`harvest.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout);
  const simAt = Object.fromEntries(Object.keys(HARVEST_STOPS).map((name, index) => [name, sim.stops[index]]));
  const view = (points) => {
    const result = spawnSync('bun', [SOW_AIM, '7', JSON.stringify(HARVEST_VIEW), JSON.stringify(points)], { cwd: ROOT, encoding: 'utf8' });
    if (result.status !== 0) fail(`aim.ts failed: ${result.stderr}`);
    const spots = result.stdout.split('\n').filter((line) => / at \{/.test(line)).map((line) => JSON.parse(/ at (\{[^}]*\})/.exec(line)[1]));
    if (spots.length !== points.length) fail(`aim.ts printed ${spots.length} spots for ${points.length} points`);
    return spots;
  };
  const fieldTiles = sim.field;
  const fieldSpots = view(fieldTiles);
  const farmRoofs = view(HARVEST_TILES.farmRoofs);
  const barnRoofs = view(HARVEST_TILES.barnRoofs);
  const farmerSpots = (stop) => (stop.farmers.length === 0 ? [] : view(stop.farmers.map(({ x, y }) => [x - 0.5, y - 0.5, SOW_TUNIC_RISE])).map((spot, index) => ({ ...stop.farmers[index], ...spot })));

  const play = await session.open(CLIP, { record: true, search: HARVEST_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page, HARVEST_VIEW);
  const toolbar = page.getByRole('toolbar', { name: 'Orders' });
  const toToolbar = async () => {
    const box = await toolbar.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 2);
  };
  const corner = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);

  const given = [];
  for (const command of sim.commands) {
    await toToolbar();
    if (command.kind === 'place') {
      const [spot] = view([[command.x, command.y]]);
      await page.keyboard.press(command.building === 6 ? 'KeyO' : 'KeyB');
      await page.mouse.move(spot.x, spot.y, { steps: 3 });
      await page.mouse.down();
      await page.mouse.up();
      given.push(await said(page, /site placed\.$/));
    } else {
      const { x0, y0, x1, y1 } = command.area;
      const [from, to] = view([[x0, y0], [x1, y1]]);
      await page.keyboard.press({ field: 'KeyI', chop: 'KeyC', quarry: 'KeyM' }[command.order]);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      if (x0 !== x1 || y0 !== y1) await page.mouse.move(to.x, to.y, { steps: 5 });
      await page.mouse.up();
      given.push(await said(page, /join the field\.$|marked for felling|marked for quarrying/));
    }
    await page.keyboard.press('Escape');
    await corner();
  }
  const expected = sim.commands.map((command) =>
    command.kind === 'place'
      ? `${command.building === 6 ? 'Farm' : 'Barn'} site placed.`
      : command.order === 'field'
        ? `${fieldTiles.length} tiles join the field.`
        : command.order === 'chop'
          ? /^1 tree marked for felling/
          : /^1 rock tile marked for quarrying/,
  );
  session.check(
    `the orders of harvest.ts go through the toolbar at 08:00 on day 1: the farm, the field of ${fieldTiles.length} tiles, the barn, ${sim.commands.filter(({ order }) => order === 'chop').length} trees, and the rock tile`,
    given.every((line, index) => (typeof expected[index] === 'string' ? line === expected[index] : expected[index].test(line))),
    given.map((line) => `"${line}"`).join(', '),
  );
  await session.still(page);
  await session.screenshot(page, 'harvest-orders');

  const percent = (part, whole) => `${((part / whole) * 100).toFixed(0)}%`;
  /** The mean colors of the boxes of the sown tiles read at their stage, by day and at midnight, by the dawns grown. */
  const stageColors = { day: SHOOT_STAGES.map(() => []), midnight: SHOOT_STAGES.map(() => []) };
  /** Reads every field tile at the stop against the rules: its state, and for a sown tile its stage's color and the shadow of the dawns it has grown. */
  const expectCrop = async (stop, shot, what, { midnight }) => {
    await session.still(page);
    const png = await session.screenshot(page, shot);
    const look = cropLook(png, CLIP.width, fieldSpots);
    const rules = simAt[stop].tiles;
    const shown = look.map((tile, index) => {
      const state = cropState(tile);
      return state === 'sown' && FIELD_STATES[rules[index].state] === 'sown' && tile.stage !== rules[index].grown ? `sown at stage ${tile.stage}` : state;
    });
    rules.forEach((tile, index) => {
      if (FIELD_STATES[tile.state] === 'sown' && shown[index] === 'sown') stageColors[midnight ? 'midnight' : 'day'][tile.grown].push(look[index].mean);
    });
    const hidden = (tile, index) => shown[index] === 'unclear' && (!midnight || HARVEST_STONES.includes(tileName(tile)));
    const wrong = fieldTiles.filter((tile, index) => shown[index] !== FIELD_STATES[rules[index].state] && !hidden(tile, index));
    const matched = fieldTiles.filter((_, index) => shown[index] === FIELD_STATES[rules[index].state]).length;
    const shadows = new Map();
    rules.forEach((tile, index) => {
      if (FIELD_STATES[tile.state] !== 'sown' || shown[index] !== 'sown') return;
      shadows.set(tile.grown, [...(shadows.get(tile.grown) ?? []), look[index].shadow]);
    });
    const means = [...shadows].sort(([a], [b]) => a - b).map(([grown, counts]) => [grown, counts.reduce((sum, count) => sum + count, 0) / counts.length]);
    const taller = means.every(([, mean], index) => index === 0 || mean > means[index - 1][1]);
    const counts = Object.fromEntries(FIELD_STATES.map((state) => [state, rules.filter((tile) => FIELD_STATES[tile.state] === state).length]));
    session.check(
      `at ${await at(page)} ${what}: the field reads ${FIELD_STATES.filter((state) => counts[state] > 0).map((state) => `${counts[state]} ${state}`).join(', ')} as the rules have it${means.length > 1 ? ', and the shadow of a sown tile grows with the dawns since its sowing' : ''}`,
      wrong.length === 0 && matched >= (midnight ? fieldTiles.length - HARVEST_STONES.length : CROP_LEAST.day) && taller,
      `${matched} of ${fieldTiles.length} tiles read as the rules have them, needs ${midnight ? `all but the stone at ${HARVEST_STONES.join(' ')}` : `${CROP_LEAST.day} by day`}; wrong: ${wrong.map(tileName).join(' ') || 'none'}; ` +
        `shadow pixels by dawns grown: ${means.map(([grown, mean]) => `${grown} ${mean.toFixed(1)}`).join(', ') || 'none'}; ` +
        `by tile shoots at its stage/shadow/ripe/stubble/soil: ${fieldTiles.map((tile, index) => `${tileName(tile)} ${FIELD_STATES[rules[index].state]}${rules[index].grown} ${look[index].shoots}@${look[index].stage}/${look[index].shadow}/${look[index].ripe}/${look[index].stubble}/${percent(look[index].soil, 1)}`).join(', ')}`,
    );
    return png;
  };

  const clickFarmer = async (stop, words) => {
    const boxesNow = Object.values(await uiBoxes(page)).filter(Boolean);
    const clear = (spot) => spot.x > 0 && spot.y > 0 && spot.x < CLIP.width && spot.y < CLIP.height && boxesNow.every((box) => !(spot.x >= box.x && spot.x <= box.x + box.width && spot.y >= box.y && spot.y <= box.y + box.height));
    let read = null;
    for (const spot of farmerSpots(simAt[stop]).filter(clear).filter(words)) {
      read = await click(page, spot);
      if (read?.rows?.Job === 'Farmer') return read;
    }
    return read;
  };
  const clickBuilding = async (spots, title) => {
    let read = null;
    for (const spot of spots) {
      read = await click(page, spot);
      if (read?.title === title) return read;
    }
    return read;
  };

  await session.reach(page, HARVEST_STOPS.bare);
  await expectCrop('bare', 'harvest-field-bare-day', 'before the farm stands the field is bare', { midnight: false });
  await session.reach(page, HARVEST_STOPS.sownDay1);
  await expectCrop('sownDay1', 'harvest-field-sown-day-1', 'on the day of its sowing a tile shows its rows with no shadow', { midnight: false });
  for (const day of [2, 3, 4, 5]) {
    await session.reach(page, HARVEST_STOPS[`midnight${day}`]);
    await expectCrop(`midnight${day}`, `harvest-field-midnight-${day}`, `at the midnight that opens day ${day}`, { midnight: true });
    await session.reach(page, HARVEST_STOPS[`day${day}`]);
    await expectCrop(`day${day}`, `harvest-field-day-${day}`, `at noon on day ${day}`, { midnight: false });
    if (day !== 4) continue;
    const growing = await clickFarmer('day4', () => true);
    session.check(
      `at ${await at(page)}, in summer, a farmer reads that the crop is growing`,
      growing?.rows?.Job === 'Farmer' && growing.rows.Doing === 'Idle, the crop is growing',
      `the panel reads "${text(growing)}"`,
    );
    await session.screenshot(page, 'harvest-farmer-growing');
    await page.keyboard.press('Escape');
    await corner();
  }
  await session.reach(page, HARVEST_STOPS.midnight6);
  await expectCrop('midnight6', 'harvest-field-midnight-6', 'at the midnight before the brief says the first tiles ripen, none is ripe', { midnight: true });
  for (const [when, byStage] of Object.entries(stageColors)) {
    const means = byStage.map((colors) => (colors.length === 0 ? null : [0, 1, 2].map((channel) => colors.reduce((sum, color) => sum + color[channel], 0) / colors.length)));
    const apart = means.slice(1).map((mean, index) => (mean && means[index] ? distance(mean, means[index]) : 0));
    session.check(
      `${when === 'day' ? 'by day' : 'at midnight'} the five sown stages read apart: the mean color of the tiles' boxes at each stage differs from the next by at least ${STAGE_MARGIN}`,
      means.every(Boolean) && apart.every((gap) => gap >= STAGE_MARGIN),
      `mean RGB by dawns grown: ${means.map((mean, grown) => `${grown} ${mean ? mean.map((value) => value.toFixed(0)).join('/') : 'none'} over ${byStage[grown].length} tiles`).join(', ')}; distance from each stage to the next: ${apart.map((gap) => gap.toFixed(1)).join(', ')}`,
    );
  }

  await session.reach(page, HARVEST_STOPS.clipFrom);
  const barn = await clickBuilding(barnRoofs, 'Barn');
  session.check(`at ${await at(page)} the barn's panel reads no food yet`, barn?.title === 'Barn' && barn.rows.Food === `${simAt.clipFrom.barnFood} of 120`, `the panel reads "${text(barn)}"`);
  const clipFrom = play.since();
  await session.reach(page, HARVEST_STOPS.dawn6);
  const lines = (await page.getByRole('log', { name: 'Settlement news' }).count()) > 0 ? await page.getByRole('log', { name: 'Settlement news' }).locator('p').allTextContents() : [];
  const first = sim.ripening[0];
  session.check(
    `at ${await at(page)} the news says that the first crop of the year is ripe, at the dawn of day 6 as the rules ripen ${first.tiles} tiles`,
    first.at === 'day 6 03:36' && lines.includes('Day 6, 03:36. The first crop of the year is ripe.'),
    `the news reads ${lines.map((line) => `"${line}"`).join(', ') || 'nothing'}; the rules ripen ${sim.ripening.map(({ at: when, tiles }) => `${tiles} at ${when}`).join(' and ')}`,
  );
  await expectCrop('dawn6', 'harvest-field-dawn-6', 'at the dawn of day 6 the tiles sown on day 1 are ripe', { midnight: false });
  await session.reach(page, HARVEST_STOPS.clipTo);
  await session.still(page);
  const clipTo = play.since();
  const filling = await reads(page);
  session.check(
    `at ${await at(page)} the barn's panel reads the food the rules have carried in from the field`,
    filling?.title === 'Barn' && filling.rows.Food === `${simAt.clipTo.barnFood} of 120` && simAt.clipTo.barnFood > 0,
    `the panel reads "${text(filling)}"; the rules have ${simAt.clipTo.barnFood} in the barn, ${simAt.clipTo.tally.cut} tiles cut, ${simAt.clipTo.tally.reapedIn} units carried in by the farmers and ${simAt.clipTo.tally.fromFields} by settlers without a job`,
  );
  await session.screenshot(page, 'harvest-barn-filling');
  await page.keyboard.press('Escape');
  await corner();

  await session.reach(page, HARVEST_STOPS.cutting);
  await session.still(page);
  const cutter = await clickFarmer('cutting', (spot) => spot.task === 'cutting' && spot.working);
  session.check(
    `at ${await at(page)} a farmer that the rules have at work on a ripe tile reads that it cuts the crop`,
    cutter?.rows?.Job === 'Farmer' && cutter.rows.Doing === 'Cutting the crop',
    `the panel reads "${text(cutter)}"`,
  );
  await session.screenshot(page, 'harvest-farmer-cutting');
  const farmCutting = await clickBuilding(farmRoofs, 'Farm');
  session.check(
    `at ${await at(page)} the farm's panel reads that its farmers cut the crop`,
    farmCutting?.title === 'Farm' && farmCutting.rows.Doing === 'Cutting the crop',
    `the panel reads "${text(farmCutting)}"`,
  );
  await session.screenshot(page, 'harvest-farm-cutting');
  await page.keyboard.press('Escape');
  await corner();
  await session.reach(page, HARVEST_STOPS.carrying);
  await session.still(page);
  const carrier = await clickFarmer('carrying', (spot) => spot.task === 'fetching' && spot.carried);
  session.check(
    `at ${await at(page)} a farmer that the rules have carrying cut food reads that it carries food to a barn`,
    carrier?.rows?.Job === 'Farmer' && carrier.rows.Doing === 'Carrying food to a barn' && carrier.rows.Carries === '1 food',
    `the panel reads "${text(carrier)}"`,
  );
  await session.screenshot(page, 'harvest-farmer-carrying');
  await page.keyboard.press('Escape');
  await corner();

  await session.reach(page, HARVEST_STOPS.day6);
  await expectCrop('day6', 'harvest-field-day-6', 'at noon on day 6 the field reads sown, ripe, and cut tiles', { midnight: false });

  const setPlaces = async (stop, button) => {
    await session.reach(page, HARVEST_STOPS[stop]);
    await clickBuilding(farmRoofs, 'Farm');
    for (let press = 0; press < HARVEST_STOPS[stop].places.length; press++) {
      await page.getByRole('button', { name: button }).click();
      await session.still(page);
    }
    const farm = await reads(page);
    await page.keyboard.press('Escape');
    await corner();
    return farm;
  };
  const emptied = await setPlaces('noFarmers', 'Fewer places');
  session.check(`at ${HARVEST_STOPS.noFarmers.time} on day 6 two presses of Fewer places leave the farm with no farmer`, emptied?.rows?.Places === '0 of 2', `the panel reads "${text(emptied)}"`);
  await session.reach(page, HARVEST_STOPS.day7);
  await expectCrop('day7', 'harvest-field-day-7', 'at noon on day 7, with no farmer, the tiles sown on day 2 stand ripe beside the cut ones', { midnight: false });
  await session.reach(page, HARVEST_STOPS.midnight8);
  await expectCrop('midnight8', 'harvest-field-midnight-8', 'at the midnight that opens day 8 the ripe tiles read ripe by night', { midnight: true });
  const filled = await setPlaces('farmersBack', 'More places');
  session.check(`at ${HARVEST_STOPS.farmersBack.time} on day 8 two presses of More places fill the farm's places again`, filled?.rows?.Places === '2 of 2', `the panel reads "${text(filled)}"`);
  await session.reach(page, HARVEST_STOPS.day8);
  await expectCrop('day8', 'harvest-field-day-8', 'at noon on day 8 the farmers cut the rest', { midnight: false });
  await session.reach(page, HARVEST_STOPS.midnight9);
  await expectCrop('midnight9', 'harvest-field-midnight-9', 'at the midnight that opens day 9 every tile is cut', { midnight: true });
  const stored = await clickBuilding(barnRoofs, 'Barn');
  const end = simAt.midnight9;
  session.check(
    `at ${await at(page)} the barn holds the harvest as the rules carry it in: ${end.tally.reaped} units cut from ${end.tally.cut} tiles, ${end.tally.reapedIn} carried in by farmers and ${end.tally.fromFields} by settlers without a job`,
    stored?.title === 'Barn' && stored.rows.Food === `${end.barnFood} of 120` && end.tally.cut === fieldTiles.length && end.tally.reaped === 4 * fieldTiles.length && end.tally.missed === 0,
    `the panel reads "${text(stored)}"; the rules have ${end.barnFood} in the barn and ${end.campFood} at the camp, ${end.tally.spoiledOnFields} spoiled on the fields, ${end.tally.missed} meals missed`,
  );
  await session.screenshot(page, 'harvest-barn-full');

  await session.finishClips(play.context, page, [{ label: 'harvest-clip', from: clipFrom, to: clipTo, ...HARVEST_CLIP }]);
  seen.push(...play.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `frost` scenario plays the first year's frost on seed 7 through the page, with a camp that starts with 100 food:
 * `harvest`'s farm, field of 24 tiles, and barn, `cold`'s woodshed and two houses, a stockpile south of the camp, a Chop
 * drag over 54 trees east of the camp, and a Quarry drag over 5 rock tiles, all at tick 0. `scripts/frost.ts` gives
 * these orders and plays them in `src/sim`. The farm's places are taken away on the night of day 6, as in `harvest`, and
 * given back after the frost, so the 10 tiles of day 1 are cut and the 14 of day 2 stand ripe at the dusk of the
 * frost: a field half cut. Two farmers sow about 54 tiles in spring on this layout and cut about 44 of them by the
 * frost, as `frost.ts` played fields of 48, 72, and 96 tiles, so a field too large for them leaves a fifth of its crop
 * standing, not half. The two households in houses live through the winter, and their settlers sow the field again in
 * the next spring. The orders go in from `FROST_ORDER_VIEW`, 61 m above `HARVEST_VIEW`'s look-at point, which holds every
 * order's tiles, and the wheel then brings the camera in to `FROST_VIEW`, within a pixel of `HARVEST_VIEW`.
 */
const FROST_SEARCH = '?seed=7&food=100';
const FROST_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/frost.ts');
const FROST_ORDER_VIEW = { wheel: -450, turn: { x: 424, y: 20 }, pan: { x: 11, y: 23 } };
/** Wheel pixels from the order view's 61 m in to 23 m, toward the same look-at point. */
const FROST_CLOSER = -650;
/** The view after `FROST_CLOSER`, as `scripts/aim.ts` takes it: the look-at point that the order view's whole-pixel pan reaches. */
const FROST_VIEW = { wheel: FROST_ORDER_VIEW.wheel + FROST_CLOSER, turn: FROST_ORDER_VIEW.turn, target: [131.06, 126.97] };
/**
 * The stops, from `scripts/frost.ts`. The tiles of day 1 ripen at the dawn of day 6 and those of day 2 at the dawn of
 * day 7. The noons of days 3, 4, 6, 13, and 14 and the midnights that open days 3, 5, 6, and 14 show each sown stage
 * and a bare tile by day and by night. Until the woodshed stands at 14:30 on day 2 its site's label covers the west of
 * the field, and its dark panel reads as withered rows, so the field is first read at the midnight that opens day 3. The frost of
 * the first year on seed 7 falls at 19:12 on day 9, the dusk of its last day of autumn, and its warning at the dawn of
 * that day, 04:48. The first dawn of spring is at 04:48 on day 13, and by noon on day 14 the
 * farmers have sown the whole field again. At noon on day 11 one farmer stands on the field and the other by the
 * woodshed, both left of the `Winter readiness` panel.
 */
const FROST_STOPS = {
  midnight3: { day: 3, time: '00:00' },
  day3: { day: 3, time: '12:00' },
  day4: { day: 4, time: '12:00' },
  midnight5: { day: 5, time: '00:00' },
  midnight6: { day: 6, time: '00:00' },
  day6: { day: 6, time: '12:00' },
  noFarmers: { day: 6, time: '21:00', places: [1, 0] },
  midnight8: { day: 8, time: '00:00' },
  warning: { day: 9, time: '04:50' },
  halfCut: { day: 9, time: '18:40' },
  frost: { day: 9, time: '19:20' },
  farmersBack: { day: 9, time: '20:00', places: [1, 2] },
  midnight10: { day: 10, time: '00:00' },
  day10: { day: 10, time: '12:00' },
  frozen: { day: 11, time: '12:00' },
  midnight13: { day: 13, time: '00:00' },
  spring: { day: 13, time: '05:00' },
  day13: { day: 13, time: '12:00' },
  midnight14: { day: 14, time: '00:00' },
  day14: { day: 14, time: '12:00' },
};
/** The clip runs at 1x from `halfCut` to `frost`, through the dusk, so the light falls and the rows wither in a few frames each. */
const FROST_CLIP_SPEED = '1';
/** The clip keeps the clock, the field, the barn, and the whole news line at the bottom right, which ends near x 790, and leaves out the toolbar. */
const FROST_CLIP = { crop: { x: 0, y: 0, width: 800, height: 540 }, width: 560, colors: 48, decimate: true };

/** The pixel of each point on a 960 by 540 page on seed 7 at `view`, from `scripts/aim.ts`. With `picks`, every point must be the tile the game's picker takes there. */
function aimSeven(view, points, picks = false) {
  const result = spawnSync('bun', [SOW_AIM, '7', JSON.stringify(view), JSON.stringify(points)], { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) fail(`aim.ts failed: ${result.stderr}`);
  const found = result.stdout.split('\n').filter((line) => / at \{/.test(line));
  if (found.length !== points.length || (picks && found.some((line) => line.includes('MISSES')))) fail(`aim.ts did not find every point: ${result.stdout}`);
  return found.map((line) => JSON.parse(/ at (\{[^}]*\})/.exec(line)[1]));
}

/**
 * Gives the orders of `frostSettlement.ts`, as `frost.ts` or `farmCounts.ts` prints them, through the toolbar from
 * `FROST_ORDER_VIEW`, and returns the status line after each and the line each should read.
 */
async function giveFrostOrders(page, sim, said, corner) {
  const KEYS = { 0: 'KeyH', 2: 'KeyB', 4: 'KeyK', 6: 'KeyO' };
  const KINDS = { 0: 'House', 2: 'Barn', 4: 'Woodshed', 6: 'Farm' };
  const given = [];
  for (const command of sim.commands) {
    if (command.kind === 'place') {
      const [spot] = aimSeven(FROST_ORDER_VIEW, [[command.x, command.y]], true);
      await page.keyboard.press(KEYS[command.building]);
      await page.mouse.move(spot.x, spot.y, { steps: 3 });
      await page.mouse.down();
      await page.mouse.up();
      given.push(await said(page, /site placed\.$/));
    } else {
      const { x0, y0, x1, y1 } = command.area;
      const [from, to] = aimSeven(FROST_ORDER_VIEW, [[x0, y0], [x1, y1]], true);
      await page.keyboard.press({ field: 'KeyI', stockpile: 'KeyP', chop: 'KeyC', quarry: 'KeyM' }[command.order]);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
      given.push(await said(page, /join the field\.$|join the stockpile zone|marked for felling|marked for quarrying/));
    }
    await page.keyboard.press('Escape');
    await corner();
  }
  const expected = sim.commands.map((command, index) => {
    const tiles = sim.marked[index];
    if (command.kind === 'place') return new RegExp(`^${KINDS[command.building]} site placed\\.$`);
    return { field: new RegExp(`^${tiles} tiles join the field\\.$`), stockpile: new RegExp(`^${tiles} tiles join the stockpile zone`), chop: new RegExp(`^${tiles} trees marked for felling`), quarry: new RegExp(`^${tiles} rock tiles marked for quarrying`) }[command.order];
  });
  return { given, expected };
}

SCENARIOS.frost = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, click, uiBoxes } = selectionDriver(session);
  const { lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const tileName = ([x, y]) => `(${x}, ${y})`;
  const percent = (part, whole) => `${((part / whole) * 100).toFixed(0)}%`;

  const stops = Object.values(FROST_STOPS);
  const run = spawnSync('bun', [FROST_SIM, JSON.stringify(stops)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`frost.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout);
  const simAt = Object.fromEntries(Object.keys(FROST_STOPS).map((name, index) => [name, sim.stops[index]]));
  const view = (points) => aimSeven(FROST_VIEW, points);
  const fieldTiles = sim.field;
  const fieldSpots = view(fieldTiles);
  const farmRoofs = view(HARVEST_TILES.farmRoofs);
  const farmerSpots = (stop) => (stop.farmers.length === 0 ? [] : view(stop.farmers.map(({ x, y }) => [x - 0.5, y - 0.5, SOW_TUNIC_RISE])).map((spot, index) => ({ ...stop.farmers[index], ...spot })));

  const play = await session.open(CLIP, { record: true, search: FROST_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page, FROST_ORDER_VIEW);
  const corner = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const news = async () => lines(page);

  const { given, expected } = await giveFrostOrders(page, sim, said, corner);
  session.check(
    `the orders of frost.ts go through the toolbar at 08:00 on day 1: the farm, the field of ${fieldTiles.length} tiles, the barn, the woodshed, two houses, the stockpile, ${sim.marked[sim.commands.findIndex(({ order }) => order === 'chop')]} trees, and ${sim.marked[sim.commands.findIndex(({ order }) => order === 'quarry')]} rock tiles`,
    given.length === expected.length && given.every((line, index) => expected[index].test(line)) && (await at(page)) === 'day 1 08:00',
    given.map((line) => `"${line}"`).join(', '),
  );
  await session.still(page);
  await session.screenshot(page, 'frost-orders');
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, FROST_CLOSER);
  await corner();
  await session.still(page);

  /** The mean color of the boxes of the tiles read in each state, by day and at midnight; a sown tile's by its stage. */
  const looks = { day: {}, midnight: {} };
  const lookOf = (state, grown) => (state === 'sown' ? `sown at stage ${grown}` : state);
  /** Reads every field tile at the stop against the rules, as `harvest` reads them, with a killed tile's withered rows. */
  const expectCrop = async (stop, shot, what, { midnight }) => {
    await session.still(page);
    const png = await session.screenshot(page, shot);
    const look = cropLook(png, CLIP.width, fieldSpots);
    const rules = simAt[stop].tiles;
    const shown = look.map((tile, index) => {
      const state = cropState(tile);
      return state === 'sown' && FIELD_STATES[rules[index].state] === 'sown' && tile.stage !== rules[index].grown ? `sown at stage ${tile.stage}` : state;
    });
    rules.forEach((tile, index) => {
      if (shown[index] !== FIELD_STATES[tile.state]) return;
      const kind = lookOf(shown[index], tile.grown);
      const when = midnight ? looks.midnight : looks.day;
      (when[kind] ??= []).push(look[index].mean);
    });
    const hidden = (tile, index) => shown[index] === 'unclear' && (!midnight || HARVEST_STONES.includes(tileName(tile)));
    const wrong = fieldTiles.filter((tile, index) => shown[index] !== FIELD_STATES[rules[index].state] && !hidden(tile, index));
    const matched = fieldTiles.filter((_, index) => shown[index] === FIELD_STATES[rules[index].state]).length;
    const counts = Object.fromEntries(FIELD_STATES.map((state) => [state, rules.filter((tile) => FIELD_STATES[tile.state] === state).length]));
    session.check(
      `at ${await at(page)} ${what}: the field reads ${FIELD_STATES.filter((state) => counts[state] > 0).map((state) => `${counts[state]} ${state}`).join(', ')} as the rules have it`,
      wrong.length === 0 && matched >= (midnight ? fieldTiles.length - HARVEST_STONES.length : CROP_LEAST.day),
      `${matched} of ${fieldTiles.length} tiles read as the rules have them, needs ${midnight ? `all but the stone at ${HARVEST_STONES.join(' ')}` : `${CROP_LEAST.day} by day`}; wrong: ${wrong.map(tileName).join(' ') || 'none'}; ` +
        `by tile shoots at its stage/shadow/ripe/stubble/withered/soil: ${fieldTiles.map((tile, index) => `${tileName(tile)} ${FIELD_STATES[rules[index].state]}${rules[index].grown} ${look[index].shoots}@${look[index].stage}/${look[index].shadow}/${look[index].ripe}/${look[index].stubble}/${look[index].withered}/${percent(look[index].soil, 1)}`).join(', ')}`,
    );
    return { png, look, shown };
  };
  const clickFarmer = async (stop, words) => {
    const boxesNow = Object.values(await uiBoxes(page)).filter(Boolean);
    const clear = (spot) => spot.x > 0 && spot.y > 0 && spot.x < CLIP.width && spot.y < CLIP.height && boxesNow.every((box) => !(spot.x >= box.x && spot.x <= box.x + box.width && spot.y >= box.y && spot.y <= box.y + box.height));
    let read = null;
    for (const spot of farmerSpots(simAt[stop]).filter(clear).filter(words)) {
      read = await click(page, spot);
      if (read?.rows?.Job === 'Farmer') return read;
    }
    return read;
  };
  const setPlaces = async (stop, button) => {
    await session.reach(page, FROST_STOPS[stop]);
    let farm = null;
    for (const spot of farmRoofs) {
      farm = await click(page, spot);
      if (farm?.title === 'Farm') break;
    }
    for (let press = 0; press < FROST_STOPS[stop].places.length; press++) {
      await page.getByRole('button', { name: button }).click();
      await session.still(page);
    }
    farm = await reads(page);
    await page.keyboard.press('Escape');
    await corner();
    return farm;
  };

  for (const [stop, what, midnight] of [
    ['midnight3', 'at the midnight that opens day 3 the tiles of days 1 and 2 show their rows', true],
    ['day3', 'at noon on day 3', false],
    ['day4', 'at noon on day 4', false],
    ['midnight5', 'at the midnight that opens day 5', true],
    ['midnight6', 'at the midnight that opens day 6', true],
    ['day6', 'at noon on day 6 the tiles of day 1 are ripe and cut', false],
  ]) {
    await session.reach(page, FROST_STOPS[stop]);
    await expectCrop(stop, `frost-field-${stop}`, what, { midnight });
  }
  const emptied = await setPlaces('noFarmers', 'Fewer places');
  session.check(`at ${FROST_STOPS.noFarmers.time} on day 6 two presses of Fewer places leave the farm with no farmer`, emptied?.rows?.Places === '0 of 2', `the panel reads "${text(emptied)}"`);
  await session.reach(page, FROST_STOPS.midnight8);
  await expectCrop('midnight8', 'frost-field-midnight8', 'at the midnight that opens day 8, with no farmer, the tiles of day 2 stand ripe beside the cut ones', { midnight: true });

  await session.reach(page, FROST_STOPS.warning);
  const warned = await news();
  const warning = `Day 9, ${sim.frostDawn.at.slice(-5)}. A frost comes tonight.`;
  session.check(
    `at ${await at(page)} the news warns of the frost at the dawn of its day, on a map with a field where ${simAt.warning.standing} tiles' crops stand`,
    sim.frost.at === 'day 9 19:12' && sim.frostDawn.at === 'day 9 04:48' && simAt.warning.standing > 0 && warned.includes(warning),
    `the news reads ${warned.map((line) => `"${line}"`).join(', ') || 'nothing'}, needs "${warning}"; the rules' frost falls at ${sim.frost.at}, tick ${sim.frost.tick}, and its day dawns at ${sim.frostDawn.at}`,
  );
  await session.screenshot(page, 'frost-warning');

  await session.reach(page, FROST_STOPS.halfCut);
  const half = simAt.halfCut.tiles.reduce((counts, { state }) => ({ ...counts, [FIELD_STATES[state]]: (counts[FIELD_STATES[state]] ?? 0) + 1 }), {});
  const clipFrom = play.since();
  await expectCrop('halfCut', 'frost-field-half-cut', `before the dusk of the frost the field is half cut, ${half.cut ?? 0} tiles cut and ${half.ripe ?? 0} ripe`, { midnight: false });
  await session.reach(page, FROST_STOPS.frost, { speed: FROST_CLIP_SPEED });
  const told = await news();
  await session.still(page);
  const clipTo = play.since();
  const lost = simAt.frost.lostThisYear;
  const killedLine = `Day 9, 19:12. The frost killed the crop on ${lost} tiles.`;
  session.check(
    `at ${await at(page)} the news counts the tiles the frost killed at 19:12, as many as the rules had standing before it`,
    lost === simAt.halfCut.standing && lost === simAt.frost.tally.lost && lost === (half.ripe ?? 0) + (half.sown ?? 0) && told.includes(killedLine),
    `the news reads ${told.map((line) => `"${line}"`).join(', ') || 'nothing'}, needs "${killedLine}"; the rules had ${simAt.halfCut.standing} crops standing at ${simAt.halfCut.at}, and killed ${simAt.frost.lostThisYear} this year`,
  );
  await expectCrop('frost', 'frost-field-killed-dusk', 'after the dusk of the frost the crops that stood are killed and the cut tiles stay cut', { midnight: false });
  const filled = await setPlaces('farmersBack', 'More places');
  session.check(`at ${FROST_STOPS.farmersBack.time} on day 9 two presses of More places fill the farm's places again`, filled?.rows?.Places === '2 of 2', `the panel reads "${text(filled)}"`);
  await session.reach(page, FROST_STOPS.midnight10);
  await expectCrop('midnight10', 'frost-killed-midnight', 'at the midnight that opens day 10 the killed tiles read killed by night', { midnight: true });
  await session.reach(page, FROST_STOPS.day10);
  await expectCrop('day10', 'frost-killed-day', 'at noon on day 10, in winter, the killed tiles read killed by day', { midnight: false });

  await session.reach(page, FROST_STOPS.frozen);
  await session.still(page);
  const frozen = await clickFarmer('frozen', () => true);
  session.check(
    `at ${await at(page)}, a winter day after the frost, a farmer reads that the ground is frozen`,
    frozen?.rows?.Job === 'Farmer' && frozen.rows.Doing === 'Idle, the ground is frozen',
    `the panel reads "${text(frozen)}"; the rules' farmers are ${simAt.frozen.farmers.map(({ name, task }) => `${name}, task ${task}`).join(' and ')}`,
  );
  await session.screenshot(page, 'frost-farmer-frozen');
  await page.keyboard.press('Escape');
  await corner();

  await session.reach(page, FROST_STOPS.midnight13);
  await expectCrop('midnight13', 'frost-field-midnight13', 'at the midnight that opens day 13 the field still reads killed and cut', { midnight: true });
  await session.reach(page, FROST_STOPS.spring);
  await expectCrop('spring', 'frost-spring-bare', `after the first dawn of spring at ${sim.springDawn.at.slice(-5)} every killed and cut tile is bare`, { midnight: false });
  await session.reach(page, FROST_STOPS.day13);
  await expectCrop('day13', 'frost-field-day13', 'at noon on day 13 the farmers sow the field again', { midnight: false });
  await session.reach(page, FROST_STOPS.midnight14);
  await expectCrop('midnight14', 'frost-field-midnight14', 'at the midnight that opens day 14 the field reads the tiles sown again and the bare ones', { midnight: true });
  await session.reach(page, FROST_STOPS.day14);
  await expectCrop('day14', 'frost-sown-again', 'at noon on day 14 the whole field is sown again', { midnight: false });
  session.check(
    `the rules sow the field again in the spring after the frost, with ${simAt.day14.living} settlers living`,
    simAt.spring.tiles.every(({ state }) => FIELD_STATES[state] === 'bare') && simAt.day14.tiles.every(({ state }) => FIELD_STATES[state] === 'sown') && simAt.day14.living > 0,
    `the rules have ${simAt.day13.tiles.filter(({ state }) => FIELD_STATES[state] === 'sown').length} tiles sown at ${simAt.day13.at} and ${simAt.day14.tiles.filter(({ state }) => FIELD_STATES[state] === 'sown').length} at ${simAt.day14.at}; ${simAt.day14.tally.froze} froze in the winter`,
  );

  const mean = (colors) => [0, 1, 2].map((channel) => colors.reduce((sum, color) => sum + color[channel], 0) / colors.length);
  for (const [when, byLook] of Object.entries(looks)) {
    const killed = byLook.killed ? mean(byLook.killed) : null;
    const others = ['bare', ...SHOOT_STAGES.map((_, grown) => lookOf('sown', grown)), 'ripe', 'cut'].map((kind) => ({ kind, color: byLook[kind] ? mean(byLook[kind]) : null, tiles: byLook[kind]?.length ?? 0 }));
    const gaps = others.map(({ kind, color, tiles }) => ({ kind, tiles, gap: killed && color ? distance(killed, color) : 0, color }));
    session.check(
      `${when === 'day' ? 'by day' : 'at midnight'} a killed tile reads apart from a bare, a sown, a ripe, and a cut one: the mean color of the killed tiles' boxes differs from that of each other state and each sown stage by at least ${STAGE_MARGIN}`,
      Boolean(killed) && gaps.every(({ color, gap }) => color && gap >= STAGE_MARGIN),
      `killed ${killed ? killed.map((value) => value.toFixed(0)).join('/') : 'none'} over ${byLook.killed?.length ?? 0} tiles; ${gaps.map(({ kind, color, tiles, gap }) => `${kind} ${color ? color.map((value) => value.toFixed(0)).join('/') : 'none'} over ${tiles} tiles, ${gap.toFixed(1)} away`).join(', ')}`,
    );
  }

  await session.finishClips(play.context, page, [{ label: 'frost-clip', from: clipFrom, to: clipTo, ...FROST_CLIP }]);
  seen.push(...play.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `farm-counts` scenario plays the `frost` scenario's settlement on seed 7 into its second year, with the same
 * orders and the same presses of the farm's places, and reads the farm's panel at paused stops against
 * `scripts/farmCounts.ts`, which plays the same orders in `src/sim`. The farm is the only one on the map, so the rules'
 * counts of its year are the settlement's tallies, `tally.reaped` and `fields.lostThisYear`, read apart from the farm's
 * own table. Its 24 field tiles all lie in the farm's reach.
 */
const FARM_COUNTS_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/farmCounts.ts');
/**
 * The stops, from `scripts/farmCounts.ts`. On day 2 the farmers have sown 20 of the 24 tiles. The tiles of day 1 ripen
 * at the dawn of day 6, 03:36, and by 14:00 the farmers have cut 8 of them. `frost`'s presses take the farmers away at
 * 21:00 on day 6 and give them back at 20:00 on day 9, after the frost at 19:12 killed the 14 tiles that stood. Year 2
 * opens at the midnight that opens day 13, and its first dawn of spring is at 04:48. Its first tiles ripen at the dawn
 * of day 18, and by noon on day 20 the farmers have cut the whole field before year 2's early frost at 19:12 on day 20.
 */
const FARM_COUNTS_STOPS = {
  spring: { day: 2, time: '12:00' },
  firstRipe: { day: 6, time: '05:00' },
  midHarvest: { day: 6, time: '14:00' },
  noFarmers: { day: 6, time: '21:00', places: [1, 0], button: 'Fewer places' },
  farmersBack: { day: 9, time: '20:00', places: [1, 2], button: 'More places' },
  afterFrost: { day: 10, time: '08:00' },
  lastHourOfYear: { day: 12, time: '23:59' },
  newYear: { day: 13, time: '00:00' },
  spring2: { day: 13, time: '12:00' },
  beforeRipe2: { day: 18, time: '03:00' },
  harvested2: { day: 20, time: '12:00' },
  afterFrost2: { day: 21, time: '08:00' },
};
/** The clip runs at 8x from `beforeRipe2` to `harvested2`, the whole harvest of year 2, with the clock panel and the farm's panel in the picture. */
const FARM_COUNTS_CLIP = { crop: { x: 0, y: 0, width: 640, height: 540 }, width: 480, colors: 32, decimate: true, frames: 100 };

SCENARIOS['farm-counts'] = async (session) => {
  const { said } = siteDriver(session);
  const { reads, text, click, uiBoxes, apart } = selectionDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));

  const run = spawnSync('bun', [FARM_COUNTS_SIM, JSON.stringify(Object.values(FARM_COUNTS_STOPS))], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`farmCounts.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout);
  const simAt = Object.fromEntries(Object.keys(FARM_COUNTS_STOPS).map((name, index) => [name, sim.stops[index]]));
  const farmRoofs = aimSeven(FROST_VIEW, HARVEST_TILES.farmRoofs);

  /** The farm panel's rows as the rules have them, in words written here and not taken from the game's tables. */
  const tiles = (count) => `${count} ${count === 1 ? 'tile' : 'tiles'}`;
  const fieldsWords = ({ fields }) => {
    const named = Object.entries(fields).filter(([, count]) => count > 0).map(([state, count]) => `${count} ${state}`);
    return named.length === 0 ? 'None' : named.join(', ');
  };
  const yearWords = ({ foodCut, lost }) => `${foodCut} food cut, ${tiles(lost)} lost`;

  const play = await session.open(CLIP, { record: true, search: FROST_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page, FROST_ORDER_VIEW);
  const corner = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const { given, expected } = await giveFrostOrders(page, sim, said, corner);
  session.check(
    `the orders of frost.ts go through the toolbar at 08:00 on day 1, as farmCounts.ts gives them`,
    given.length === expected.length && given.every((line, index) => expected[index].test(line)) && (await at(page)) === 'day 1 08:00',
    given.map((line) => `"${line}"`).join(', '),
  );
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, FROST_CLOSER);
  await corner();
  await session.still(page);

  const openFarm = async () => {
    let farm = null;
    for (const spot of farmRoofs) {
      farm = await click(page, spot);
      if (farm?.title === 'Farm') break;
    }
    return farm;
  };
  const closeFarm = async () => {
    await page.keyboard.press('Escape');
    await corner();
  };
  /** Reads the farm's panel at a stop against the rules: the field tiles in reach by state, this year's food cut and tiles lost, and last year's from year 2. */
  const expectPanel = async (stop, what, { shot, keepOpen = false } = {}) => {
    await session.reach(page, FARM_COUNTS_STOPS[stop]);
    const open = await reads(page);
    const farm = open?.title === 'Farm' ? open : await openFarm();
    const rules = simAt[stop];
    const want = { Fields: fieldsWords(rules), 'This year': yearWords(rules.thisYear), ...(rules.lastYear ? { 'Last year': yearWords(rules.lastYear) } : {}) };
    const rows = farm?.rows ?? {};
    const lastYearHidden = rules.lastYear ? true : !('Last year' in rows);
    session.check(
      `at ${await at(page)} ${what}: the farm's panel reads ${Object.entries(want).map(([label, value]) => `${label} "${value}"`).join(', ')}${rules.lastYear ? '' : ', and no Last year row'}, as the rules have it`,
      farm?.title === 'Farm' && Object.entries(want).every(([label, value]) => rows[label] === value) && lastYearHidden,
      `the panel reads "${text(farm)}"; the rules, year ${rules.year}: fields ${JSON.stringify(rules.fields)}, this year ${JSON.stringify(rules.thisYear)}, last year ${JSON.stringify(rules.lastYear)}, farmers ${rules.farmers.join(' and ') || 'none'}, ${rules.living} living`,
    );
    const { places = [], button } = FARM_COUNTS_STOPS[stop];
    for (let press = 0; press < places.length; press++) {
      await page.getByRole('button', { name: button }).click();
      await session.still(page);
    }
    const after = places.length > 0 ? await reads(page) : farm;
    if (shot) {
      await session.still(page);
      await session.screenshot(page, shot);
    }
    if (!keepOpen) await closeFarm();
    return after;
  };

  await expectPanel('spring', 'in the spring of year 1 the farmers sow the field', { shot: 'farm-counts-spring' });
  await expectPanel('firstRipe', 'at the first ripe dawn the tiles of day 1 are ripe beside the sown ones');
  await expectPanel('midHarvest', 'in the middle of the harvest the cut tiles and their food count', { shot: 'farm-counts-harvest' });
  const emptied = await expectPanel('noFarmers', 'at the night of day 6, before two presses of Fewer places take the farmers away');
  session.check(`at ${FARM_COUNTS_STOPS.noFarmers.time} on day 6 two presses of Fewer places leave the farm with no farmer`, emptied?.rows?.Places === '0 of 2', `the panel reads "${text(emptied)}"`);
  const filled = await expectPanel('farmersBack', 'after the frost the tiles that stood are killed beside the cut ones, and the loss counts');
  session.check(`at ${FARM_COUNTS_STOPS.farmersBack.time} on day 9 two presses of More places fill the farm's places again`, filled?.rows?.Places === '2 of 2', `the panel reads "${text(filled)}"`);
  await expectPanel('afterFrost', 'the morning after the frost', { shot: 'farm-counts-after-frost' });
  await expectPanel('lastHourOfYear', 'in the last minute of year 1 this year still holds the harvest and the loss');
  await expectPanel('newYear', "at the year's first tick this year turns into last year, while the field still reads cut and killed");
  await expectPanel('spring2', 'after the first dawn of spring of year 2 the killed tiles are bare and sown again, and last year holds');
  await expectPanel('beforeRipe2', 'before the first ripe dawn of year 2', { keepOpen: true });
  const clipFrom = play.since();
  await expectPanel('harvested2', 'at noon on day 20, through the harvest of year 2 with the panel open, the whole field is cut', { keepOpen: true });
  const clipTo = play.since();
  await closeFarm();
  const year2 = await expectPanel('afterFrost2', "the morning after year 2's frost last year's row stands beside this year's", { shot: 'farm-counts-year2', keepOpen: true });
  const boxes = await uiBoxes(page);
  const { ok, detail } = apart(boxes);
  session.check(`at 960 by 540 the farm's panel with its year rows covers no other panel`, ok && Boolean(year2), detail);
  await closeFarm();

  await session.finishClips(play.context, page, [{ label: 'farm-counts-clip', from: clipFrom, to: clipTo, ...FARM_COUNTS_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The `storing` scenario plays a barn on seed 7 through the page, with the camp's own 24 food: a forager's hut anchored
 * on (136, 127), a barn on (134, 127) between it and the camp, so every tree the hut reaches lies nearer the barn than
 * the camp, and a house on (137, 123), nearer the barn than the camp. A Chop drag over the trees from (137, 129) to
 * (145, 139) and a Quarry drag over the rock from (121, 114) to (122, 115) give their 36 logs and 12 stone. The orders
 * go in from a view of 42 m that holds the rock, the camp, and the forest's edge, and the scenario reads the buildings
 * from 23 m, the view of the foraging clip. `scripts/aim.ts` found the spots:
 * `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7 '{"wheel":-700,"turn":{"x":424,"y":20},"target":[131.5,125.5]}'
 * '[[137,129],[145,139],[121,114],[122,115],[136,127],[134,127],[137,123],[135,123],[135,131],[133,119]]'` and, after a
 * further wheel of `STORE_CLOSER`, the same command with a wheel of -1100 and the target [131.48, 125.48], with the
 * roofs 1.6 m and 1.0 m over the barn's and the house's middles and the camp center. In `scripts/first-year.ts` terms the barn stood at day 2 14:41, the
 * house at day 3 08:59, and on day 4 the camp held 11 food from dawn to dusk while the barn rose from 4 to 16.
 */
const STORE_SEARCH = '?seed=7';
const STORE_ORDER_VIEW = { wheel: -700, turn: { x: 424, y: 20 }, pan: { x: 39, y: 38 } };
const STORE_CLOSER = -400;
const STORE_ORDERS = {
  chop: [{ x: 537, y: 200 }, { x: 659, y: 131 }],
  quarry: [{ x: 266, y: 379 }, { x: 291, y: 367 }],
  hut: { x: 509, y: 212 },
  barn: { x: 510, y: 233 },
  house: { x: 452, y: 207 },
};
const STORE_SPOTS = {
  barn: [{ x: 548, y: 160 }, { x: 547, y: 177 }, { x: 533, y: 204 }],
  house: [{ x: 444, y: 130 }, { x: 443, y: 109 }, { x: 432, y: 163 }],
  // Around the camp center at (546, 352), since a click on a settler sleeping at the camp selects the settler.
  camp: [0, 1, 2, 3, 4, 5, 6, 7].flatMap((step) => [12, 20].map((radius) => ({ x: 546 + Math.round(radius * Math.cos((step * Math.PI) / 4)), y: 352 + Math.round(radius * Math.sin((step * Math.PI) / 4)) }))),
};
const STORE_STOPS = {
  night: { day: 3, time: '23:00' },
  beforeDawn: { day: 4, time: '03:25' },
  morning: { day: 4, time: '07:00' },
  evening: { day: 4, time: '18:30' },
};
/**
 * The clip runs across the dawn of day 4 at 2×, so a carrier moves under a tile between two drawn frames. Just after
 * the dawn at 03:36 the household of the house stands at its door, so a click on a tunic in `HOUSE_DOORS` selects one of
 * its members, and the clip follows it to the barn and back. The crop keeps the clock, the Stockpiles panel, the
 * followed settler's panel, the house, the barn, the forest's edge, and the camp.
 */
const STORE_SELECT_AT = { day: 4, time: '03:42' };
/** The stops that look for the hut's and the barn's labels to go. */
const STORE_BUILT = { every: 5, until: { day: 3, time: '18:00' } };
const STORE_CLIP_UNTIL = { day: 4, time: '06:30' };
const HOUSE_DOORS = { x: 370, y: 80, width: 170, height: 140 };
/** A tunic in the light of 03:42, before sunrise: it read 138, 80, 9 at the house's door, where daylight's test needs red over 170. */
const DAWN_TUNIC = ([r, g, b]) => r > 110 && g > 0.5 * r && g < 0.72 * r && b < 0.15 * r;
const STORE_CLIP = { crop: { x: 0, y: 0, width: 760, height: 490 }, width: 560, colors: 32 };
const STORE_RISE = 3;
/**
 * The ground page: `?food=8` and four forager's huts, on (136, 127), (135, 123), (135, 131), and (133, 119), whose
 * eight places take every settler, so nobody without a job is left to carry food from the ground. With 30 seconds of
 * work for a unit the camp fills on day 4, so the units the foragers hold are put down at the dusk of day 3. With the
 * orders at tick 0, 4 units lie on (132, 132), (134, 125), (134, 121), and (136, 120) on the morning of day 4, and none
 * after the dawn of day 5, the second after they were put down. From 10:30 on day 4 the foragers carry their own
 * units past the camp, so the stops come before that, at 10:20 on day 4 and on day 5.
 */
const GROUND_SEARCH = '?seed=7&food=8';
const GROUND_HUTS = [{ x: 509, y: 212 }, { x: 451, y: 230 }, { x: 569, y: 219 }, { x: 392, y: 261 }];
const GROUND_STOPS = { lying: { day: 4, time: '10:20' }, gone: { day: 5, time: '10:20' } };
/**
 * The lit top of the sack of a unit of food, `foodShape` in `src/render/shapes.ts`, which read 205, 166, 100 at noon
 * on day 3. A sack in shade does not match, and neither does it under the summer noon sun.
 */
const FOOD_SACK = ([r, g, b]) => Math.abs(r - 205) <= 8 && Math.abs(g - 166) <= 8 && Math.abs(b - 100) <= 8;
/**
 * At 10:20 on day 4 the sun lights 3 of the 4 sacks, at about 372, 228, 475, 208, and 672, 240, and they read 37, 35,
 * and 39 pixels; the fourth lies in a hut's shade. The box holds the three and leaves out the panels, whose text has
 * pixels of that color. It read 115 pixels then and 4 at 10:20 on day 5. `lying` is two sacks' worth.
 */
const GROUND_BOX = { x: 350, y: 190, width: 350, height: 230 };
const GROUND_SACKS = { lying: 70, gone: 10 };

SCENARIOS.storing = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, click } = selectionDriver(session);
  const { food } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const middle = { x: CLIP.width / 2, y: CLIP.height / 2 };
  const takeView = async (page, { wheel, turn, pan }) => {
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.wheel(0, wheel);
    await session.still(page);
    for (const [move, button] of [[turn, 'right'], [pan, 'left']]) {
      const from = { x: middle.x - move.x / 2, y: middle.y - move.y / 2 };
      await session.drag(page, from, { x: from.x + move.x, y: from.y + move.y }, button);
      await session.still(page);
    }
  };
  const away = async (page) => {
    const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
    await page.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + 2);
  };
  const markArea = async (page, key, [from, to], done) => {
    await away(page);
    await page.keyboard.press(key);
    await session.drag(page, from, to, 'left');
    return said(page, done);
  };
  const placeAt = async (page, key, spot, done, picked = () => {}) => {
    await away(page);
    if (key) await page.keyboard.press(key);
    await picked();
    await page.mouse.move(spot.x, spot.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.up();
    return said(page, done);
  };
  const readOne = async (page, spots, title) => {
    let read = null;
    for (const spot of spots) {
      read = await click(page, spot);
      if (read?.title === title) return read;
    }
    return read;
  };
  const count = (read) => Number(/^(\d+) of \d+$/.exec(read?.rows?.Food ?? '')?.[1] ?? NaN);
  const stores = async (page) => {
    const barn = await readOne(page, STORE_SPOTS.barn, 'Barn');
    const camp = await readOne(page, STORE_SPOTS.camp, 'Camp');
    const house = await readOne(page, STORE_SPOTS.house, 'House');
    await page.keyboard.press('Escape');
    return { at: await at(page), barn: count(barn), camp: count(camp), house: count(house), reads: [barn, camp, house], totals: await food(page) };
  };
  const words = (read) => `barn ${read.barn}, camp ${read.camp}, house ${read.house}; the Stockpiles panel reads ${read.totals.camp} in barns and camp and ${read.totals.homes} in homes`;
  const labelsGone = async (page, names) => {
    const gone = {};
    const all = async () => {
      for (const name of names) if (gone[name] === undefined && (await page.getByRole('status', { name }).count()) === 0) gone[name] = await session.gameMinutes(page);
      return names.every((name) => gone[name] !== undefined);
    };
    if (!(await session.runUntil(page, all, STORE_BUILT))) fail(`${names.filter((name) => gone[name] === undefined).join(' and ')} still stood at ${await at(page)}`);
    return gone;
  };

  const play = await session.open(CLIP, { record: true, search: STORE_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeView(page, STORE_ORDER_VIEW);
  const orders = [
    await markArea(page, 'KeyC', STORE_ORDERS.chop, /trees? marked for felling/),
    await markArea(page, 'KeyM', STORE_ORDERS.quarry, /rock tiles? marked for quarrying/),
    await placeAt(page, 'KeyG', STORE_ORDERS.hut, /^Forager's hut site placed/),
  ];
  let barnTool = 0;
  let barnHint = '';
  orders.push(
    await placeAt(page, 'KeyB', STORE_ORDERS.barn, /^Barn site placed/, async () => {
      barnTool = await page.getByRole('button', { name: 'Barn', exact: true, pressed: true }).count();
      barnHint = await said(page, /barn site on 3 by 3 tiles/);
    }),
  );
  orders.push(await placeAt(page, 'KeyH', STORE_ORDERS.house, /^House site placed/));
  session.check(
    'B picks the Barn tool, which places a barn site with a click',
    barnTool === 1 && /barn site on 3 by 3 tiles/.test(barnHint) && /^Barn site placed/.test(orders[3]),
    `${barnTool ? 'the Barn tool is pressed' : 'no Barn tool is pressed'}; the status line read "${barnHint}", then "${orders[3]}"`,
  );
  session.check(
    'the Chop and Quarry drags mark trees and rock, and the hut, the barn, and the house sites are placed',
    /marked for felling/.test(orders[0]) && /marked for quarrying/.test(orders[1]) && /^Forager's hut site placed/.test(orders[2]) && /^House site placed/.test(orders[4]),
    orders.map((line) => `"${line}"`).join(', '),
  );
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const barnLabel = (await page.getByRole('status', { name: 'Barn site' }).innerText()).replace(/\s+/g, ' ');
  session.check(
    "the barn site's label reads 0 of 16 logs, 0 of 6 stone, and waits for materials",
    /Logs\s*0\/16/.test(barnLabel) && /Stone\s*0\/6/.test(barnLabel) && /Waiting for materials/.test(barnLabel),
    `the label reads "${barnLabel}"`,
  );
  await session.screenshot(page, 'storing-sites');
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.wheel(0, STORE_CLOSER);
  await session.still(page);

  const gone = await labelsGone(page, ["Forager's hut site", 'Barn site']);
  await session.still(page);
  session.check(
    'the settlers build the hut and the barn',
    gone["Forager's hut site"] !== undefined && gone['Barn site'] !== undefined,
    `the hut's label was gone at the stop at ${clockText(gone["Forager's hut site"])} and the barn's at ${clockText(gone['Barn site'])}`,
  );
  const built = await readOne(page, STORE_SPOTS.barn, 'Barn');
  session.check(
    `at ${await at(page)} the barn's panel says what it is and reads its food against its 120`,
    built?.title === 'Barn' && /Food in it keeps/.test(built.note ?? '') && /^\d+ of 120$/.test(built.rows.Food ?? ''),
    `the panel reads "${text(built)}"`,
  );
  await session.screenshot(page, 'storing-barn-panel');
  await page.keyboard.press('Escape');

  await session.reach(page, STORE_STOPS.night);
  await session.still(page);
  const night = await stores(page);
  await session.reach(page, STORE_STOPS.beforeDawn);
  await session.still(page);
  const from = play.since();
  await session.reach(page, STORE_SELECT_AT, { speed: '2' });
  await session.still(page);
  const doors = ffmpeg(['-i', await session.screenshot(page, 'storing-doors'), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const cells = new Map();
  for (let y = HOUSE_DOORS.y; y < HOUSE_DOORS.y + HOUSE_DOORS.height; y++) for (let x = HOUSE_DOORS.x; x < HOUSE_DOORS.x + HOUSE_DOORS.width; x++) {
    const i = (y * CLIP.width + x) * 3;
    if (!DAWN_TUNIC([doors[i], doors[i + 1], doors[i + 2]])) continue;
    const key = `${Math.floor(x / 12)},${Math.floor(y / 12)}`;
    const cell = cells.get(key) ?? { count: 0, x: 0, y: 0 };
    cells.set(key, { count: cell.count + 1, x: cell.x + x, y: cell.y + y });
  }
  let follow = null;
  for (const cell of [...cells.values()].sort((a, b) => b.count - a.count).slice(0, 8)) {
    follow = await click(page, { x: cell.x / cell.count, y: cell.y / cell.count });
    if (follow?.rows?.Home === 'A house') break;
  }
  session.check(
    `at ${await at(page)} a click beside the house selects a member of the household that lives there`,
    follow?.rows?.Home === 'A house',
    `the panel reads "${text(follow)}"`,
  );
  await session.reach(page, STORE_CLIP_UNTIL, { speed: '2' });
  await session.still(page);
  const to = play.since();
  await session.reach(page, STORE_STOPS.morning);
  await session.still(page);
  const morning = await stores(page);
  session.check(
    `from ${night.at} to ${morning.at} the household with the house takes food from the barn: the house's food rises while the camp's stays`,
    morning.house > night.house && morning.camp === night.camp,
    `at ${night.at} ${words(night)}; at ${morning.at} ${words(morning)}`,
  );
  await session.reach(page, STORE_STOPS.evening);
  await session.still(page);
  const evening = await stores(page);
  await session.screenshot(page, 'storing-evening');
  session.check(
    `from ${morning.at} to ${evening.at} the barn's food rises by at least ${STORE_RISE} in its panel while the camp's does not rise`,
    evening.barn - morning.barn >= STORE_RISE && evening.camp <= morning.camp,
    `at ${morning.at} ${words(morning)}; at ${evening.at} ${words(evening)}`,
  );
  session.check(
    "the Stockpiles panel totals the barn's and the camp's food as one and the house's as another",
    [night, morning, evening].every((read) => read.totals.camp === read.barn + read.camp && read.totals.homes === read.house),
    [night, morning, evening].map((read) => `at ${read.at} ${words(read)}`).join('; '),
  );
  await session.finishClips(play.context, page, [{ label: 'storing-barn-to-house', from, to, ...STORE_CLIP }]);
  seen.push(...play.errors);

  const ground = await session.open(CLIP, { search: GROUND_SEARCH, clock: 'paused' });
  const g = ground.page;
  await takeView(g, STORE_ORDER_VIEW);
  const groundOrders = [await markArea(g, 'KeyC', STORE_ORDERS.chop, /trees? marked for felling/)];
  // A second press of G would put the tool away, so only the first hut picks it.
  for (const [index, spot] of GROUND_HUTS.entries()) groundOrders.push(await placeAt(g, index === 0 ? 'KeyG' : null, spot, /^Forager's hut site placed/));
  session.check(
    'the ground page places four huts, whose eight places take every settler',
    groundOrders.slice(1).every((line) => /^Forager's hut site placed/.test(line)),
    groundOrders.map((line) => `"${line}"`).join(', '),
  );
  await g.keyboard.press('Escape');
  await g.mouse.move(middle.x, middle.y);
  await g.mouse.wheel(0, STORE_CLOSER);
  await session.still(g);
  await g.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const jobsOf = async () =>
    g.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { withJob: Number(rows['Settlers with a job']), withoutJob: Number(rows['Settlers with no job']) };
    });
  await session.reach(g, GROUND_STOPS.lying);
  await session.still(g);
  const lyingJobs = await jobsOf();
  const lying = await session.screenshot(g, 'storing-ground-lying');
  await session.reach(g, GROUND_STOPS.gone);
  await session.still(g);
  const goneShot = await session.screenshot(g, 'storing-ground-gone');
  const sacks = (png) => {
    const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    let found = 0;
    for (let y = GROUND_BOX.y; y < GROUND_BOX.y + GROUND_BOX.height; y++) {
      for (let x = GROUND_BOX.x; x < GROUND_BOX.x + GROUND_BOX.width; x++) {
        const i = (y * CLIP.width + x) * 3;
        if (FOOD_SACK([pixels[i], pixels[i + 1], pixels[i + 2]])) found++;
      }
    }
    return found;
  };
  session.check(
    `at ${clockText(clockMinutes(GROUND_STOPS.lying))} every settler holds a job, so nobody carries food from the ground`,
    lyingJobs.withJob === 8 && lyingJobs.withoutJob === 0,
    `${lyingJobs.withJob} settlers with a job and ${lyingJobs.withoutJob} with none`,
  );
  const before = sacks(lying);
  const after = sacks(goneShot);
  session.check(
    `food that nobody carried lies on the ground at ${clockText(clockMinutes(GROUND_STOPS.lying))} and is gone by ${clockText(clockMinutes(GROUND_STOPS.gone))}`,
    before >= GROUND_SACKS.lying && after <= GROUND_SACKS.gone,
    `${before} pixels of sack tops in the box around the camp at ${clockText(clockMinutes(GROUND_STOPS.lying))}, needs ${GROUND_SACKS.lying}; ${after} at ${clockText(clockMinutes(GROUND_STOPS.gone))}, needs at most ${GROUND_SACKS.gone}`,
  );
  await ground.context.close();
  seen.push(...ground.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The `hunting` scenario plays a hunter's lodge on seed 7 through the page, with the camp's own 24 food and no
 * forager's hut, so every unit that enters a store on day 2 comes from a kill. A Chop drag over the trees from
 * (141, 100) to (150, 112) and a Quarry drag over the rock from (124, 105) to (125, 108) give the logs and the stone,
 * and the barn goes on (134, 108). Once the barn stands, the lodge goes on (129, 100), at the north meadow's southern
 * edge, so the deer nearest its hunters graze in the meadow and the barn is the store nearest their kills. The orders
 * go in from 42 m from the south. The flight is watched from 23 m looking east over the meadow, the distance of the
 * foraging clip, where north is to the left, and the hunt from 23 m looking west over the lodge. `scripts/aim.ts`
 * found the spots: `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7
 * '{"wheel":-700,"turn":{"x":0,"y":20},"target":[137,110]}' '[[141,100],[150,112],[124,105],[125,108],[134,108]]'`,
 * then `'{"wheel":-1100,"turn":{"x":424,"y":20},"target":[128,99]}'` with the tiles
 * '[[129,100],[129.5,100.5,1.2],[129.5,100.5,0.5],[135,109,1.6],[135,109,0.8]]' for the lodge, its roof and wall, and
 * the barn's roof and wall, and `'{"wheel":-1100,"turn":{"x":-300,"y":50},"target":[131,102]}'` with the tiles
 * '[[135,109,1.6],[135,109,0.8]]'. Each later view is the difference of two of these: the near view's pan of 820, 0
 * from the opening less the order view's of 509, 179 at the same zoom and turn, and the hunt view's of -613, -332 less
 * -728, -303 at the near view's target.
 */
const HUNT_SEARCH = '?seed=7';
const HUNT_ORDER_VIEW = { wheel: -700, turn: { x: 0, y: 20 }, pan: { x: -265, y: 116 } };
const HUNT_CLOSER = { wheel: -400, turn: { x: 424, y: 0 }, pan: { x: 311, y: -179 } };
/**
 * The hunt's view looks west over the lodge to the meadow and the lake, so the trees at the meadow's western edge stand
 * behind the deer and not in front of them, and the barn lies to the left. It is a turn of the near view about its
 * look-at point and a pan to (131, 102).
 */
const HUNT_VIEW = { wheel: 0, turn: { x: -724, y: 30 }, pan: { x: 115, y: -29 } };
const HUNT_ORDERS = {
  chop: [{ x: 605, y: 208 }, { x: 675, y: 368 }],
  quarry: [{ x: 369, y: 161 }, { x: 357, y: 210 }],
  barn: { x: 460, y: 248 },
};
const HUNT_SPOTS = {
  lodge: { x: 520, y: 238 },
  lodgeRoof: [{ x: 535, y: 202 }, { x: 534, y: 217 }],
  barnRoof: [{ x: 741, y: 84 }, { x: 735, y: 102 }],
  huntBarnRoof: [{ x: 205, y: 236 }, { x: 214, y: 251 }],
};
/**
 * Deer 11 of seed 7 walks south toward the quarry on the morning of day 2 and runs north from the settler who
 * quarries there. In `src/sim` terms it starts to flee at 05:55 to 05:57 from (128.6, 100.1), 6.1 tiles from her, for
 * every delay of the orders from 5 to 90 ticks, and stops at about (132, 89) by 06:16. The stops come every 2 game
 * minutes from 05:40 to 06:20.
 */
const FLIGHT_STOPS = Array.from({ length: 21 }, (_, step) => clockAt(clockMinutes({ day: 2, time: '05:40' }) + 2 * step));
/**
 * The coat of `deerShape` in `src/render/shapes.ts`, 0x9b6a3d. In the light of 06:04 on day 2 it read 89, 58, 31 lit
 * and 74, 46, 23 in shade, and its legs 43, 26, 13. A settler's skin, 131, 94, 67, has too little green over blue.
 */
const DEER_COAT = ([r, g, b]) => r >= 55 && r >= 1.3 * g && r <= 1.85 * g && g >= 1.6 * b && g <= 2.5 * b;
/** The least and the most pixels of coat a deer shows at 23 m. A deer read 219 to 533; tree trunks read about 250 but stand still. */
const DEER_PIXELS = { least: 120, most: 900 };
/** A tunic in the light of the morning of day 2: it read 147, 109, 21 and 126, 92, 15 at 05:56, where daylight's test needs red over 170. */
const MORNING_TUNIC = ([r, g, b]) => r > 100 && g > 0.6 * r && g < 0.8 * r && b < 0.18 * r;
/**
 * At the near view a tile of the meadow, from (124, 84) to (136, 101), is at most 33 pixels across, so a move of
 * `HUNT_TILE_PX` pixels is at least one tile. The nearest row is the widest.
 */
const HUNT_TILE_PX = 34;
/** Tiles a deer walks in a game minute as it wanders: 0.8 a second, and a day of 1440 minutes takes 300 seconds at 1×. */
const DEER_WALK_PER_MINUTE = 0.8 * (300 / MINUTES_PER_DAY);
/** The chained steps of a flight the check needs, each faster than a deer walks, and the most a deer may jump between two stops. */
const FLIGHT = { steps: 3, jump: 120, settlerPx: 220 };
const HUNT_FINISHED = { after: { day: 2, time: '06:00' }, before: { day: 2, time: '18:00' } };
/** The stops that look for a site's label to go, and the game minutes between the stops that read the hunter's panel. */
const HUNT_BUILT = { every: 5, until: HUNT_FINISHED.before };
const HUNT_WATCH_STEP = 2;
const HUNT_UNTIL = { day: 2, time: '19:05' };
const HUNTER_DOING = /^(Stalking a deer|Aiming at a deer|Walking to a kill to pick up food|Carrying food to (a barn|the camp)|Looking for deer|Idle, no deer within 40 tiles of the lodge|Idle, waiting for room in a store)$/;
/** The view the follow keeps the hunter near, inside the clip's crop and as far right of the 320 px selection panel as it was of the 256 px one. */
const HUNT_AIM_AT = { x: 564, y: 270 };
const HUNT_RECENTRE = 150;
const HUNT_AT_BARN = 160;
/** Game minutes the follow runs before it pauses to look where the hunter went. A hunter walks about 1.5 tiles a second. */
const HUNT_LOOK_EVERY = 12;
/** While the hunter stalks or aims, the follow frames it with the deer nearest it within this many pixels, a deer showing at least `least` pixels of coat. */
const HUNT_FRAME_DEER = 360;
const HUNT_DEER_PIXELS = { least: 60 };
const HUNT_CLIP = { crop: { x: 0, y: 0, width: 800, height: 490 }, width: 480, colors: 32, decimate: true, speed: 1.5 };
const FLIGHT_CLIP = { crop: { x: 216, y: 0, width: 584, height: 400 }, width: 560, colors: 32, decimate: true };
/** The flight clip runs from the deer's walk toward the quarry to the end of its run, right of the Stockpiles panel. */
const FLIGHT_CUT = { from: { day: 2, time: '05:48' }, to: { day: 2, time: '06:18' } };

SCENARIOS.hunting = async (session) => {
  const middle = { x: CLIP.width / 2, y: CLIP.height / 2 };
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, skipOf, markOf, click } = selectionDriver(session);
  const { food, lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const play = await session.open(CLIP, { record: true, search: HUNT_SEARCH, clock: 'paused' });
  const { page } = play;
  // Drags in pieces of at most 250 pixels about the middle, so no piece starts on the toolbar or a panel.
  const move = async ({ wheel, turn, pan }) => {
    await page.mouse.move(middle.x, middle.y);
    if (wheel) {
      await page.mouse.wheel(0, wheel);
      await session.still(page);
    }
    for (const [step, button] of [[turn, 'right'], [pan, 'left']]) {
      const pieces = Math.ceil(Math.hypot(step.x, step.y) / 250);
      for (let piece = 0; piece < pieces; piece++) {
        const part = { x: step.x / pieces, y: step.y / pieces };
        const from = { x: middle.x - part.x / 2, y: middle.y - part.y / 2 };
        await session.drag(page, from, { x: from.x + part.x, y: from.y + part.y }, button);
      }
      await session.still(page);
    }
  };
  const away = async () => {
    const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
    await page.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + 2);
  };
  const readOne = async (spots, title) => {
    let read = null;
    for (const spot of spots) {
      read = await click(page, spot);
      if (read?.title === title) return read;
    }
    return read;
  };
  const count = (read) => Number(/^(\d+) of \d+$/.exec(read?.rows?.Food ?? '')?.[1] ?? NaN);
  const jobs = async () =>
    page.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { withJob: Number(rows['Settlers with a job']), withoutJob: Number(rows['Settlers with no job']) };
    });

  await move(HUNT_ORDER_VIEW);
  const orders = [];
  for (const [key, spots, done] of [['KeyC', HUNT_ORDERS.chop, /trees? marked for felling/], ['KeyM', HUNT_ORDERS.quarry, /rock tiles? marked for quarrying/]]) {
    await away();
    await page.keyboard.press(key);
    await session.drag(page, ...spots, 'left');
    orders.push(await said(page, done));
  }
  await away();
  await page.keyboard.press('KeyB');
  await page.mouse.move(HUNT_ORDERS.barn.x, HUNT_ORDERS.barn.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  orders.push(await said(page, /^Barn site placed/));
  await page.keyboard.press('Escape');
  session.check(
    'the Chop and Quarry drags mark trees and rock, and the barn site is placed',
    /marked for felling/.test(orders[0]) && /marked for quarrying/.test(orders[1]) && /^Barn site placed/.test(orders[2]),
    orders.map((line) => `"${line}"`).join(', '),
  );
  await move(HUNT_CLOSER);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);

  const frames = [];
  const cut = {};
  for (const stop of FLIGHT_STOPS) {
    await session.reach(page, stop);
    await session.still(page);
    for (const [end, time] of Object.entries(FLIGHT_CUT)) if (clockMinutes(time) === clockMinutes(stop)) cut[end] = play.since();
    const png = await session.screenshot(page, `hunting-flight-${stop.time.replace(':', '')}`);
    const skip = skipOf(await uiBoxes(page));
    frames.push({
      minutes: await session.gameMinutes(page),
      deer: spotsOf(png, CLIP, DEER_COAT, skip).filter((spot) => spot.count >= DEER_PIXELS.least && spot.count <= DEER_PIXELS.most),
      settlers: spotsOf(png, CLIP, MORNING_TUNIC, skip),
    });
  }
  // A flight is a chain of deer spots across stops, each step faster than a deer walks and in about the same direction.
  const fast = (from, to, minutes) => Math.hypot(to.x - from.x, to.y - from.y) / HUNT_TILE_PX > DEER_WALK_PER_MINUTE * (minutes + 1);
  const nearest = (spots, point) => spots.reduce((best, spot) => (!best || Math.hypot(spot.x - point.x, spot.y - point.y) < Math.hypot(best.x - point.x, best.y - point.y) ? spot : best), null);
  let flight = null;
  for (let start = 0; start + FLIGHT.steps < frames.length && !flight; start++) {
    for (const first of frames[start].deer) {
      const chain = [first];
      for (let index = start + 1; index < frames.length; index++) {
        const last = chain[chain.length - 1];
        const next = nearest(frames[index].deer, last);
        if (!next || Math.hypot(next.x - last.x, next.y - last.y) > FLIGHT.jump || !fast(last, next, frames[index].minutes - frames[index - 1].minutes)) break;
        if (chain.length > 1) {
          const before = chain[chain.length - 2];
          if ((last.x - before.x) * (next.x - last.x) + (last.y - before.y) * (next.y - last.y) <= 0) break;
        }
        chain.push(next);
      }
      if (chain.length > FLIGHT.steps) {
        flight = { start, chain };
        break;
      }
    }
  }
  if (flight) {
    const { start, chain } = flight;
    const end = start + chain.length - 1;
    const from = chain[0];
    const to = chain[chain.length - 1];
    const settler = nearest(frames[start].settlers, from);
    const settlerLater = settler && nearest(frames[end].settlers, settler);
    const minutes = frames[end].minutes - frames[start].minutes;
    const tiles = Math.hypot(to.x - from.x, to.y - from.y) / HUNT_TILE_PX;
    const before = settler ? Math.hypot(settler.x - from.x, settler.y - from.y) : Infinity;
    const after = settlerLater ? Math.hypot(settlerLater.x - to.x, settlerLater.y - to.y) : 0;
    session.check(
      'a deer runs from a settler near it faster than a deer walks',
      settler !== null && before <= FLIGHT.settlerPx && after > before && tiles > DEER_WALK_PER_MINUTE * (minutes + 1),
      `from ${clockText(frames[start].minutes)} to ${clockText(frames[end].minutes)} a deer ran from ${Math.round(from.x)},${Math.round(from.y)} to ${Math.round(to.x)},${Math.round(to.y)} in ${chain.length - 1} steps, at least ${tiles.toFixed(1)} tiles in ${minutes} game minutes, where a walking deer covers at most ${(DEER_WALK_PER_MINUTE * (minutes + 1)).toFixed(1)}; the nearest settler stood ${Math.round(before)} pixels from it at the start, needs at most ${FLIGHT.settlerPx}, and ${Math.round(after)} at the end`,
    );
  } else {
    session.check('a deer runs from a settler near it faster than a deer walks', false, `no chain of ${FLIGHT.steps} fast steps in ${frames.length} stops; deer spots per stop ${frames.map((frame) => frame.deer.length).join(', ')}`);
  }
  // The deer that ran stands where its run ended at the last stop, clear of every settler, and a click on its coat leaves no panel.
  const last = frames[frames.length - 1];
  const ran = flight && nearest(last.deer, flight.chain[flight.chain.length - 1]);
  const lone = ran && Math.hypot(ran.x - flight.chain[flight.chain.length - 1].x, ran.y - flight.chain[flight.chain.length - 1].y) <= 60 && last.settlers.every((settler) => Math.hypot(settler.x - ran.x, settler.y - ran.y) > 60) ? ran : null;
  const onDeer = lone ? await click(page, lone) : undefined;
  session.check(
    'a click on a deer selects nothing',
    lone !== null && onDeer === null,
    lone ? `a click at ${Math.round(lone.x)},${Math.round(lone.y)}, the middle of the coat of the deer that ran, ${onDeer ? `opened "${text(onDeer)}"` : 'left no panel'}` : 'the deer that ran was not found clear of the settlers at the last stop',
  );

  const barnAt = await session.labelGone(page, 'Barn site', HUNT_BUILT);
  await session.still(page);
  await away();
  await page.keyboard.press('KeyL');
  const lodgeTool = await page.getByRole('button', { name: "Hunter's lodge", exact: true, pressed: true }).count();
  const lodgeHint = await said(page, /hunter's lodge on 2 by 2 tiles/);
  await page.mouse.move(HUNT_SPOTS.lodge.x, HUNT_SPOTS.lodge.y, { steps: 3 });
  const fits = await said(page, /Click to place the hunter's lodge site here/);
  await page.mouse.down();
  await page.mouse.up();
  const placed = await said(page, /^Hunter's lodge site placed/);
  session.check(
    `once the barn stands, at ${await at(page)}, L picks the Hunter's lodge tool, which places a lodge site with a click`,
    lodgeTool === 1 && /hunter's lodge on 2 by 2 tiles/.test(lodgeHint) && /Click to place the hunter's lodge site here/.test(fits) && /^Hunter's lodge site placed/.test(placed),
    `the barn's label went at ${clockText(barnAt)}; ${lodgeTool ? 'the tool is pressed' : 'no tool is pressed'}; the status line read "${lodgeHint}", then "${fits}", then "${placed}"`,
  );
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const site = page.getByRole('status', { name: "Hunter's lodge site" });
  const siteLabel = (await site.count()) === 1 ? (await site.innerText()).replace(/\s+/g, ' ') : null;
  session.check(
    "the lodge site's label reads 0 of 8 logs, 0 of 4 stone, and waits for materials",
    siteLabel !== null && /Logs\s*0\/8/.test(siteLabel) && /Stone\s*0\/4/.test(siteLabel) && /Waiting for materials/.test(siteLabel),
    `the label reads "${siteLabel ?? 'nothing'}"`,
  );

  const lodgeAt = await session.labelGone(page, "Hunter's lodge site", HUNT_BUILT);
  await session.still(page);
  session.check(
    `the lodge is finished on day 2 between ${HUNT_FINISHED.after.time} and ${HUNT_FINISHED.before.time}`,
    lodgeAt >= clockMinutes(HUNT_FINISHED.after) && lodgeAt <= clockMinutes(HUNT_FINISHED.before),
    `the label was gone at the stop at ${clockText(lodgeAt)}`,
  );
  const lodge = await readOne(HUNT_SPOTS.lodgeRoof, "Hunter's lodge");
  const hunters = (lodge?.rows?.Hunters ?? '').split(' and ').filter(Boolean);
  session.check(
    `at ${await at(page)} the lodge's panel says what it does and names its two hunters, with both places filled`,
    lodge?.title === "Hunter's lodge" && /hunt deer within 40 tiles/.test(lodge.note ?? '') && hunters.length === 2 && lodge.rows.Places === '2 of 2',
    `the panel reads "${text(lodge)}"`,
  );
  await session.screenshot(page, 'hunting-lodge-panel');
  const hired = { jobs: await jobs(), news: await lines(page) };
  session.check(
    'the Stockpiles panel counts 2 settlers with a job, and the news names the two who became hunters',
    hired.jobs.withJob === 2 && hired.jobs.withoutJob === 6 && hired.news.some((line) => /became hunters\.$/.test(line) && hunters.every((name) => line.includes(name))),
    `${hired.jobs.withJob} with a job and ${hired.jobs.withoutJob} with none; the news reads ${hired.news.map((line) => `"${line}"`).join(', ') || 'nothing'}`,
  );
  const barnBefore = await readOne(HUNT_SPOTS.barnRoof, 'Barn');
  const totalBefore = await food(page);
  await page.keyboard.press('Escape');
  await move(HUNT_VIEW);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);

  // The hunters stand at the lodge's corners when it is finished. A click on the fullest cells of tunic pixels finds one.
  const findHunter = async () => {
    const png = await session.screenshot(page, 'hunting-hunter-aim');
    const skip = skipOf(await uiBoxes(page));
    for (const spot of spotsOf(png, CLIP, UNIT_COLORS.villagers, skip).slice(0, 12)) {
      const read = await click(page, { x: spot.x + SELECT_OFFSET / 2, y: spot.y });
      if (read?.rows?.Job === 'Hunter') return read;
    }
    return null;
  };
  let hunter = await findHunter();
  for (let tries = 0; !hunter && tries < 4; tries++) {
    await page.keyboard.press('Escape');
    await session.reach(page, clockAt((await session.gameMinutes(page)) + 3));
    await session.still(page);
    hunter = await findHunter();
  }
  session.check(
    `at ${await at(page)} a hunter's panel reads its job and what a hunter does`,
    hunter?.rows?.Job === 'Hunter' && hunters.includes(hunter.title) && HUNTER_DOING.test(hunter.rows.Doing ?? ''),
    `the panel reads "${text(hunter)}"`,
  );
  const name = hunter?.title;

  // A main-button drag moves the ground by the drag, wherever it starts, so the drags start at the middle in pieces.
  const panned = { x: 0, y: 0 };
  const panBy = async (by) => {
    const pieces = Math.ceil(Math.hypot(by.x, by.y) / 250);
    for (let piece = 0; piece < pieces; piece++) {
      const part = { x: Math.round(by.x / pieces), y: Math.round(by.y / pieces) };
      await session.drag(page, middle, { x: middle.x + part.x, y: middle.y + part.y });
      panned.x += part.x;
      panned.y += part.y;
    }
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
  };
  // Keeps the hunter, and while it stalks or aims the deer nearest it, near `HUNT_AIM_AT`.
  const follow = async (label, doing) => {
    const png = await session.screenshot(page, label);
    const boxes = await uiBoxes(page);
    const ring = markOf(page, png, boxes);
    if (!ring.center) return null;
    const seen = { x: ring.center.x - panned.x, y: ring.center.y - panned.y };
    let focus = ring.center;
    if (/deer/.test(doing ?? '')) {
      const deer = spotsOf(png, CLIP, DEER_COAT, skipOf(boxes)).filter((spot) => spot.count >= HUNT_DEER_PIXELS.least && spot.count <= DEER_PIXELS.most);
      const prey = deer.reduce((best, spot) => {
        const away = Math.hypot(spot.x - ring.center.x, spot.y - ring.center.y);
        return away <= HUNT_FRAME_DEER && (!best || away < best.away) ? { ...spot, away } : best;
      }, null);
      if (prey) focus = { x: (ring.center.x + prey.x) / 2, y: (ring.center.y + prey.y) / 2 };
    }
    if (Math.hypot(focus.x - HUNT_AIM_AT.x, focus.y - HUNT_AIM_AT.y) >= HUNT_RECENTRE) await panBy({ x: HUNT_AIM_AT.x - focus.x, y: HUNT_AIM_AT.y - focus.y });
    return seen;
  };
  // Steps the clock `HUNT_WATCH_STEP` minutes at a time until the hunter's panel reads something else, or for at most
  // `minutes`, and stays paused there.
  const runWhileDoing = async (doing, minutes) => {
    const until = clockAt((await session.gameMinutes(page)) + minutes);
    await session.reach(page, clockAt((await session.gameMinutes(page)) + HUNT_WATCH_STEP));
    const changed = async () => {
      const read = await reads(page);
      return (read?.title !== name || read.rows.Doing !== doing) && { read };
    };
    const done = await session.runUntil(page, changed, { every: HUNT_WATCH_STEP, until });
    await session.still(page);
    return done ? done.read : reads(page);
  };
  const hunt = [];
  let huntFrom = null;
  let read = hunter;
  let delivered = null;
  for (let stop = 0; read?.title === name && (await session.gameMinutes(page)) < clockMinutes(HUNT_UNTIL); stop++) {
    const step = { at: await at(page), doing: read.rows.Doing, carries: read.rows.Carries, camp: (await food(page)).camp };
    hunt.push(step);
    if (huntFrom === null && read.rows.Doing === 'Stalking a deer') huntFrom = play.since();
    step.seen = await follow(`hunting-follow-${String(stop).padStart(2, '0')}`, read.rows.Doing);
    if (delivered) {
      delivered.seen = step.seen;
      break;
    }
    const next = await runWhileDoing(read.rows.Doing, HUNT_LOOK_EVERY);
    if (/^Carrying food to/.test(read.rows.Doing) && next?.rows?.Doing !== read.rows.Doing) {
      delivered = { at: await at(page), from: read.rows.Doing, carries: next?.rows?.Carries, campBefore: step.camp, campAfter: (await food(page)).camp };
    }
    read = next;
  }
  const huntTo = play.since();
  const seenDoing = hunt.map((step) => step.doing);
  const order = ['Stalking a deer', 'Aiming at a deer', 'Walking to a kill to pick up food', 'Carrying food to a barn'];
  const firsts = order.map((doing) => seenDoing.indexOf(doing));
  const steps = hunt.map((step) => `${step.at} "${step.doing}"`).join(', ');
  // Tree crowns can hide the ring for a stop, so each part of the hunt needs the ring in view at one stop at least.
  const lost = hunt.filter((step) => !step.seen).map((step) => step.at);
  const unseen = order.filter((doing) => !hunt.some((step) => step.doing === doing && step.seen));
  session.check(
    `the clip finds ${name ?? 'the hunter'}'s selection ring at a paused stop of each part of the hunt: stalking, aiming, walking to the kill and carrying`,
    hunt.length > 0 && unseen.length === 0,
    `${unseen.length ? `no ring while ${unseen.join(', ')}; ` : ''}the ring shows at ${hunt.length - lost.length} of ${hunt.length} stops${lost.length ? `, hidden at ${lost.join(', ')}` : ''}`,
  );
  session.check(
    `${name ?? 'the hunter'}'s panel reads the hunt at paused stops: stalking, aiming, walking to the kill, and carrying its food to a barn, in that order`,
    firsts.every((index) => index >= 0) && firsts.every((index, place) => place === 0 || index > firsts[place - 1]) && hunt.every((step) => HUNTER_DOING.test(step.doing ?? '')),
    steps,
  );
  session.check(
    'the hunter carries the food 1 unit at a time',
    hunt.some((step) => /^Carrying food/.test(step.doing ?? '')) && hunt.filter((step) => /^Carrying food/.test(step.doing ?? '')).every((step) => step.carries === '1 food'),
    hunt.filter((step) => /^Carrying food/.test(step.doing ?? '')).map((step) => `${step.at} carries ${step.carries}`).join(', ') || 'no stop read a carrier',
  );
  await page.keyboard.press('Escape');
  await panBy({ x: -panned.x, y: -panned.y });
  const barnAfter = await readOne(HUNT_SPOTS.huntBarnRoof, 'Barn');
  const totalAfter = await food(page);
  await session.screenshot(page, 'hunting-barn-after');
  const barnSpot = HUNT_SPOTS.huntBarnRoof[0];
  const fromBarn = delivered?.seen ? Math.round(Math.hypot(delivered.seen.x - barnSpot.x, delivered.seen.y - barnSpot.y)) : null;
  session.check(
    `when ${name ?? 'the hunter'} stops carrying, its hands are empty, it stands within ${HUNT_AT_BARN} px of the barn's roof, and Barn and camp food has gone up`,
    delivered?.from === 'Carrying food to a barn' && delivered.carries === 'Nothing' && fromBarn !== null && fromBarn <= HUNT_AT_BARN && delivered.campAfter > delivered.campBefore,
    delivered
      ? `at ${delivered.at} it carries "${delivered.carries}", its ring is ${fromBarn ?? 'not found'} px from the roof, and the total went from ${delivered.campBefore} to ${delivered.campAfter} since the last carrying stop`
      : 'it never stopped carrying',
  );
  session.check(
    `the food of the kill rises in the barn's panel and in the Barn and camp food total, from ${clockText(lodgeAt)} to ${delivered?.at ?? 'the end'}`,
    delivered?.from === 'Carrying food to a barn' && count(barnAfter) > count(barnBefore) && totalAfter.camp > totalBefore.camp,
    `the barn's panel read "${barnBefore?.rows?.Food}" and then "${barnAfter?.rows?.Food}"; Barn and camp food read ${totalBefore.camp} and then ${totalAfter.camp}`,
  );

  await session.finishClips(play.context, page, [
    { label: 'hunting-deer-runs', ...cut, ...FLIGHT_CLIP },
    { label: 'hunting-hunt', from: huntFrom ?? cut.to, to: huntTo, ...HUNT_CLIP },
  ]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The `firewood` scenario plays a woodshed on seed 7 through the page, with the camp's own 24 food and no other
 * building, so every log of the five chopped trees goes to the shed: 6 build it and its woodcutter splits the other 4
 * into 8 firewood. The woodshed goes on (136, 127), at the forest's edge east of the camp where the foraging scenario
 * puts its hut, the stockpile on (131, 131) to (132, 132), 5 tiles south-west of the shed and in front of the camp, and
 * the Chop clicks on the four trees of the foraging scenario and on (139, 130). The view is the foraging clip's, 23 m
 * looking east from the camp, so the woodcutter's walk from the stockpile to the shed's door on (135, 128) crosses open
 * ground in front of the shed. `scripts/aim.ts` found the spots: `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7
 * '{"wheel":-1100,"turn":{"x":424,"y":20},"target":[132.5,126.5]}'
 * '[[136,127],[137,129],[138,130],[134,131],[135,134],[139,130],[131,131],[132,132],[135,128],[136.5,127.5,1.0],[136.5,127.5,0.5],[131.5,131.5,0.01]]'`,
 * with the roof spots 1.0 m and 0.5 m over the shed's middle and the stockpile's middle just over the ground. In
 * `src/sim` runs with the orders 5 to 90 ticks after the start, the shed stood at 11:48 to 12:34, its woodcutter walked
 * 14 to 27 game minutes to the stockpile, carried the log for 14 to 15 and split it for 48, and it stopped with 8
 * firewood and no log left at 17:23 to 18:07, before the dusk at 19:12.
 */
const FIREWOOD_SEARCH = '?seed=7';
const FIREWOOD_SPOTS = {
  shed: { x: 505, y: 189 },
  roof: [{ x: 519, y: 159 }, { x: 518, y: 169 }],
  trees: [{ x: 555, y: 170 }, { x: 578, y: 152 }, { x: 615, y: 221 }, { x: 688, y: 211 }, { x: 575, y: 135 }],
  stockpile: [{ x: 626, y: 290 }, { x: 651, y: 267 }],
  stockpileMiddle: { x: 638, y: 278 },
  door: { x: 532, y: 205 },
  camp: [{ x: 513, y: 384 }, { x: 505, y: 386 }, { x: 521, y: 386 }, { x: 513, y: 392 }],
};
/** A felled tree gives 2 logs, the shed takes 6, and a split log gives 2 firewood. */
const FIREWOOD_LOGS = { perTree: 2, shed: 6, firewoodPerLog: 2 };
const FIREWOOD_FINISHED = { after: { day: 1, time: '11:00' }, before: { day: 1, time: '13:30' } };
/** Game minutes between the stops that look for the woodshed's label to go or the woodcutter to stop, and between the stops that read its panel. */
const FIREWOOD_STEP = 5;
const FIREWOOD_WATCH_STEP = 1;
/** The follow starts with a walk to the stockpile by then. */
const FIREWOOD_FOLLOW_BY = { day: 1, time: '16:00' };
/** At the dusk of day 1, 19:12, the woodcutter walks to the camp, and its panel and the shed's say so instead. */
const FIREWOOD_UNTIL = { day: 1, time: '19:05' };
/**
 * The most pixels the woodcutter's ring stands from the stockpile's middle when it starts to carry the log, its 4 tiles
 * about 25 pixels from the middle and the walk of the few game minutes the pause takes about 30 more, and from the
 * shed's door, a tile about 25 to 30 pixels across, while it splits.
 */
const FIREWOOD_AT = { stockpile: 70, door: 45 };
/**
 * Game minutes between the stops that read the stores. A settler without a job carries each unit from the shed to the
 * camp, and while it walks, the unit is in neither store, so a stop can find the shed and the camp short by the units
 * in hands. Nothing else takes firewood out of either store before the first cold night, and the camp's 12 hold all 8,
 * so once the last carrier is in, the two hold 2 for each log split, and keep it. The stops run until they read that:
 * after the split, 2 more, or a further 2 for each later log split, and after the woodcutter stops, all 8. In `src/sim`
 * runs with the orders at 08:13 to 08:18, both units of the first split were in a store again 26 to 79 game minutes
 * after it. A game minute is about 0.21 s at 1×, and a carry from the shed to the camp takes about 16 game minutes.
 */
const FIREWOOD_STORED = { step: 5 };
/**
 * The search for the woodcutter: at most `clicks` clicks on one paused frame, none within `besidePx` of a click that
 * opened another settler, and `tries` more frames 3 game minutes apart. The shed's builders stand at its corners when
 * it is finished, and a woodcutter that starts from a far corner walks behind the shed, out of sight from this view.
 * On rj-firebat one stayed hidden from 12:06 to 12:21 and came out past the shed at 12:24.
 */
const FIREWOOD_SEEK = { tries: 10, clicks: 16, besidePx: 20 };
const FIREWOOD_CLIP = { crop: { x: 0, y: 0, width: 760, height: 490 }, width: 560, colors: 32, decimate: true };
const FETCHING_LOG = 'Walking to a stockpile for a log';
const CARRYING_LOG = 'Carrying a log to the woodshed';
const SPLITTING_LOG = 'Splitting a log';
const NO_LOG = 'Idle, no log in a stockpile within 30 tiles of the woodshed';
const WOODCUTTER_DOING = new RegExp(
  `^(${[FETCHING_LOG, CARRYING_LOG, 'Walking to the woodshed to split a log', SPLITTING_LOG, 'Looking for a log', NO_LOG, 'Idle, the woodshed is full', 'Idle, the building sites need the logs', 'Idle, no log carried to a stockpile yet'].join('|')})$`,
);
const TOOLBAR_TOOLS = ['Chop', 'Quarry', 'Stockpile', 'House', "Forager's hut", 'Barn', "Hunter's lodge", 'Woodshed', "Tailor's hut", "Spearmaker's hut", 'Field', 'Farm', 'Palisade', 'Cancel'];

SCENARIOS.firewood = async (session) => {
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, skipOf, tunicPixels, markOf, click, apart } = selectionDriver(session);
  const { lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  const describe = (box) => (box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing');
  const stockpiles = async (page) =>
    page.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { logs: Number(rows.Logs), firewood: Number(rows['Firewood in stores']), withJob: Number(rows['Settlers with a job']), withoutJob: Number(rows['Settlers with no job']) };
    });
  const firewoodOf = (read) => Number(/^(\d+) of 40$/.exec(read?.rows?.Firewood ?? '')?.[1] ?? NaN);
  const campFirewoodOf = (read) => Number(/^(\d+) of 12$/.exec(read?.rows?.Firewood ?? '')?.[1] ?? NaN);

  const play = await session.open(CLIP, { record: true, search: FIREWOOD_SEARCH, clock: 'paused' });
  const { page } = play;
  const away = async () => {
    const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
    await page.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + 2);
  };
  const clickShed = async () => {
    let read = null;
    for (const spot of FIREWOOD_SPOTS.roof) {
      read = await click(page, spot);
      if (read?.title === 'Woodshed') break;
    }
    return read;
  };
  // Settlers without a job carry firewood from the shed to the camp while the households sleep there, so the shed's
  // firewood is read with the camp's. The shed is selected again after, because the runs that follow read its panel.
  const readCamp = async () => {
    let read = null;
    for (const spot of FIREWOOD_SPOTS.camp) {
      read = await click(page, spot);
      if (read?.title === 'Camp') break;
    }
    await clickShed();
    return read;
  };
  // Settlers who stand together make one patch of tunic, so the clicks aim at the fullest cells of 12 pixels instead,
  // and pass over the cells beside a click that opened another settler, whose tunic fills several of them.
  const opened = [];
  const clickWoodcutter = async (shot) => {
    const png = await session.screenshot(page, shot);
    const boxes = skipOf(await uiBoxes(page));
    const cells = new Map();
    for (const { x, y } of await tunicPixels(page, png)) {
      if (boxes.some((box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)) continue;
      const key = `${Math.floor(x / 12)},${Math.floor(y / 12)}`;
      const cell = cells.get(key) ?? { count: 0, x: 0, y: 0 };
      cells.set(key, { count: cell.count + 1, x: cell.x + x, y: cell.y + y });
    }
    const others = [];
    let clicks = 0;
    for (const cell of [...cells.values()].sort((a, b) => b.count - a.count)) {
      const aim = { x: cell.x / cell.count, y: cell.y / cell.count };
      if (others.some((spot) => Math.hypot(spot.x - aim.x, spot.y - aim.y) < FIREWOOD_SEEK.besidePx)) continue;
      if (clicks++ >= FIREWOOD_SEEK.clicks) break;
      const read = await click(page, aim);
      if (read?.rows?.Job === 'Woodcutter') return read;
      if (read?.rows?.Job) others.push(aim);
      opened.push(read?.title || 'nothing');
    }
    opened.push(`at ${await at(page)}`);
    return null;
  };

  await takeForageView(session, page);
  const opening = await stockpiles(page);
  session.check(
    'a new game opens with no shed and camp firewood and all 8 settlers without a job',
    opening.firewood === 0 && opening.withJob === 0 && opening.withoutJob === 8,
    `at ${await at(page)} the Stockpiles panel reads ${opening.firewood} shed and camp firewood, ${opening.withJob} settlers with a job and ${opening.withoutJob} with none`,
  );
  await page.keyboard.press('KeyC');
  const chopped = [];
  for (const spot of FIREWOOD_SPOTS.trees) {
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.up();
    chopped.push(await said(page, /^1 tree marked for felling/));
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await said(page, /Drag over trees/);
  }
  session.check(
    `a Chop click on each of the ${FIREWOOD_SPOTS.trees.length} trees marks one tree`,
    chopped.every((line) => /^1 tree marked for felling/.test(line)),
    chopped.map((line) => `"${line}"`).join(', '),
  );
  await away();
  await page.keyboard.press('KeyP');
  await session.drag(page, ...FIREWOOD_SPOTS.stockpile);
  const piled = await said(page, /tiles? joins? the stockpile zone/);
  session.check('a Stockpile drag adds the 4 tiles in front of the camp', /^4 tiles join the stockpile zone/.test(piled), `the status line reads "${piled}"`);
  await away();
  await page.keyboard.press('KeyK');
  const shedTool = page.getByRole('button', { name: 'Woodshed', exact: true, pressed: true });
  const toolPressed = await shedTool.count();
  const face = toolPressed === 1 ? await shedTool.locator('.order-tool-label').textContent() : null;
  const hint = await said(page, /woodshed on 2 by 2 tiles/);
  await page.mouse.move(FIREWOOD_SPOTS.shed.x, FIREWOOD_SPOTS.shed.y, { steps: 3 });
  const fits = await said(page, /Click to place the woodshed site here/);
  await page.mouse.down();
  await page.mouse.up();
  const placed = await said(page, /^Woodshed site placed/);
  session.check(
    'K picks the Woodshed tool, whose button reads Shed, which places a woodshed site with a click',
    toolPressed === 1 && face === 'Shed' && /woodshed on 2 by 2 tiles/.test(hint) && /Click to place the woodshed site here/.test(fits) && /^Woodshed site placed/.test(placed),
    `${toolPressed ? `the tool is pressed and its button reads "${face}"` : 'no tool is pressed'}; the status line read "${hint}", then "${fits}", then "${placed}"`,
  );
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const label = page.getByRole('status', { name: 'Woodshed site' });
  const siteLabel = (await label.count()) === 1 ? (await label.innerText()).replace(/\s+/g, ' ') : null;
  session.check(
    "the woodshed site's label reads 0 of 6 logs, no stone, and waits for materials",
    siteLabel !== null && /Logs\s*0\/6/.test(siteLabel) && !/Stone/.test(siteLabel) && /Waiting for materials/.test(siteLabel),
    `the label reads "${siteLabel ?? 'nothing'}"`,
  );
  await session.screenshot(page, 'firewood-site');

  const finished = await session.labelGone(page, 'Woodshed site', { every: FIREWOOD_STEP, until: FIREWOOD_FINISHED.before });
  await session.still(page);
  session.check(
    `the woodshed is finished on day 1 between ${FIREWOOD_FINISHED.after.time} and ${FIREWOOD_FINISHED.before.time}`,
    finished >= clockMinutes(FIREWOOD_FINISHED.after) && finished <= clockMinutes(FIREWOOD_FINISHED.before),
    `the label was gone at the stop at ${clockText(finished)}`,
  );
  const shed = await clickShed();
  const name = shed?.rows?.Woodcutter;
  session.check(
    `at ${await at(page)} the woodshed's panel says what it does, names its woodcutter with its one place filled, and reads its firewood and what the woodcutter does`,
    shed?.title === 'Woodshed' &&
      /carries logs from the stockpiles within 30 tiles and splits each into 2 firewood/.test(shed.note ?? '') &&
      Boolean(name) && name !== 'Nobody' && !name.includes(' and ') &&
      shed.rows.Places === '1 of 1' && /^\d+ of 40$/.test(shed.rows.Firewood ?? '') && WOODCUTTER_DOING.test(shed.rows.Doing ?? ''),
    `the panel reads "${text(shed)}"`,
  );
  await session.screenshot(page, 'firewood-shed-panel');
  const hired = { totals: await stockpiles(page), news: await lines(page) };
  session.check(
    'the Stockpiles panel counts 1 settler with a job and 7 with none, and the news names the woodcutter',
    hired.totals.withJob === 1 && hired.totals.withoutJob === 7 && Boolean(name) && hired.news.some((line) => line.endsWith(`${name} became a woodcutter.`)),
    `${hired.totals.withJob} with a job and ${hired.totals.withoutJob} with none; the news reads ${hired.news.map((line) => `"${line}"`).join(', ') || 'nothing'}`,
  );
  await page.keyboard.press('Escape');
  await session.still(page);

  let woodcutter = await clickWoodcutter('firewood-woodcutter-aim');
  for (let tries = 0; !woodcutter && tries < FIREWOOD_SEEK.tries; tries++) {
    await page.keyboard.press('Escape');
    await session.reach(page, clockAt((await session.gameMinutes(page)) + 3));
    await session.still(page);
    woodcutter = await clickWoodcutter('firewood-woodcutter-aim');
  }
  session.check(
    `at ${await at(page)} the woodcutter's panel reads its job and what a woodcutter does`,
    woodcutter?.rows?.Job === 'Woodcutter' && woodcutter.title === name && WOODCUTTER_DOING.test(woodcutter.rows.Doing ?? ''),
    `the panel reads "${text(woodcutter)}"${opened.length ? `; the clicks before it opened ${opened.join(', ')}` : ''}`,
  );
  await session.screenshot(page, 'firewood-woodcutter-panel');

  // Steps the clock `FIREWOOD_WATCH_STEP` minutes at a time until the woodcutter's panel reads something else, or for at
  // most `minutes`, and stays paused there.
  const runWhileDoing = async (doing, minutes) => {
    const until = clockAt((await session.gameMinutes(page)) + minutes);
    await session.reach(page, clockAt((await session.gameMinutes(page)) + FIREWOOD_WATCH_STEP), { speed: '1' });
    const changed = async () => {
      const read = await reads(page);
      return (read?.title !== name || read.rows.Doing !== doing) && { read };
    };
    const done = await session.runUntil(page, changed, { every: FIREWOOD_WATCH_STEP, until });
    await session.still(page);
    return done ? done.read : reads(page);
  };
  let read = woodcutter;
  while (read?.title === name && read.rows.Doing !== FETCHING_LOG && (await session.gameMinutes(page)) < clockMinutes(FIREWOOD_FOLLOW_BY)) {
    read = await runWhileDoing(read.rows.Doing, 120);
  }
  const followFrom = play.since();
  const follow = [];
  const ready = read?.rows?.Doing === FETCHING_LOG;
  for (let stop = 0; ready && read?.title === name; stop++) {
    const png = await session.screenshot(page, `firewood-follow-${String(stop).padStart(2, '0')}`);
    const step = { at: await at(page), doing: read.rows.Doing, carries: read.rows.Carries, firewood: (await stockpiles(page)).firewood, ring: markOf(page, png, await uiBoxes(page)).center };
    follow.push(step);
    const split = follow.some((seen) => seen.doing === SPLITTING_LOG);
    if ((split && step.doing !== SPLITTING_LOG) || (await session.gameMinutes(page)) >= clockMinutes(FIREWOOD_UNTIL)) break;
    read = await runWhileDoing(read.rows.Doing, 120);
  }
  const followTo = play.since();
  const order = [FETCHING_LOG, CARRYING_LOG, SPLITTING_LOG];
  const firsts = order.map((doing) => follow.findIndex((step) => step.doing === doing));
  session.check(
    `${name ?? 'the woodcutter'}'s panel follows one log at paused stops: walking to a stockpile for it, carrying it to the woodshed, and splitting it, in that order`,
    firsts.every((index, place) => index >= 0 && (place === 0 || index > firsts[place - 1])) && follow.every((step) => WOODCUTTER_DOING.test(step.doing ?? '')),
    follow.map((step) => `${step.at} "${step.doing}"`).join(', ') || `no stop; the panel read "${text(read)}"`,
  );
  const carrying = follow.filter((step) => step.doing === CARRYING_LOG);
  const emptyHanded = follow.filter((step) => step.doing === FETCHING_LOG || step.doing === SPLITTING_LOG);
  session.check(
    'the woodcutter carries 1 log at a time, and nothing on its way to the stockpile or while it splits',
    carrying.length > 0 && carrying.every((step) => step.carries === '1 log') && emptyHanded.every((step) => step.carries === 'Nothing'),
    follow.map((step) => `${step.at} carries ${step.carries}`).join(', ') || 'no stop',
  );
  const lost = follow.filter((step) => !step.ring).map((step) => step.at);
  session.check(
    `the clip finds ${name ?? 'the woodcutter'}'s selection ring at every paused stop`,
    follow.length > 0 && lost.length === 0,
    `the ring shows at ${follow.length - lost.length} of ${follow.length} stops${lost.length ? `, hidden at ${lost.join(', ')}` : ''}`,
  );
  const pickUp = carrying[0];
  const splitting = follow.find((step) => step.doing === SPLITTING_LOG);
  const apartFrom = (step, spot) => (step?.ring ? Math.round(Math.hypot(step.ring.x - spot.x, step.ring.y - spot.y)) : null);
  const fromPile = apartFrom(pickUp, FIREWOOD_SPOTS.stockpileMiddle);
  const fromDoor = apartFrom(splitting, FIREWOOD_SPOTS.door);
  session.check(
    `${name ?? 'the woodcutter'} picks the log up at the stockpile and splits it at the woodshed's door`,
    fromPile !== null && fromPile <= FIREWOOD_AT.stockpile && fromDoor !== null && fromDoor <= FIREWOOD_AT.door,
    `at ${pickUp?.at ?? 'no carrying stop'} its ring is ${fromPile ?? 'not found'} px from the stockpile's middle, needs at most ${FIREWOOD_AT.stockpile}; ` +
      `at ${splitting?.at ?? 'no splitting stop'} it is ${fromDoor ?? 'not found'} px from the door, needs at most ${FIREWOOD_AT.door}`,
  );
  const lastSplit = follow.findLast((step) => step.doing === SPLITTING_LOG);
  const done = follow[follow.length - 1];
  await page.keyboard.press('Escape');
  await session.still(page);
  const split = FIREWOOD_LOGS.firewoodPerLog * (FIREWOOD_SPOTS.trees.length * FIREWOOD_LOGS.perTree - FIREWOOD_LOGS.shed);
  // A unit of an earlier batch in someone's hands leaves the reading at the split odd; the stores held at least the
  // reading rounded up to whole batches, and they come back to whole batches once every carrier is in.
  const per = FIREWOOD_LOGS.firewoodPerLog;
  const base = Math.ceil((lastSplit?.firewood ?? NaN) / per) * per;
  const readStores = async () => {
    const camp = await readCamp();
    const shed = await reads(page);
    return { at: await at(page), shed, camp, total: (await stockpiles(page)).firewood, sum: firewoodOf(shed) + campFirewoodOf(camp) };
  };
  // Reads the stores at paused stops `FIREWOOD_STORED.step` game minutes apart until `enough` holds of a stop, or until `by`.
  const storesUntil = async (enough, by) => {
    const stops = [];
    const stored = async () => {
      await session.still(page);
      const stop = await readStores();
      stops.push(stop);
      return stop.total === stop.sum && enough(stop.sum);
    };
    await session.runUntil(page, stored, { every: FIREWOOD_STORED.step, until: clockAt(by) });
    return stops;
  };
  const describeStops = (stops) => stops.map((stop) => `${firewoodOf(stop.shed)} and ${campFirewoodOf(stop.camp)}, a total of ${stop.total}, at ${stop.at}`).join('; ');
  const batchesOf = (more) => more >= per && base + more <= split && more % per === 0;
  const stored = await storesUntil((sum) => batchesOf(sum - base), clockMinutes(FIREWOOD_UNTIL));
  const reached = stored.at(-1);
  session.check(
    `when the split is done, the shed's and the camp's panels together, and the Firewood in stores total, read 2 more firewood, or a further 2 for each later log split`,
    Boolean(lastSplit) && done.doing !== SPLITTING_LOG && reached.total === reached.sum && batchesOf(reached.sum - base),
    `Firewood in stores read ${lastSplit?.firewood ?? 'nothing'} while it split at ${lastSplit?.at ?? 'no stop'} and ${done?.firewood ?? 'nothing'} when the split was done at ${done?.at ?? 'no stop'}; ` +
      `the shed and the camp held ${describeStops(stored)}; ` +
      `${batchesOf(reached.sum - base) ? `${reached.sum - base} more, ${(reached.sum - base) / per} logs' worth, at ${reached.at}` : 'never 2 more for each log split'}; the shed's panel then reads "${text(reached.shed)}" and the camp's "${text(reached.camp)}"`,
  );

  await session.runUntil(page, async () => (await reads(page))?.rows?.Doing === NO_LOG, { every: FIREWOOD_STEP, until: FIREWOOD_UNTIL });
  await session.still(page);
  const stopped = await reads(page);
  const stoppedAt = await at(page);
  const stoppedTotals = await stockpiles(page);
  const allIn = await storesUntil((sum) => sum === split, clockMinutes(FIREWOOD_UNTIL));
  const last = allIn.at(-1);
  session.check(
    `at ${stoppedAt}, with no log left on the stockpile, the shed's panel says its woodcutter stopped for lack of logs, and the shed and the camp come to hold every log beyond the shed's ${FIREWOOD_LOGS.shed} split into ${split} firewood`,
    stopped?.title === 'Woodshed' && stopped.rows.Woodcutter === name && stopped.rows.Doing === NO_LOG && stoppedTotals.logs === 0 && last.sum === split && last.total === split,
    `the panel reads "${text(stopped)}"; the Stockpiles panel reads Logs ${stoppedTotals.logs}; the shed and the camp held ${describeStops(allIn)}; the camp's panel then reads "${text(last.camp)}"`,
  );
  await session.screenshot(page, 'firewood-shed-stopped');
  const shedPanel = apart(await uiBoxes(page));
  session.check("at 960x540 the woodshed's panel keeps clear of every other panel on the page", shedPanel.ok, shedPanel.detail);
  const whole = await page.getByRole('region', { name: 'Selection' }).evaluate((node) => ({ shown: node.clientHeight, holds: node.scrollHeight }));
  session.check("at 960x540 the woodshed's panel shows every one of its rows", whole.holds <= whole.shown, `the panel is ${whole.shown} px tall and its rows take ${whole.holds} px`);

  await away();
  await page.keyboard.press('KeyP');
  await said(page, /Drag over open ground/);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const toolbar = page.getByRole('toolbar', { name: 'Orders' });
  const boxes = {
    stockpiles: await page.getByRole('status', { name: 'Stockpiles' }).boundingBox(),
    clock: await page.getByRole('region', { name: 'Clock' }).boundingBox(),
    status: await page.getByRole('status', { name: 'Order' }).boundingBox(),
    toolbar: await toolbar.boundingBox(),
    hint: await page.getByRole('complementary', { name: 'Camera controls' }).boundingBox(),
  };
  const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= CLIP.width && box.y + box.height <= CLIP.height;
  const tools = await toolbar.getByRole('button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { name: node.getAttribute('aria-label'), box: { x, y, width, height } };
    }),
  );
  const toolsApart = tools.every(({ box }, index) => tools.every((other, place) => place === index || disjoint(box, other.box)));
  session.check(
    `the toolbar holds its ${TOOLBAR_TOOLS.length} tools, the Woodshed among them, each inside the page and clear of the others and of the clock, at ${CLIP.width}x${CLIP.height}`,
    tools.map((tool) => tool.name).join() === TOOLBAR_TOOLS.join() && tools.every(({ box }) => inside(box) && disjoint(box, boxes.clock)) && toolsApart,
    `${tools.map(({ name: tool, box }) => `${tool} ${describe(box)}`).join('; ')}; clock ${describe(boxes.clock)}`,
  );
  const others = Object.entries(boxes).filter(([part]) => part !== 'stockpiles');
  const firewoodShown = await page.getByRole('status', { name: 'Stockpiles' }).getByText('Firewood in stores', { exact: true }).isVisible();
  session.check(
    `the Stockpiles panel, with its Firewood in stores row, keeps clear of the clock, the status line, the toolbar, and the camera hint at ${CLIP.width}x${CLIP.height}`,
    inside(boxes.stockpiles) && others.every(([, box]) => box && disjoint(boxes.stockpiles, box)) && firewoodShown,
    `${Object.entries(boxes).map(([part, box]) => `${part} ${describe(box)}`).join('; ')}; the Firewood in stores row is ${firewoodShown ? 'shown' : 'missing'}`,
  );
  await session.screenshot(page, `firewood-${CLIP.width}x${CLIP.height}`);
  await page.keyboard.press('Escape');

  await session.finishClips(play.context, page, [{ label: 'firewood-split', from: followFrom, to: followTo, ...FIREWOOD_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The `spears` scenario plays a spearmaker's hut on seed 7 through the page, on the `firewood` scenario's ground: the
 * same five chopped trees, the same stockpile in front of the camp, and the hut on the shed's tile (136, 127), from the
 * same view. Of the 10 logs, 6 build the hut and its spearmaker makes 4 spears of the other 4, then stops for lack of
 * logs. A Chop drag over the six trees on (138, 129) to (142, 133) gives it 12 more logs, of which it takes 8 and stops
 * full at 12 spears. Three more trees, (138, 135), (139, 137), and (143, 137), and the 4 logs left build a woodshed on
 * (133, 125) beside it, for the look of the two by day and at midnight. No stray comes out before the night of day 4,
 * and the page ends at the midnight that opens day 4, so it keeps the strays of a player's game. `scripts/aim.ts` found
 * the new spots: `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7
 * '{"wheel":-1100,"turn":{"x":424,"y":20},"target":[132.5,126.5]}'
 * '[[138,129],[142,133],[138,135],[139,137],[143,137],[133,125],[134,126,0.8]]'`. In `src/sim` with the orders at the
 * first tick the hut stood at 11:31, held its first spear at 13:18 and its 4th at 18:33, stopped for lack of logs at
 * 18:34, was full at 07:31 on day 3, and the woodshed stood at 12:42 on day 3.
 */
const SPEARS_SPOTS = {
  more: [{ x: 553, y: 153 }, { x: 636, y: 92 }],
  last: [{ x: 699, y: 156 }, { x: 741, y: 141 }, { x: 717, y: 89 }],
  shed: { x: 452, y: 252 },
  shedRoof: [{ x: 480, y: 211 }, { x: 480, y: 228 }],
};
const SPEARS_FINISHED = { after: { day: 1, time: '11:00' }, before: { day: 1, time: '13:30' } };
/** Game minutes between the stops that read the hut's panel while it makes its first spears, and while it fills. */
const SPEARS_STEP = { work: 6, fill: 15 };
const SPEARS_UNTIL = { noLogs: { day: 1, time: '19:05' }, full: { day: 3, time: '12:00' }, shed: { day: 3, time: '16:00' } };
const SPEARS_LOOK = { day: { day: 3, time: '14:00' }, midnight: { day: 4, time: '00:00' } };
const SPEARS_LIMIT = 12;
const MAKING_SPEAR = 'Making a spear';
const NO_LOG_FOR_SPEARS = "Idle, no log in a stockpile within 30 tiles of the spearmaker's hut";
const SPEARS_FULL = "Idle, the spearmaker's hut is full";
const SPEARMAKER_DOING = new RegExp(
  `^(${['Walking to a stockpile for a log', "Carrying a log to the spearmaker's hut", "Walking to the spearmaker's hut to make a spear", MAKING_SPEAR, 'Looking for a log', NO_LOG_FOR_SPEARS, SPEARS_FULL, 'Idle, the building sites need the logs', 'Idle, no log carried to a stockpile yet'].join('|')})$`,
);
const SPEARS_CLIP = { crop: { x: 0, y: 0, width: 760, height: 490 }, width: 560, colors: 32, decimate: true, frames: 60 };

SCENARIOS.spears = async (session) => {
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, click, apart } = selectionDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  const describe = (box) => (box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing');
  const stockpiles = async (page) =>
    page.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { logs: Number(rows.Logs), spears: Number(rows['Spears in huts']), withJob: Number(rows['Settlers with a job']) };
    });
  const spearsOf = (read) => Number(/^(\d+) of 12$/.exec(read?.rows?.Spears ?? '')?.[1] ?? NaN);

  const play = await session.open(CLIP, { record: true, search: FIREWOOD_SEARCH, clock: 'paused' });
  const { page } = play;
  const away = async () => {
    const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
    await page.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + 2);
  };
  const clickTitled = async (spots, title) => {
    let read = null;
    for (const spot of spots) {
      read = await click(page, spot);
      if (read?.title === title) break;
    }
    return read;
  };
  const clickHut = () => clickTitled(FIREWOOD_SPOTS.roof, "Spearmaker's hut");
  const chopClicks = async (spots) => {
    await page.keyboard.press('KeyC');
    const lines = [];
    for (const spot of spots) {
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.down();
      await page.mouse.up();
      lines.push(await said(page, /^1 tree marked for felling/));
      await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
      await said(page, /Drag over trees/);
    }
    await page.keyboard.press('Escape');
    return lines;
  };

  await takeForageView(session, page);
  const opening = await stockpiles(page);
  session.check('a new game opens with no spear in the Stockpiles panel', opening.spears === 0, `at ${await at(page)} the Stockpiles panel reads Spears in huts ${opening.spears}`);
  const chopped = await chopClicks(FIREWOOD_SPOTS.trees);
  session.check(
    `a Chop click on each of the ${FIREWOOD_SPOTS.trees.length} trees marks one tree`,
    chopped.every((line) => /^1 tree marked for felling/.test(line)),
    chopped.map((line) => `"${line}"`).join(', '),
  );
  await away();
  await page.keyboard.press('KeyP');
  await session.drag(page, ...FIREWOOD_SPOTS.stockpile);
  const piled = await said(page, /tiles? joins? the stockpile zone/);
  session.check('a Stockpile drag adds the 4 tiles in front of the camp', /^4 tiles join the stockpile zone/.test(piled), `the status line reads "${piled}"`);
  await away();
  await page.keyboard.press('KeyJ');
  const hutTool = page.getByRole('button', { name: "Spearmaker's hut", exact: true, pressed: true });
  const toolPressed = await hutTool.count();
  const face = toolPressed === 1 ? await hutTool.locator('.order-tool-label').textContent() : null;
  const hint = await said(page, /spearmaker's hut on 2 by 2 tiles/);
  await page.mouse.move(FIREWOOD_SPOTS.shed.x, FIREWOOD_SPOTS.shed.y, { steps: 3 });
  const fits = await said(page, /Click to place the spearmaker's hut site here/);
  await page.mouse.down();
  await page.mouse.up();
  const placed = await said(page, /^Spearmaker's hut site placed/);
  session.check(
    "J picks the Spearmaker's hut tool, whose button reads Spears, which places a spearmaker's hut site with a click",
    toolPressed === 1 && face === 'Spears' && /makes spears from logs/.test(hint) && /Click to place the spearmaker's hut site here/.test(fits) && /^Spearmaker's hut site placed/.test(placed),
    `${toolPressed ? `the tool is pressed and its button reads "${face}"` : 'no tool is pressed'}; the status line read "${hint}", then "${fits}", then "${placed}"`,
  );
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const label = page.getByRole('status', { name: "Spearmaker's hut site" });
  const siteLabel = (await label.count()) === 1 ? (await label.innerText()).replace(/\s+/g, ' ') : null;
  session.check(
    "the spearmaker's hut site's label reads 0 of 6 logs, no stone, and waits for materials",
    siteLabel !== null && /Logs\s*0\/6/.test(siteLabel) && !/Stone/.test(siteLabel) && /Waiting for materials/.test(siteLabel),
    `the label reads "${siteLabel ?? 'nothing'}"`,
  );
  await session.screenshot(page, 'spears-site');

  const finished = await session.labelGone(page, "Spearmaker's hut site", { every: FIREWOOD_STEP, until: SPEARS_FINISHED.before });
  await session.still(page);
  session.check(
    `the spearmaker's hut is finished on day 1 between ${SPEARS_FINISHED.after.time} and ${SPEARS_FINISHED.before.time}`,
    finished >= clockMinutes(SPEARS_FINISHED.after) && finished <= clockMinutes(SPEARS_FINISHED.before),
    `the label was gone at the stop at ${clockText(finished)}`,
  );
  const hut = await clickHut();
  const name = hut?.rows?.Spearmaker;
  session.check(
    `at ${await at(page)} the spearmaker's hut's panel says what it does, names its spearmaker with its one place filled, and reads its spears of 12 and what the spearmaker does`,
    hut?.title === "Spearmaker's hut" &&
      hut.note === 'Its spearmaker carries logs from the stockpiles within 30 tiles and makes 1 spear from each.' &&
      Boolean(name) && name !== 'Nobody' && !name.includes(' and ') &&
      hut.rows.Places === '1 of 1' && spearsOf(hut) === 0 && SPEARMAKER_DOING.test(hut.rows.Doing ?? ''),
    `the panel reads "${text(hut)}"`,
  );
  const hired = await stockpiles(page);
  session.check('the Stockpiles panel counts 1 settler with a job, the spearmaker', hired.withJob === 1, `${hired.withJob} with a job`);

  const followFrom = play.since();
  const stops = [];
  let atWork = null;
  const watch = async () => {
    const read = await reads(page);
    const totals = await stockpiles(page);
    const stop = { at: await at(page), spears: spearsOf(read), shown: totals.spears, doing: read?.rows?.Doing ?? 'no panel' };
    stops.push(stop);
    if (!atWork && stop.doing === MAKING_SPEAR) {
      await session.still(page);
      await session.screenshot(page, 'spears-at-work');
      atWork = { ...stop, read };
    }
    return stop.doing === NO_LOG_FOR_SPEARS && stop;
  };
  const noLogs = await session.runUntil(page, watch, { every: SPEARS_STEP.work, until: SPEARS_UNTIL.noLogs });
  const followTo = play.since();
  const counts = stops.map((stop) => stop.spears);
  const rises = counts.every((count, index) => index === 0 || count === counts[index - 1] || count === counts[index - 1] + 1);
  session.check(
    `at ${atWork?.at ?? 'no stop'} the hut's panel reads its spearmaker making a spear`,
    atWork?.read?.title === "Spearmaker's hut" && atWork.read.rows.Spearmaker === name && atWork.doing === MAKING_SPEAR,
    `the panel reads "${text(atWork?.read)}"`,
  );
  session.check(
    "the hut's Spears row rises one spear at a time from 0 to 4, and the Stockpiles panel's Spears in huts row reads the same at every paused stop",
    counts[0] === 0 && counts.at(-1) === 4 && rises && stops.every((stop) => stop.shown === stop.spears),
    stops
      .filter((stop, index) => index === 0 || stop.spears !== stops[index - 1].spears || stop.doing !== stops[index - 1].doing)
      .map((stop) => `${stop.at} ${stop.spears} of 12, panel ${stop.shown}, "${stop.doing}"`)
      .join('; '),
  );
  const seen = new Set(stops.map((stop) => stop.doing));
  session.check(
    'the hut\'s Doing row follows its spearmaker to a stockpile for a log, carrying it to the hut, and making a spear',
    ['Walking to a stockpile for a log', "Carrying a log to the spearmaker's hut", MAKING_SPEAR].every((doing) => seen.has(doing)) && [...seen].every((doing) => SPEARMAKER_DOING.test(doing)),
    [...seen].map((doing) => `"${doing}"`).join(', '),
  );
  await session.still(page);
  const empty = await reads(page);
  const emptyTotals = await stockpiles(page);
  session.check(
    `at ${noLogs?.at ?? 'no stop'}, with no log left on the stockpile, the hut's panel holds 4 spears of 12 and says its spearmaker has no log in reach`,
    Boolean(noLogs) && empty?.rows?.Doing === NO_LOG_FOR_SPEARS && spearsOf(empty) === 4 && emptyTotals.logs === 0 && emptyTotals.spears === 4,
    `the panel reads "${text(empty)}"; the Stockpiles panel reads Logs ${emptyTotals.logs} and Spears in huts ${emptyTotals.spears}`,
  );
  await session.screenshot(page, 'spears-no-logs');
  const hutPanel = apart(await uiBoxes(page));
  session.check("at 960x540 the spearmaker's hut's panel keeps clear of every other panel on the page", hutPanel.ok, hutPanel.detail);
  const whole = await page.getByRole('region', { name: 'Selection' }).evaluate((node) => ({ shown: node.clientHeight, holds: node.scrollHeight }));
  session.check("at 960x540 the spearmaker's hut's panel shows every one of its rows", whole.holds <= whole.shown, `the panel is ${whole.shown} px tall and its rows take ${whole.holds} px`);

  await away();
  await page.keyboard.press('KeyP');
  await said(page, /Drag over open ground/);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const toolbar = page.getByRole('toolbar', { name: 'Orders' });
  const boxes = {
    stockpiles: await page.getByRole('status', { name: 'Stockpiles' }).boundingBox(),
    clock: await page.getByRole('region', { name: 'Clock' }).boundingBox(),
    status: await page.getByRole('status', { name: 'Order' }).boundingBox(),
    toolbar: await toolbar.boundingBox(),
    hint: await page.getByRole('complementary', { name: 'Camera controls' }).boundingBox(),
    selection: await page.getByRole('region', { name: 'Selection' }).boundingBox(),
  };
  const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= CLIP.width && box.y + box.height <= CLIP.height;
  const tools = await toolbar.getByRole('button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { name: node.getAttribute('aria-label'), box: { x, y, width, height } };
    }),
  );
  const toolsApart = tools.every(({ box }, index) => tools.every((other, place) => place === index || disjoint(box, other.box)));
  session.check(
    `the toolbar holds its ${TOOLBAR_TOOLS.length} tools, the Spearmaker's hut among them, each inside the page and clear of the others, of the clock, of the camera hint, and of the hut's panel, at ${CLIP.width}x${CLIP.height}`,
    tools.map((tool) => tool.name).join() === TOOLBAR_TOOLS.join() && tools.every(({ box }) => inside(box) && disjoint(box, boxes.clock) && disjoint(box, boxes.hint) && disjoint(box, boxes.selection)) && toolsApart,
    `${tools.map(({ name: tool, box }) => `${tool} ${describe(box)}`).join('; ')}; clock ${describe(boxes.clock)}; toolbar ${describe(boxes.toolbar)}`,
  );
  const others = Object.entries(boxes).filter(([part]) => part !== 'stockpiles');
  const spearsShown = await page.getByRole('status', { name: 'Stockpiles' }).getByText('Spears in huts', { exact: true }).isVisible();
  session.check(
    `the Stockpiles panel, with its Spears in huts row, keeps clear of the clock, the status line, the toolbar, the camera hint, and the hut's panel at ${CLIP.width}x${CLIP.height}`,
    inside(boxes.stockpiles) && others.every(([, box]) => box && disjoint(boxes.stockpiles, box)) && spearsShown,
    `${Object.entries(boxes).map(([part, box]) => `${part} ${describe(box)}`).join('; ')}; the Spears in huts row is ${spearsShown ? 'shown' : 'missing'}`,
  );
  await session.screenshot(page, `spears-${CLIP.width}x${CLIP.height}`);
  await page.keyboard.press('Escape');

  await away();
  await page.keyboard.press('KeyC');
  await session.drag(page, ...SPEARS_SPOTS.more);
  const marked = await said(page, /trees? marked for felling/);
  session.check('a Chop drag over the trees north-east of the hut marks 6 more', /^6 trees marked for felling/.test(marked), `the status line reads "${marked}"`);
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await clickHut();
  const filling = [];
  const fill = async () => {
    const read = await reads(page);
    const stop = { at: await at(page), spears: spearsOf(read), shown: (await stockpiles(page)).spears, doing: read?.rows?.Doing ?? 'no panel' };
    filling.push(stop);
    return stop.doing === SPEARS_FULL && stop;
  };
  const full = await session.runUntil(page, fill, { every: SPEARS_STEP.fill, until: SPEARS_UNTIL.full });
  await session.still(page);
  const fullRead = await reads(page);
  const fullTotals = await stockpiles(page);
  const fillCounts = filling.map((stop) => stop.spears);
  session.check(
    `at ${full?.at ?? 'no stop'} the hut's panel holds 12 spears of 12 and says it is full, with logs still on the stockpile, and the Stockpiles panel counts the 12`,
    Boolean(full) && spearsOf(fullRead) === SPEARS_LIMIT && fullRead.rows.Doing === SPEARS_FULL && fullTotals.logs > 0 && fullTotals.spears === SPEARS_LIMIT &&
      fillCounts.every((count, index) => index === 0 || count >= fillCounts[index - 1]),
    `the panel reads "${text(fullRead)}"; the Stockpiles panel reads Logs ${fullTotals.logs} and Spears in huts ${fullTotals.spears}; ` +
      filling.filter((stop, index) => index === 0 || stop.spears !== filling[index - 1].spears).map((stop) => `${stop.at} ${stop.spears}`).join(', '),
  );
  await session.screenshot(page, 'spears-full');
  await page.keyboard.press('Escape');

  const lastChops = await chopClicks(SPEARS_SPOTS.last);
  await away();
  await page.keyboard.press('KeyK');
  await page.mouse.move(SPEARS_SPOTS.shed.x, SPEARS_SPOTS.shed.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  const shedPlaced = await said(page, /^Woodshed site placed|^Cannot build/);
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  session.check(
    'three more Chop clicks and a woodshed site beside the hut take the logs left',
    lastChops.every((line) => /^1 tree marked for felling/.test(line)) && /^Woodshed site placed/.test(shedPlaced),
    `${lastChops.map((line) => `"${line}"`).join(', ')}; then "${shedPlaced}"`,
  );
  const shedUp = await session.labelGone(page, 'Woodshed site', { every: 10, until: SPEARS_UNTIL.shed });
  const look = {};
  for (const [part, when] of Object.entries(SPEARS_LOOK)) {
    await session.reach(page, when);
    const hutRead = await clickHut();
    const shedRead = await clickTitled(SPEARS_SPOTS.shedRoof, 'Woodshed');
    await page.keyboard.press('Escape');
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
    await session.screenshot(page, `spears-${part === 'day' ? 'by-day' : 'midnight'}`);
    look[part] = { at: await at(page), hut: hutRead, shed: shedRead };
  }
  session.check(
    `the full spearmaker's hut and the woodshed beside it stand in the view at ${SPEARS_LOOK.day.time} on day ${SPEARS_LOOK.day.day} and at the midnight that opens day ${SPEARS_LOOK.midnight.day}, each picked by a click on its roof`,
    shedUp !== null && Object.values(look).every(({ hut: one, shed }) => one?.title === "Spearmaker's hut" && spearsOf(one) === SPEARS_LIMIT && shed?.title === 'Woodshed'),
    `the woodshed's label was gone at ${shedUp === null ? 'no stop' : clockText(shedUp)}; ` +
      Object.values(look).map(({ at: when, hut: one, shed }) => `at ${when} the clicks opened "${one?.title ?? 'nothing'}" with ${one?.rows?.Spears ?? 'no'} spears and "${shed?.title ?? 'nothing'}"`).join('; '),
  );

  await session.finishClips(play.context, page, [{ label: 'spears-made', from: followFrom, to: followTo, ...SPEARS_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The `clothing` scenario plays a hunter's lodge and a tailor's hut on seed 7 through the page, beside the camp where
 * `scripts/clothing-year.ts` puts them: the lodge on (124, 129), the stockpile on (122, 126) to (124, 128), and the
 * tailor's hut on (126, 123). The Chop clicks mark the 8 trees nearest the camp, whose 16 logs build the two, and the
 * Quarry click the rock tile (122, 115), whose 8 stone hold the lodge's 4, so the settlers without a job have nothing
 * else to carry once both stand and take a kill's hide soon after it falls. The orders go in at 08:00 on day 1, with the
 * page paused at its first tick, from one view 36 m over the camp that shows the trees, the rock, the sites, and the
 * stockpile.
 * `scripts/aim.ts` found the spots: `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7
 * '{"wheel":-800,"turn":{"x":-200,"y":40},"target":[128.5,126.5]}'
 * '[[137,129],[138,130],[134,131],[135,134],[138,132],[139,125],[139,124],[139,130],[124,129],[126,123],[122,126],[124,128],[122,115],[127,127],[126.5,123.5,1.2],[124.5,129.5,1.0],[123,127]]'`.
 * The tailor's hut stands in the afternoon of day 1 and the lodge on the morning of day 2. The first kill falls 25 to 35
 * tiles from the camp, a settler without a job walks its hide in, and the first piece of clothing comes on day 3.
 */
const CLOTHING_SEARCH = '?seed=7';
/** Game minutes between the stops that look for a site's label to go. */
const CLOTHING_STEP = 5;
const CLOTHING_VIEW = { wheel: -800, turn: { x: -200, y: 40 }, pan: { x: -27, y: -7 } };
const CLOTHING_SPOTS = {
  trees: [{ x: 419, y: 414 }, { x: 396, y: 433 }, { x: 381, y: 360 }, { x: 318, y: 382 }, { x: 351, y: 433 }, { x: 508, y: 451 }, { x: 531, y: 452 }, { x: 394, y: 452 }],
  rock: { x: 661, y: 176 },
  stockpile: [{ x: 478, y: 182 }, { x: 445, y: 212 }],
  stockpileMiddle: { x: 461, y: 197 },
  lodge: { x: 428, y: 212 },
  lodgeRoof: [{ x: 418, y: 206 }],
  hut: { x: 532, y: 240 },
  hutRoof: [{ x: 525, y: 233 }, { x: 532, y: 240 }],
};
const CLOTHING_FINISHED = { hut: { after: { day: 1, time: '12:00' }, before: { day: 1, time: '17:30' } }, lodge: { after: { day: 1, time: '17:00' }, before: { day: 2, time: '11:00' } } };
/** The hunt, the hide's walk, and the tailor's piece each must be done by these times, or the scenario stops there. */
const CLOTHING_UNTIL = { kill: { day: 2, time: '18:00' }, hide: { day: 2, time: '19:05' }, piece: { day: 4, time: '19:05' }, stopped: { day: 5, time: '19:05' } };
const NO_HIDE = "Idle, no hide in a stockpile within 30 tiles of the tailor's hut";
const NO_HIDE_CARRIED = 'Idle, no hide carried to a stockpile yet';
/** The tailor's idle words for a lack of hides: none on a stockpile in reach, or none carried to one yet while hides lie out. */
const LACKS_HIDES = [NO_HIDE, NO_HIDE_CARRIED];
const FETCHING_HIDE = 'Walking to a stockpile for a hide';
const CARRYING_HIDE = "Carrying a hide to the tailor's hut";
const MAKING = 'Making clothing';
const TAILOR_DOING = new RegExp(`^(${[FETCHING_HIDE, CARRYING_HIDE, "Walking to the tailor's hut to make clothing", MAKING, 'Looking for a hide', NO_HIDE, "Idle, the tailor's hut is full", NO_HIDE_CARRIED].join('|')})$`);
/** What a settler without a job reads on its way to a kill's hide and on its way to the stockpile with it. */
const TO_HIDE = 'Walking to pick up a hide';
const WITH_HIDE = 'Carrying a hide to the stockpile';
/** Where the follows keep the one they follow, and how far it may stray before the view pans after it. */
const CLOTHING_AIM_AT = { x: 520, y: 290 };
const CLOTHING_RECENTRE = 140;
/** While the hide waits at the kill, the search clicks up to `clicks` tunics in view every `every` game minutes. */
const CLOTHING_SEEK = { every: 6, clicks: 12 };
/** The most pixels the carrier's ring stands from the stockpile's middle when it puts the hide down, its 9 tiles about 20 pixels each. */
const CLOTHING_AT_STOCKPILE = 60;
const CLOTHING_LOOK_EVERY = 12;
const CLOTHING_CLIPS = {
  kill: { crop: { x: 0, y: 0, width: 800, height: 490 }, width: 480, colors: 32, decimate: true },
  hide: { crop: { x: 0, y: 0, width: 800, height: 490 }, width: 480, colors: 32, decimate: true, speed: 2 },
  piece: { crop: { x: 0, y: 0, width: 800, height: 490 }, width: 480, colors: 32, decimate: true, speed: 4 },
};

SCENARIOS.clothing = async (session) => {
  const middle = { x: CLIP.width / 2, y: CLIP.height / 2 };
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, skipOf, tunicPixels, markOf, click, apart } = selectionDriver(session);
  const { lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  const describe = (box) => (box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing');
  const stockpiles = async (page) =>
    page.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { hides: Number(rows.Hides), logs: Number(rows.Logs), withJob: Number(rows['Settlers with a job']), withoutJob: Number(rows['Settlers with no job']) };
    });
  const clothingOf = (read) => Number(/^(\d+) of 8$/.exec(read?.rows?.Clothing ?? '')?.[1] ?? NaN);

  const play = await session.open(CLIP, { record: true, search: CLOTHING_SEARCH, clock: 'paused' });
  const { page } = play;
  const away = async () => {
    const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
    await page.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + 2);
  };
  const corner = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  // Drags in pieces of at most 250 pixels about the middle, so no piece starts on the toolbar or a panel.
  const panned = { x: 0, y: 0 };
  const dragBy = async (by, button) => {
    const pieces = Math.ceil(Math.hypot(by.x, by.y) / 250);
    for (let piece = 0; piece < pieces; piece++) {
      const part = { x: Math.round(by.x / pieces), y: Math.round(by.y / pieces) };
      const from = { x: middle.x - part.x / 2, y: middle.y - part.y / 2 };
      await session.drag(page, from, { x: from.x + part.x, y: from.y + part.y }, button);
      if (button === 'left') {
        panned.x += part.x;
        panned.y += part.y;
      }
    }
    await corner();
    await session.still(page);
  };
  const clickOne = async (spots, title) => {
    let read = null;
    for (const spot of spots) {
      read = await click(page, spot);
      if (read?.title === title) return read;
    }
    return read;
  };
  // Settlers who stand together make one patch of tunic, so the clicks aim at the fullest cells of 12 pixels, and pass
  // over the cells beside a click that opened another settler.
  const seek = async (shot, wanted, { clicks = 16 } = {}) => {
    const png = await session.screenshot(page, shot);
    const boxes = skipOf(await uiBoxes(page));
    const cells = new Map();
    for (const { x, y } of await tunicPixels(page, png)) {
      if (boxes.some((box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)) continue;
      const key = `${Math.floor(x / 12)},${Math.floor(y / 12)}`;
      const cell = cells.get(key) ?? { count: 0, x: 0, y: 0 };
      cells.set(key, { count: cell.count + 1, x: cell.x + x, y: cell.y + y });
    }
    const others = [];
    let tries = 0;
    for (const cell of [...cells.values()].sort((a, b) => b.count - a.count)) {
      const aim = { x: cell.x / cell.count, y: cell.y / cell.count };
      if (others.some((spot) => Math.hypot(spot.x - aim.x, spot.y - aim.y) < 20)) continue;
      if (tries++ >= clicks) break;
      const read = await click(page, aim);
      if (wanted(read)) return read;
      if (read?.rows?.Job) others.push(aim);
    }
    await page.keyboard.press('Escape');
    return null;
  };
  // Keeps the one selected near `CLOTHING_AIM_AT`, and returns where its ring stands in the pixels of the order view.
  const follow = async (label) => {
    const png = await session.screenshot(page, label);
    const ring = markOf(page, png, await uiBoxes(page)).center;
    if (!ring) return null;
    const seen = { x: ring.x - panned.x, y: ring.y - panned.y };
    if (Math.hypot(ring.x - CLOTHING_AIM_AT.x, ring.y - CLOTHING_AIM_AT.y) >= CLOTHING_RECENTRE) await dragBy({ x: CLOTHING_AIM_AT.x - ring.x, y: CLOTHING_AIM_AT.y - ring.y }, 'left');
    return seen;
  };
  // Steps the clock `every` game minutes until the selected panel's title or `Doing` changes, or for at most `minutes`.
  const runWhile = async (title, doing, minutes, every) => {
    const until = clockAt((await session.gameMinutes(page)) + minutes);
    await session.reach(page, clockAt(Math.min((await session.gameMinutes(page)) + every, clockMinutes(until))));
    const changed = async () => {
      const read = await reads(page);
      return (read?.title !== title || read.rows.Doing !== doing) && { read };
    };
    const done = await session.runUntil(page, changed, { every, until });
    await session.still(page);
    return done ? done.read : reads(page);
  };

  const orderedAt = await session.gameMinutes(page);
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.wheel(0, CLOTHING_VIEW.wheel);
  await session.still(page);
  await dragBy(CLOTHING_VIEW.turn, 'right');
  await dragBy(CLOTHING_VIEW.pan, 'left');
  panned.x = 0;
  panned.y = 0;
  const opening = await stockpiles(page);
  const hidesShown = await page.getByRole('status', { name: 'Stockpiles' }).getByText('Hides', { exact: true }).isVisible();
  session.check(
    'a new game opens with a Hides row at the top left that reads 0, and all 8 settlers without a job',
    hidesShown && opening.hides === 0 && opening.withJob === 0 && opening.withoutJob === 8,
    `at ${await at(page)} the Stockpiles panel ${hidesShown ? 'shows' : 'lacks'} a Hides row reading ${opening.hides}, ${opening.withJob} settlers with a job and ${opening.withoutJob} with none`,
  );

  const orders = [];
  await away();
  await page.keyboard.press('KeyC');
  for (const spot of CLOTHING_SPOTS.trees) {
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.up();
    orders.push(await said(page, /^1 tree marked for felling/));
    await corner();
    await said(page, /Drag over trees/);
  }
  await away();
  await page.keyboard.press('KeyM');
  await page.mouse.move(CLOTHING_SPOTS.rock.x, CLOTHING_SPOTS.rock.y);
  await page.mouse.down();
  await page.mouse.up();
  orders.push(await said(page, /^1 rock tile marked for quarrying/));
  await away();
  await page.keyboard.press('KeyP');
  await session.drag(page, ...CLOTHING_SPOTS.stockpile);
  orders.push(await said(page, /tiles? joins? the stockpile zone/));
  await away();
  await page.keyboard.press('KeyL');
  await page.mouse.move(CLOTHING_SPOTS.lodge.x, CLOTHING_SPOTS.lodge.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  orders.push(await said(page, /^Hunter's lodge site placed/));
  session.check(
    `at ${clockText(orderedAt)}, with the clock paused, a Chop click on each of the 8 trees marks one, a Quarry click marks the rock tile, a Stockpile drag adds 9 tiles, and a lodge site is placed`,
    orders.slice(0, 8).every((line) => /^1 tree marked for felling/.test(line)) &&
      /^1 rock tile marked for quarrying/.test(orders[8]) &&
      /^9 tiles join the stockpile zone/.test(orders[9]) &&
      /^Hunter's lodge site placed/.test(orders[10]),
    orders.map((line) => `"${line}"`).join(', '),
  );
  await away();
  await page.keyboard.press('KeyT');
  const tool = page.getByRole('button', { name: "Tailor's hut", exact: true, pressed: true });
  const toolPressed = await tool.count();
  const face = toolPressed === 1 ? await tool.locator('.order-tool-label').textContent() : null;
  const hint = await said(page, /tailor's hut on 2 by 2 tiles/);
  await page.mouse.move(CLOTHING_SPOTS.hut.x, CLOTHING_SPOTS.hut.y, { steps: 3 });
  const fits = await said(page, /Click to place the tailor's hut site here/);
  await page.mouse.down();
  await page.mouse.up();
  const placed = await said(page, /^Tailor's hut site placed/);
  session.check(
    "T picks the Tailor's hut tool, whose button reads Tailor, which places a tailor's hut site with a click",
    toolPressed === 1 && face === 'Tailor' && /makes clothing from hides/.test(hint) && /Click to place the tailor's hut site here/.test(fits) && /^Tailor's hut site placed/.test(placed),
    `${toolPressed ? `the tool is pressed and its button reads "${face}"` : 'no tool is pressed'}; the status line read "${hint}", then "${fits}", then "${placed}"`,
  );
  await page.keyboard.press('Escape');
  await corner();
  await session.still(page);
  const label = page.getByRole('status', { name: "Tailor's hut site" });
  const siteLabel = (await label.count()) === 1 ? (await label.innerText()).replace(/\s+/g, ' ') : null;
  session.check(
    "the tailor's hut site's label reads 0 of 8 logs, no stone, and waits for materials",
    siteLabel !== null && /Logs\s*0\/8/.test(siteLabel) && !/Stone/.test(siteLabel) && /Waiting for materials/.test(siteLabel),
    `the label reads "${siteLabel ?? 'nothing'}"`,
  );
  await session.screenshot(page, 'clothing-sites');

  const hutAt = await session.labelGone(page, "Tailor's hut site", { every: CLOTHING_STEP, until: CLOTHING_FINISHED.hut.before });
  await session.still(page);
  session.check(
    `the tailor's hut is finished on day 1 between ${CLOTHING_FINISHED.hut.after.time} and ${CLOTHING_FINISHED.hut.before.time}`,
    hutAt >= clockMinutes(CLOTHING_FINISHED.hut.after) && hutAt <= clockMinutes(CLOTHING_FINISHED.hut.before),
    `the label was gone at the stop at ${clockText(hutAt)}`,
  );
  // The tailor's first look for a hide comes on its next think tick, and its panel reads `Looking for a hide` until then.
  await session.reach(page, clockAt(hutAt + 3));
  await session.still(page);
  const hut = await clickOne(CLOTHING_SPOTS.hutRoof, "Tailor's hut");
  const name = hut?.rows?.Tailor;
  session.check(
    `at ${await at(page)} the tailor's hut's panel says what it does, names its tailor with its one place filled, reads 0 of 8 clothing, and says the tailor has no hide to fetch`,
    hut?.title === "Tailor's hut" &&
      /carries hides from the stockpiles within 30 tiles and makes 1 piece of clothing from each 2/.test(hut.note ?? '') &&
      Boolean(name) && name !== 'Nobody' && !name.includes(' and ') &&
      hut.rows.Places === '1 of 1' && hut.rows.Clothing === '0 of 8' && hut.rows.Doing === NO_HIDE,
    `the panel reads "${text(hut)}"`,
  );
  await session.screenshot(page, 'clothing-hut-no-hides');
  const hired = { totals: await stockpiles(page), news: await lines(page) };
  session.check(
    'the Stockpiles panel counts 1 settler with a job and 7 with none, and the news names the tailor',
    hired.totals.withJob === 1 && hired.totals.withoutJob === 7 && Boolean(name) && hired.news.some((line) => line.endsWith(`${name} became a tailor.`)),
    `${hired.totals.withJob} with a job and ${hired.totals.withoutJob} with none; the news reads ${hired.news.map((line) => `"${line}"`).join(', ') || 'nothing'}`,
  );
  await page.keyboard.press('Escape');
  await session.still(page);
  let tailor = await seek('clothing-tailor-aim', (read) => read?.rows?.Job === 'Tailor');
  for (let tries = 0; !tailor && tries < 8; tries++) {
    await session.reach(page, clockAt((await session.gameMinutes(page)) + 3));
    await session.still(page);
    tailor = await seek('clothing-tailor-aim', (read) => read?.rows?.Job === 'Tailor');
  }
  session.check(
    `at ${await at(page)} the tailor's panel reads its job, Tailor, and what a tailor does`,
    tailor?.rows?.Job === 'Tailor' && tailor.title === name && TAILOR_DOING.test(tailor.rows.Doing ?? ''),
    `the panel reads "${text(tailor)}"`,
  );
  await session.screenshot(page, 'clothing-tailor-panel');
  await page.keyboard.press('Escape');

  const lodgeAt = await session.labelGone(page, "Hunter's lodge site", { every: CLOTHING_STEP, until: CLOTHING_FINISHED.lodge.before });
  await session.still(page);
  const lodge = await clickOne(CLOTHING_SPOTS.lodgeRoof, "Hunter's lodge");
  const hunters = (lodge?.rows?.Hunters ?? '').split(' and ').filter(Boolean);
  session.check(
    `the lodge is finished between day ${CLOTHING_FINISHED.lodge.after.day} ${CLOTHING_FINISHED.lodge.after.time} and day ${CLOTHING_FINISHED.lodge.before.day} ${CLOTHING_FINISHED.lodge.before.time}, and its panel names two hunters`,
    lodgeAt >= clockMinutes(CLOTHING_FINISHED.lodge.after) && lodgeAt <= clockMinutes(CLOTHING_FINISHED.lodge.before) && hunters.length === 2,
    `the label was gone at the stop at ${clockText(lodgeAt)}; the panel reads "${text(lodge)}"`,
  );
  await page.keyboard.press('Escape');
  await session.still(page);

  let hunter = await seek('clothing-hunter-aim', (read) => read?.rows?.Job === 'Hunter');
  for (let tries = 0; !hunter && tries < 6; tries++) {
    await session.reach(page, clockAt((await session.gameMinutes(page)) + 3));
    await session.still(page);
    hunter = await seek('clothing-hunter-aim', (read) => read?.rows?.Job === 'Hunter');
  }
  const hunterName = hunter?.title;
  const hunt = [];
  let read = hunter;
  let kill = null;
  let aimFrom = null;
  for (let stop = 0; read && read.title === hunterName && (await session.gameMinutes(page)) < clockMinutes(CLOTHING_UNTIL.kill); stop++) {
    const seen = await follow(`clothing-hunt-${String(stop).padStart(2, '0')}`);
    if (read.rows.Doing === 'Aiming at a deer' && hunt.at(-1)?.doing !== 'Aiming at a deer') aimFrom = play.since();
    hunt.push({ at: await at(page), doing: read.rows.Doing, seen });
    if (/^Carrying food to/.test(read.rows.Doing) && hunt.some((step) => step.doing === 'Walking to a kill to pick up food')) {
      kill = { at: await at(page), seen, png: await session.screenshot(page, 'clothing-kill'), to: play.since() };
      break;
    }
    read = await runWhile(hunterName, read.rows.Doing, CLOTHING_LOOK_EVERY, 2);
  }
  session.check(
    `${hunterName ?? 'a hunter'} hunts and kills a deer, walks to the kill, and picks its food up there`,
    kill !== null,
    hunt.map((step) => `${step.at} "${step.doing}"`).join(', ') || `no hunter found; the panel read "${text(hunter)}"`,
  );
  await page.keyboard.press('Escape');
  await dragBy({ x: -panned.x, y: -panned.y }, 'left');

  // The hide lies on the tile beside the kill, often under the trees. The settlers without a job wait near the camp, on
  // open ground, and one of them sets out for it: the search looks for it there, and the follow takes it to the hide and back.
  let carrier = null;
  const waited = [];
  for (let look = 0; kill && !carrier && (await session.gameMinutes(page)) < clockMinutes(CLOTHING_UNTIL.hide); look++) {
    carrier = await seek(`clothing-carrier-aim-${String(look).padStart(2, '0')}`, (seen) => seen?.rows?.Doing === TO_HIDE || seen?.rows?.Doing === WITH_HIDE, {
      clicks: CLOTHING_SEEK.clicks,
    });
    if (carrier) break;
    waited.push(await at(page));
    await session.reach(page, clockAt((await session.gameMinutes(page)) + CLOTHING_SEEK.every));
    await session.still(page);
  }
  const carrierName = carrier?.title;
  const hideFrom = play.since();
  const walk = [];
  read = carrier;
  let delivered = null;
  for (let stop = 0; read && read.title === carrierName && (await session.gameMinutes(page)) < clockMinutes(CLOTHING_UNTIL.hide); stop++) {
    const seen = await follow(`clothing-hide-${String(stop).padStart(2, '0')}`);
    const step = { at: await at(page), doing: read.rows.Doing, carries: read.rows.Carries, hides: (await stockpiles(page)).hides, seen };
    walk.push(step);
    if (walk.some((before) => before.doing === WITH_HIDE) && step.doing !== WITH_HIDE) {
      delivered = step;
      break;
    }
    read = await runWhile(carrierName, read.rows.Doing, CLOTHING_LOOK_EVERY, 2);
  }
  const hideTo = play.since();
  session.check(
    `after the kill a settler without a job, ${carrierName ?? 'nobody'}, walks out to a kill's hide and carries 1 hide to the stockpile`,
    carrier?.rows?.Job === 'None' &&
      walk.some((step) => step.doing === WITH_HIDE) &&
      walk.filter((step) => step.doing === WITH_HIDE).every((step) => step.carries === '1 hide') &&
      delivered?.carries === 'Nothing',
    `${waited.length ? `looked at the kill at ${waited.join(', ')}; ` : ''}${walk.map((step) => `${step.at} "${step.doing}" carries ${step.carries}`).join(', ') || `no carrier; the kill was at ${kill?.at ?? 'no kill'}`}`,
  );
  const lastCarry = walk.findLast((step) => step.doing === WITH_HIDE);
  const fromPile = delivered?.seen ? Math.round(Math.hypot(delivered.seen.x - CLOTHING_SPOTS.stockpileMiddle.x, delivered.seen.y - CLOTHING_SPOTS.stockpileMiddle.y)) : null;
  session.check(
    `${carrierName ?? 'the carrier'} puts the hide down on the stockpile, and the Hides total at the top left goes up by 1`,
    fromPile !== null && fromPile <= CLOTHING_AT_STOCKPILE && Boolean(lastCarry) && delivered.hides === lastCarry.hides + 1,
    `at ${delivered?.at ?? 'no delivery'} its ring is ${fromPile ?? 'not found'} px from the stockpile's middle, needs at most ${CLOTHING_AT_STOCKPILE}; Hides read ${lastCarry?.hides ?? 'nothing'} while it carried and ${delivered?.hides ?? 'nothing'} after`,
  );
  await page.keyboard.press('Escape');
  await dragBy({ x: -panned.x, y: -panned.y }, 'left');

  // With the hut's panel open, the follow reads its tailor through two hides and one piece of clothing.
  const hutRead = await clickOne(CLOTHING_SPOTS.hutRoof, "Tailor's hut");
  const pieceFrom = play.since();
  const work = [];
  read = hutRead;
  for (let stop = 0; read && read.title === "Tailor's hut" && (await session.gameMinutes(page)) < clockMinutes(CLOTHING_UNTIL.piece); stop++) {
    await session.screenshot(page, `clothing-tailor-${String(stop).padStart(2, '0')}`);
    work.push({ at: await at(page), doing: read.rows.Doing, clothing: clothingOf(read), hides: (await stockpiles(page)).hides });
    if (clothingOf(read) >= 1) break;
    const walking = read.rows.Doing === FETCHING_HIDE || read.rows.Doing === CARRYING_HIDE;
    read = await runWhile("Tailor's hut", read.rows.Doing, walking ? CLOTHING_LOOK_EVERY : 240, walking ? 1 : 5);
  }
  const pieceTo = play.since();
  const carries = work.filter((step, index) => step.doing === CARRYING_HIDE && work[index - 1]?.doing !== CARRYING_HIDE).length;
  const madeAt = work.findIndex((step) => step.clothing >= 1);
  const making = work.findIndex((step) => step.doing === MAKING);
  session.check(
    `with the tailor's hut's panel open, ${name ?? 'the tailor'} walks to the stockpile and carries hides to the hut one at a time, at least twice, makes clothing, and the panel reads 1 of 8 clothing`,
    work.every((step) => TAILOR_DOING.test(step.doing ?? '') || /^Walking to the camp|^Resting at the camp/.test(step.doing ?? '')) &&
      carries >= 2 &&
      making >= 0 &&
      madeAt > making &&
      work[madeAt].clothing === 1,
    work.map((step) => `${step.at} "${step.doing}" clothing ${step.clothing}, hides ${step.hides}`).join(', ') || `no stop; the panel read "${text(hutRead)}"`,
  );

  read = work.at(-1)?.clothing >= 1 ? await reads(page) : null;
  for (let stop = 0; read && read.title === "Tailor's hut" && !LACKS_HIDES.includes(read.rows.Doing) && (await session.gameMinutes(page)) < clockMinutes(CLOTHING_UNTIL.stopped); stop++) {
    read = await runWhile("Tailor's hut", read.rows.Doing, 240, 5);
  }
  const stopped = await reads(page);
  session.check(
    `at ${await at(page)}, after its first piece, which the tailor puts on before it looks for hides again, the tailor's hut's panel says its tailor has stopped for lack of hides and holds no clothing`,
    stopped?.title === "Tailor's hut" && stopped.rows.Tailor === name && LACKS_HIDES.includes(stopped.rows.Doing) && clothingOf(stopped) === 0,
    `the panel reads "${text(stopped)}"`,
  );
  await session.screenshot(page, 'clothing-hut-stopped');
  const hutPanel = apart(await uiBoxes(page));
  session.check("at 960x540 the tailor's hut's panel keeps clear of every other panel on the page", hutPanel.ok, hutPanel.detail);
  const whole = await page.getByRole('region', { name: 'Selection' }).evaluate((node) => ({ shown: node.clientHeight, holds: node.scrollHeight }));
  session.check("at 960x540 the tailor's hut's panel shows every one of its rows", whole.holds <= whole.shown, `the panel is ${whole.shown} px tall and its rows take ${whole.holds} px`);

  await page.keyboard.press('Escape');
  await away();
  await page.keyboard.press('KeyP');
  await said(page, /Drag over open ground/);
  await corner();
  await session.still(page);
  const toolbar = page.getByRole('toolbar', { name: 'Orders' });
  const boxes = {
    stockpiles: await page.getByRole('status', { name: 'Stockpiles' }).boundingBox(),
    clock: await page.getByRole('region', { name: 'Clock' }).boundingBox(),
    status: await page.getByRole('status', { name: 'Order' }).boundingBox(),
    toolbar: await toolbar.boundingBox(),
    hint: await page.getByRole('complementary', { name: 'Camera controls' }).boundingBox(),
  };
  const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= CLIP.width && box.y + box.height <= CLIP.height;
  const tools = await toolbar.getByRole('button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { name: node.getAttribute('aria-label'), box: { x, y, width, height } };
    }),
  );
  const toolsApart = tools.every(({ box }, index) => tools.every((other, place) => place === index || disjoint(box, other.box)));
  session.check(
    `the toolbar holds its ${TOOLBAR_TOOLS.length} tools, the Tailor's hut among them, each inside the page and clear of the others, of the clock, and of the camera hint, at ${CLIP.width}x${CLIP.height}`,
    tools.map((one) => one.name).join() === TOOLBAR_TOOLS.join() && tools.every(({ box }) => inside(box) && disjoint(box, boxes.clock) && disjoint(box, boxes.hint)) && toolsApart,
    `toolbar ${describe(boxes.toolbar)}; ${tools.map(({ name: one, box }) => `${one} ${describe(box)}`).join('; ')}; clock ${describe(boxes.clock)}; camera hint ${describe(boxes.hint)}`,
  );
  const others = Object.entries(boxes).filter(([part]) => part !== 'stockpiles');
  session.check(
    `the Stockpiles panel, with its Hides row, keeps clear of the clock, the status line, the toolbar, and the camera hint at ${CLIP.width}x${CLIP.height}`,
    inside(boxes.stockpiles) && others.every(([, box]) => box && disjoint(boxes.stockpiles, box)) && hidesShown,
    Object.entries(boxes).map(([part, box]) => `${part} ${describe(box)}`).join('; '),
  );
  await session.screenshot(page, `clothing-${CLIP.width}x${CLIP.height}`);
  await page.keyboard.press('Escape');

  const cuts = [];
  if (kill && aimFrom !== null) cuts.push({ label: 'clothing-kill', from: aimFrom, to: kill.to, ...CLOTHING_CLIPS.kill });
  if (delivered) cuts.push({ label: 'clothing-hide', from: hideFrom, to: hideTo, ...CLOTHING_CLIPS.hide });
  if (madeAt >= 0) cuts.push({ label: 'clothing-piece', from: pieceFrom, to: pieceTo, ...CLOTHING_CLIPS.piece });
  if (cuts.length > 0) await session.finishClips(play.context, page, cuts);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The cold scenario. On seed 7, fed by `FED` so that the settlers live to winter, the player gives every order at
 * 08:00 on day 1, with the page paused at its first tick, from `COLD_ORDER_VIEW`: a Chop drag over 35 trees east of the camp, a Quarry drag over 2 rock tiles
 * north of it, a stockpile of 9 tiles, a woodshed on (126, 123), and houses on (121, 122) and (121, 127). That is 70
 * logs for the shed's 6, the houses' 24, and 40 to split, and 16 stone for the houses' 12. Then the wheel brings the
 * camera in to the near view, which looks at the same point, so the two houses and the camp's fire stand in one view.
 * In `src/sim` runs of this layout with the orders at 08:13 to 08:19, the second house stood by 15:31 on day 3, households 1 and 2 moved in, both houses
 * held 6 firewood and the camp 12 at 17:00 on day 10, the 4 settlers of households 3 and 4 had their first cold night
 * at 17:25 to 17:48, and they froze at 17:25 to 17:54 on day 12. Every pixel comes from `scripts/aim.ts`:
 * `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7 '{"wheel":-450,"turn":{"x":0,"y":0},"target":[124,125]}' '[[137,118],[147,135],[121,114],[122,115],[130,126],[132,128],[126,123],[121,122],[121,127]]'`
 * for the orders, and the same with `{"wheel":-1000,"turn":{"x":0,"y":0},"target":[123.99,125.04]}`, the look-at point
 * the order view's whole-pixel pan reaches, for the near view.
 */
const COLD_SEARCH = `?seed=7&${FED.slice(1)}`;
const COLD_ORDER_VIEW = { wheel: -450, turn: { x: 0, y: 0 }, pan: { x: 20, y: 31 } };
/** Wheel pixels from the order view's 61 m in to the near view of 27 m, toward the same look-at point. */
const COLD_CLOSER = -550;
/**
 * The drag that then moves the near view's look-at point to (127, 123), so the first house's roof and its fire's
 * sign stand west of the winter readiness panel, which from the first day of autumn covers the page from x 464 to 792
 * and from y 108 to 234 at 960 by 540. Before the panel the near view looked at (123.99, 125.04), and the sign box
 * of the first house lay under it. `scripts/aim.ts` puts the near view's pan at (46, 71) before and (-43, 73) after,
 * in the pixels of a drag at the settled near zoom, so the drag is (-89, 2) once the wheel's zoom has eased in. A drag
 * while it eases moves the view by the distance of that moment:
 * `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7 '{"wheel":-1000,"turn":{"x":0,"y":0},"target":[127,123]}' '[[121,122],[122,123,3],[121,127],[122,128,3],[126,123],[127,124],[127,127]]'`
 */
const COLD_NEAR_PAN = { from: { x: 480, y: 270 }, to: { x: 391, y: 272 } };
const COLD_ORDERS = {
  chop: [{ x: 640, y: 292 }, { x: 697, y: 454 }],
  quarry: [{ x: 512, y: 201 }, { x: 516, y: 211 }],
  stockpile: [{ x: 534, y: 310 }, { x: 544, y: 331 }],
  shed: { x: 511, y: 274 },
  houses: [{ x: 472, y: 246 }, { x: 443, y: 270 }],
};
/**
 * Spots of the near view after `COLD_NEAR_PAN`, each the spot of the view before it moved by the shift `scripts/aim.ts`
 * gives for the tile or roof point under it. Each house has the points a click may select it at, its roof and the tile in its middle, the
 * box over its roof where its fire's sign stands, and the box of the whole house, whose thatch in the winter morning
 * reads as tunic yellow, so the search for a settler passes over it. The camp has the points around its fire, which a
 * settler in the ring can take a click from.
 */
const COLD_SPOTS = {
  houses: [
    { clicks: [{ x: 370, y: 167 }, { x: 379, y: 206 }], sign: { x: 342, y: 106, width: 50, height: 55 }, body: { x: 325, y: 133, width: 95, height: 100 } },
    { clicks: [{ x: 280, y: 216 }, { x: 298, y: 258 }], sign: { x: 250, y: 153, width: 50, height: 55 }, body: { x: 230, y: 172, width: 110, height: 120 } },
  ],
  camp: [{ x: 427, y: 339 }, { x: 419, y: 341 }, { x: 435, y: 341 }, { x: 427, y: 347 }],
  shed: [{ x: 467, y: 230 }, { x: 462, y: 251 }],
};
const COLD_STOPS = {
  built: { day: 4, time: '12:00' },
  before: { day: 10, time: '17:00' },
  after: { day: 10, time: '18:30' },
  morning: [{ day: 11, time: '08:00' }, { day: 11, time: '09:00' }, { day: 11, time: '10:00' }],
  secondBefore: { day: 11, time: '17:00' },
  secondAfter: { day: 11, time: '18:30' },
  lastBefore: { day: 12, time: '17:00' },
  last: { day: 12, time: '18:30' },
};
/** From each `before` stop to its `after` stop the clock steps this many game minutes at a time, and the news is read at each stop. */
const COLD_LISTEN_STEP = 2;
/** The firewood a house's fire and the camp's fire burn on a winter night. */
const COLD_BURNS = { house: 2, camp: 4 };
/** The fewest flame pixels in a box when its fire burns, and the most when it does not. */
const COLD_FLAME = { least: 40, most: 5 };
/** The clip keeps the clock, the Stockpiles panel, the houses, the camp, and the news at the bottom right. */
const COLD_CLIP = { crop: { x: 0, y: 0, width: 960, height: 490 }, width: 640, colors: 48, decimate: true };

SCENARIOS.cold = async (session) => {
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, skipOf, tunicPixels, click } = selectionDriver(session);
  const { lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  // From the night of day 7 the strays kill the settlers at the camp, whose cold nights of winter the checks count.
  const play = await session.open(CLIP, { record: true, search: `${COLD_SEARCH}&${NO_STRAYS}`, clock: 'paused' });
  const { page } = play;
  const away = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const stockpiles = async () =>
    page.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = Number(name.nextElementSibling?.textContent.trim());
      return rows;
    });
  const firewoodOf = (read, limit) => Number(new RegExp(`^(\\d+) of ${limit}$`).exec(read?.rows?.Firewood ?? '')?.[1] ?? NaN);
  const namesIn = (list) => list.split(/, | and /).map((name) => name.replace(/ \(died\)$/, ''));
  const selectOne = async (spots, title) => {
    let read = null;
    for (const spot of spots) {
      read = await click(page, spot);
      if (read?.title === title) break;
    }
    await page.keyboard.press('Escape');
    await away();
    await session.still(page);
    return read;
  };
  /** Reads every panel the checks compare, from one paused frame, after a screenshot with nothing selected. */
  const readStop = async (label, shed = false) => {
    const png = await session.screenshot(page, label);
    const totals = await stockpiles();
    const houses = [];
    for (const house of COLD_SPOTS.houses) {
      const read = await selectOne(house.clicks, 'House');
      const household = /^(\S+) and (\S+)(?:, (\d+) child(?:ren)?)?(?:, (\d+) died)?$/.exec(read?.rows?.Household ?? '');
      houses.push({
        read,
        firewood: firewoodOf(read, 6),
        names: household ? [household[1], household[2]] : [],
        children: household ? Number(household[3] ?? 0) : null,
        died: household ? Number(household[4] ?? 0) : null,
        flame: pixelsIn(png, CLIP.width, house.sign, FLAME).count,
      });
    }
    const camp = await selectOne(COLD_SPOTS.camp, 'Camp');
    const woodshed = shed ? await selectOne(COLD_SPOTS.shed, 'Woodshed') : null;
    return {
      at: await at(page),
      totals,
      houses,
      camp: { read: camp, firewood: firewoodOf(camp, 12) },
      shed: woodshed ? { read: woodshed, firewood: firewoodOf(woodshed, 40) } : null,
    };
  };
  const heard = new Set();
  const listen = async () => {
    for (const line of await lines(page)) heard.add(line);
  };
  /** Steps the clock to `stop`, reading the news at every stop on the way. */
  const watchDusk = async (stop) => {
    await session.runUntil(page, async () => {
      await listen();
      return false;
    }, { every: COLD_LISTEN_STEP, until: stop });
    await listen();
  };
  // A line of the news takes a new text as each settler joins it, so the names are those of every text it took.
  const told = (day, verb) => [
    ...new Set(
      [...heard].flatMap((line) => {
        const read = new RegExp(`^Day ${day}, \\d\\d:\\d\\d\\. (.+) ${verb}\\.$`).exec(line);
        return read ? namesIn(read[1]) : [];
      }),
    ),
  ];
  const houseText = (stop) => stop.houses.map((house, index) => `house ${index + 1} "${text(house.read)}"`).join('; ');

  await takeForageView(session, page, COLD_ORDER_VIEW);
  const orderedAt = await at(page);
  const given = [];
  for (const [key, tool, pattern, spots] of [
    ['KeyC', 'Chop', /^35 trees marked for felling/, COLD_ORDERS.chop],
    ['KeyM', 'Quarry', /^2 rock tiles marked for quarrying/, COLD_ORDERS.quarry],
    ['KeyP', 'Stockpile', /^9 tiles join the stockpile zone/, COLD_ORDERS.stockpile],
  ]) {
    await page.keyboard.press(key);
    await session.drag(page, ...spots);
    given.push({ tool, pattern, line: await said(page, pattern) });
    await page.keyboard.press('Escape');
  }
  for (const [key, tool, pattern, spot] of [
    ['KeyK', 'Woodshed', /^Woodshed site placed/, COLD_ORDERS.shed],
    ['KeyH', 'House', /^House site placed/, COLD_ORDERS.houses[0]],
    ['KeyH', 'House', /^House site placed/, COLD_ORDERS.houses[1]],
  ]) {
    await page.keyboard.press(key);
    await page.mouse.move(spot.x, spot.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.up();
    given.push({ tool, pattern, line: await said(page, pattern) });
    await page.keyboard.press('Escape');
    await away();
  }
  const sites = { sheds: await page.getByRole('status', { name: 'Woodshed site' }).count(), houses: await page.getByRole('status', { name: 'House site' }).count() };
  session.check(
    `at ${orderedAt} the orders mark 35 trees, 2 rock tiles, and 9 stockpile tiles, and place a woodshed site and two house sites`,
    given.every(({ pattern, line }) => pattern.test(line)) && sites.sheds === 1 && sites.houses === 2 && (await at(page)) === orderedAt,
    `${given.map(({ tool, line }) => `${tool}: "${line}"`).join(', ')}; ${sites.sheds} woodshed and ${sites.houses} house site labels at ${await at(page)}`,
  );
  await session.screenshot(page, 'cold-orders');
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, COLD_CLOSER);
  await away();
  await session.still(page);
  await session.drag(page, COLD_NEAR_PAN.from, COLD_NEAR_PAN.to);
  await away();
  await session.still(page);
  await session.screenshot(page, 'cold-view');

  await session.reach(page, COLD_STOPS.built);
  await session.still(page);
  const built = await readStop('cold-built');
  const siteLabels = await page.getByRole('status', { name: /site$/ }).count();
  session.check(
    `at ${built.at} both houses are finished and households 1 and 2, ${HUNGER_NAMES.slice(0, 2).join(' and ')} and ${HUNGER_NAMES.slice(2, 4).join(' and ')}, have moved in, one in each`,
    siteLabels === 0 && built.houses.map((house) => house.names.join(' and ')).join() === [HUNGER_NAMES.slice(0, 2), HUNGER_NAMES.slice(2, 4)].map((couple) => couple.join(' and ')).join() && built.houses.every((house) => house.died === 0),
    `${siteLabels} site labels; ${houseText(built)}`,
  );
  const housed = built.houses.flatMap((house) => house.names);
  const atCamp = HUNGER_NAMES.filter((name) => !housed.includes(name));
  session.check(
    'the house panels name 4 of the 8 settlers of seed 7, so the other 4 sleep at the camp',
    housed.length === 4 && new Set(housed).size === 4 && housed.every((name) => HUNGER_NAMES.includes(name)) && atCamp.length === 4,
    `in houses: ${housed.join(', ') || 'nobody'}; at the camp: ${atCamp.join(', ')}`,
  );

  await session.reach(page, COLD_STOPS.before);
  await session.still(page);
  const clipFrom = play.since();
  const before = await readStop('cold-before-dusk', true);
  session.check(
    `at ${before.at}, before the first winter dusk, each house holds 6 firewood and Firewood in homes is the sum of the two house panels`,
    before.houses.every((house) => house.firewood === 6) && before.totals['Firewood in homes'] === before.houses[0].firewood + before.houses[1].firewood,
    `Firewood in homes ${before.totals['Firewood in homes']}; ${houseText(before)}`,
  );
  session.check(
    `at ${before.at} Firewood in stores is the shed's firewood and the camp's, and the camp holds at least the ${COLD_BURNS.camp} its fire burns`,
    before.totals['Firewood in stores'] === before.shed.firewood + before.camp.firewood && before.camp.firewood >= COLD_BURNS.camp,
    `Firewood in stores ${before.totals['Firewood in stores']}; the shed's panel reads "${text(before.shed.read)}"; the camp's "${text(before.camp.read)}"`,
  );
  await listen();
  await watchDusk(COLD_STOPS.after);
  await session.still(page);
  const after = await readStop('cold-after-dusk');
  const clipTo = play.since();
  session.check(
    `at ${after.at}, after the first winter dusk, each house's fire has burnt ${COLD_BURNS.house} firewood and Firewood in homes reads ${2 * COLD_BURNS.house} less`,
    after.houses.every((house, index) => house.firewood === before.houses[index].firewood - COLD_BURNS.house) &&
      after.totals['Firewood in homes'] === before.totals['Firewood in homes'] - 2 * COLD_BURNS.house,
    `Firewood in homes ${before.totals['Firewood in homes']} at ${before.at} and ${after.totals['Firewood in homes']} at ${after.at}; ` +
      `house firewood ${before.houses.map((house) => house.firewood).join(' and ')}, then ${after.houses.map((house) => house.firewood).join(' and ')}`,
  );
  session.check(
    `at ${after.at} the camp's fire has burnt ${COLD_BURNS.camp} firewood`,
    after.camp.firewood === before.camp.firewood - COLD_BURNS.camp,
    `the camp's panel read "${text(before.camp.read)}" at ${before.at} and reads "${text(after.camp.read)}" at ${after.at}`,
  );
  session.check(
    `at ${after.at} a flame stands over the roof of each house, and none did at ${before.at}`,
    after.houses.every((house) => house.flame >= COLD_FLAME.least) && before.houses.every((house) => house.flame <= COLD_FLAME.most),
    after.houses.map((house, index) => `house ${index + 1} ${before.houses[index].flame} then ${house.flame} flame pixels`).join(', ') +
      `, needs at most ${COLD_FLAME.most} before and at least ${COLD_FLAME.least} after`,
  );
  const firstCold = told(10, 'had a cold night');
  session.check(
    'the news of the first winter dusk names the 4 settlers at the camp as having had a cold night, and none of the 4 in houses',
    firstCold.length === 4 && atCamp.every((name) => firstCold.includes(name)) && !housed.some((name) => firstCold.includes(name)),
    `heard ${[...heard].map((line) => `"${line}"`).join(', ') || 'nothing'}`,
  );

  let cold = null;
  const opened = [];
  for (const stop of COLD_STOPS.morning) {
    await session.reach(page, stop);
    await session.still(page);
    const png = await session.screenshot(page, `cold-aim-${stop.time.replace(':', '')}`);
    const boxes = [...skipOf(await uiBoxes(page)), ...COLD_SPOTS.houses.map((house) => house.body)];
    const cells = new Map();
    for (const { x, y } of await tunicPixels(page, png)) {
      if (boxes.some((box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)) continue;
      const key = `${Math.floor(x / 12)},${Math.floor(y / 12)}`;
      const cell = cells.get(key) ?? { count: 0, x: 0, y: 0 };
      cells.set(key, { count: cell.count + 1, x: cell.x + x, y: cell.y + y });
    }
    for (const cell of [...cells.values()].sort((a, b) => b.count - a.count).slice(0, 16)) {
      const read = await click(page, { x: cell.x / cell.count, y: cell.y / cell.count });
      opened.push(`${stop.time} ${read?.title ?? 'nothing'}${settlerPanel(read) ? ` (${read.rows.Home}, cold nights ${read.rows['Cold nights']})` : ''}`);
      if (settlerPanel(read) && read.rows.Home === 'None, sleeps at the camp') {
        cold = { read, at: await at(page) };
        break;
      }
    }
    if (cold) break;
    await page.keyboard.press('Escape');
  }
  session.check(
    `${cold ? `at ${cold.at} ` : ''}a settler of the camp, selected by a click after the first winter night, reads 1 cold night and cold`,
    cold?.read.rows['Cold nights'] === '1, cold' && atCamp.includes(cold.read.title),
    `${cold ? `the panel reads "${text(cold.read)}"` : 'no click selected a settler of the camp'}; the clicks opened ${opened.join(', ')}`,
  );
  await session.screenshot(page, 'cold-settler-panel');
  await page.keyboard.press('Escape');
  await away();

  await session.reach(page, COLD_STOPS.secondBefore);
  await listen();
  await watchDusk(COLD_STOPS.secondAfter);
  const secondCold = told(11, 'had a cold night');
  session.check(
    'the news of the second winter dusk names the same 4 settlers at the camp, and none in houses',
    secondCold.length === 4 && atCamp.every((name) => secondCold.includes(name)) && !housed.some((name) => secondCold.includes(name)),
    `heard ${[...heard].filter((line) => line.startsWith('Day 11,')).map((line) => `"${line}"`).join(', ') || 'nothing on day 11'}`,
  );

  await session.reach(page, COLD_STOPS.lastBefore);
  await listen();
  await watchDusk(COLD_STOPS.last);
  await session.still(page);
  const last = await readStop('cold-last-dusk');
  const froze = told(12, 'froze');
  session.check(
    'at the dusk of day 12, their third cold night in a row, the news says the 4 settlers at the camp froze, and nobody in a house',
    froze.length === 4 && atCamp.every((name) => froze.includes(name)) && !housed.some((name) => froze.includes(name)) && told(12, 'had a cold night').length === 0,
    `heard ${[...heard].filter((line) => line.startsWith('Day 12,')).map((line) => `"${line}"`).join(', ') || 'nothing on day 12'}`,
  );
  session.check(
    `at ${last.at} the Stockpiles panel counts 4 living settlers, and the house panels name their households with nobody dead`,
    last.totals['Settlers with a job'] + last.totals['Settlers with no job'] === 4 &&
      last.houses.every((house, index) => house.died === 0 && house.names.join() === built.houses[index].names.join()),
    `${last.totals['Settlers with a job']} with a job and ${last.totals['Settlers with no job']} with none; ${houseText(last)}`,
  );

  await session.finishClips(play.context, page, [{ label: 'cold-winter-dusk', from: clipFrom, to: clipTo, ...COLD_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The wearing scenario. On seed 7, fed by `FED`, the player gives the orders of the cold scenario at 08:00 on day 1,
 * with the page paused at its first tick, from `COLD_ORDER_VIEW`, with a tailor's hut on (121, 122) and a hunter's lodge on (121, 127) where that scenario
 * places its two houses, and no house: the Chop drag, the Quarry drag, the stockpile, and the woodshed. That is 70 logs
 * for the shed's 6, the hut's 8, the lodge's 8, and the camp's firewood, and 16 stone for the lodge's 4. In `src/sim`
 * runs of this layout with the orders at 08:13 to 08:19, the tailor put the first piece on at its own door on day 3,
 * a settler walked from the camp for the second on day 3 to 5, 4 or 5 settlers wore clothing at the dusk of day 10,
 * the camp held 12 firewood at each winter dusk, and the settlers without clothing had a cold night there while those
 * with clothing were warm by the camp's fire. The near view is the cold scenario's, which keeps the hut, the camp, and
 * its fire in view. The hut's pixels come from `scripts/aim.ts` with the near view of `COLD_SPOTS`:
 * `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7 '{"wheel":-1000,"turn":{"x":0,"y":0},"target":[123.99,125.04]}' '[[121,122],[122,122],[122,123]]'`.
 */
const WEAR_SEARCH = COLD_SEARCH;
const WEAR_ORDERS = { ...COLD_ORDERS, tailor: COLD_ORDERS.houses[0], lodge: COLD_ORDERS.houses[1] };
const WEAR_SPOTS = { hut: [{ x: 470, y: 238 }, { x: 463, y: 217 }, { x: 482, y: 228 }], camp: [{ x: 527, y: 350 }, { x: 519, y: 352 }, { x: 535, y: 352 }, { x: 527, y: 358 }] };
const WEAR_STOPS = {
  watch: { day: 2, time: '12:00' },
  lastWatch: { day: 7, time: '12:00' },
  noon: { day: 10, time: '12:00' },
  before: { day: 10, time: '17:00' },
  after: { day: 10, time: '18:30' },
  morning: [{ day: 11, time: '07:00' }, { day: 11, time: '07:30' }, { day: 11, time: '08:00' }, { day: 11, time: '09:00' }],
};
/** Game minutes between two reads of a settler whose walk the dusk cut short, while it rests at the camp. */
const WEAR_NIGHT_STEP = 30;
const WEAR_NIGHT = /^(Walking to the camp|Resting at the camp)$/;
/** Game minutes between two reads of a settler that walks to the hut, so a walk from the camp shows at several stops. */
const WEAR_STEP = 2;
/** The longest a walk from the camp to the hut and the piece put on there may take, in game minutes. */
const WEAR_WALK_MINUTES = 90;
/** Wall seconds of the recording kept before the walk is found and after the piece is put on. */
const WEAR_MARGIN = 2;
const WEAR_WALK = "Walking to the tailor's hut for clothing";
/** A settler's `Cold nights` row ends in these words while it wears clothing. */
const WEAR_WORN = ', clothed';
/** The clips keep the clock, the Stockpiles panel, the hut, the camp, the selection panel, and the news. */
const WEAR_CLIPS = {
  fetch: { crop: { x: 0, y: 0, width: 960, height: 490 }, width: 560, colors: 32, decimate: true },
  dusk: { crop: { x: 0, y: 0, width: 960, height: 490 }, width: 640, colors: 48, decimate: true },
};

SCENARIOS.wearing = async (session) => {
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, skipOf, tunicPixels, click } = selectionDriver(session);
  const { lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const play = await session.open(CLIP, { record: true, search: WEAR_SEARCH, clock: 'paused' });
  const { page } = play;
  const away = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const wears = (read) => (read?.rows?.['Cold nights'] ?? '').endsWith(WEAR_WORN);
  const nightsOf = (read) => (read?.rows?.['Cold nights'] ?? '').replace(WEAR_WORN, '');
  const clothingOf = (read) => Number(/^(\d+) of 8$/.exec(read?.rows?.Clothing ?? '')?.[1] ?? NaN);
  const firewoodOf = (read) => Number(/^(\d+) of 12$/.exec(read?.rows?.Firewood ?? '')?.[1] ?? NaN);
  const namesIn = (list) => list.split(/, | and /).map((name) => name.replace(/ \(died\)$/, ''));
  const selectOne = async (spots, title) => {
    let read = null;
    for (const spot of spots) {
      read = await click(page, spot);
      if (read?.title === title) return read;
    }
    return read;
  };
  const deselect = async () => {
    await page.keyboard.press('Escape');
    await away();
    await session.still(page);
  };
  /** Settlers who stand together make one patch of tunic, so the clicks aim at the fullest cells of 12 pixels, and each settler found keeps the point that selected it. */
  const settlersIn = async (shot, wanted = () => false, most = 16) => {
    const png = await session.screenshot(page, shot);
    const boxes = skipOf(await uiBoxes(page));
    const cells = new Map();
    for (const { x, y } of await tunicPixels(page, png)) {
      if (boxes.some((box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)) continue;
      const key = `${Math.floor(x / 12)},${Math.floor(y / 12)}`;
      const cell = cells.get(key) ?? { count: 0, x: 0, y: 0 };
      cells.set(key, { count: cell.count + 1, x: cell.x + x, y: cell.y + y });
    }
    const found = new Map();
    for (const cell of [...cells.values()].sort((a, b) => b.count - a.count).slice(0, most)) {
      const spot = { x: Math.round(cell.x / cell.count), y: Math.round(cell.y / cell.count) };
      const read = await click(page, spot);
      if (!settlerPanel(read) || found.has(read.title)) continue;
      found.set(read.title, { read, spot });
      if (wanted(read)) break;
    }
    return { png, found };
  };

  await takeForageView(session, page, COLD_ORDER_VIEW);
  const orderedAt = await at(page);
  const given = [];
  for (const [key, tool, pattern, spots] of [
    ['KeyC', 'Chop', /^35 trees marked for felling/, WEAR_ORDERS.chop],
    ['KeyM', 'Quarry', /^2 rock tiles marked for quarrying/, WEAR_ORDERS.quarry],
    ['KeyP', 'Stockpile', /^9 tiles join the stockpile zone/, WEAR_ORDERS.stockpile],
  ]) {
    await page.keyboard.press(key);
    await session.drag(page, ...spots);
    given.push({ tool, pattern, line: await said(page, pattern) });
    await page.keyboard.press('Escape');
  }
  for (const [key, tool, pattern, spot] of [
    ['KeyK', 'Woodshed', /^Woodshed site placed/, WEAR_ORDERS.shed],
    ['KeyT', "Tailor's hut", /^Tailor's hut site placed/, WEAR_ORDERS.tailor],
    ['KeyL', "Hunter's lodge", /^Hunter's lodge site placed/, WEAR_ORDERS.lodge],
  ]) {
    await page.keyboard.press(key);
    await page.mouse.move(spot.x, spot.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.up();
    given.push({ tool, pattern, line: await said(page, pattern) });
    await page.keyboard.press('Escape');
    await away();
  }
  const labels = async (name) => page.getByRole('status', { name }).count();
  const sites = { shed: await labels('Woodshed site'), hut: await labels("Tailor's hut site"), lodge: await labels("Hunter's lodge site") };
  session.check(
    `at ${orderedAt} the orders mark 35 trees, 2 rock tiles, and 9 stockpile tiles, and place a woodshed site, a tailor's hut site, and a hunter's lodge site, and no house`,
    given.every(({ pattern, line }) => pattern.test(line)) && sites.shed === 1 && sites.hut === 1 && sites.lodge === 1 && (await labels('House site')) === 0 && (await at(page)) === orderedAt,
    `${given.map(({ tool, line }) => `${tool}: "${line}"`).join(', ')}; site labels ${JSON.stringify(sites)} at ${await at(page)}`,
  );
  await session.screenshot(page, 'wearing-orders');
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, COLD_CLOSER);
  await away();
  await session.still(page);

  await session.reach(page, WEAR_STOPS.watch);
  const hut = await selectOne(WEAR_SPOTS.hut, "Tailor's hut");
  session.check(
    `at ${await at(page)} the tailor's hut stands, names its tailor, and holds no clothing`,
    hut?.title === "Tailor's hut" && hut.rows.Tailor !== 'Nobody' && clothingOf(hut) === 0,
    `the panel reads "${text(hut)}"`,
  );
  const tailor = hut?.rows?.Tailor ?? null;

  // The hut's panel stays open while the clock steps `WEAR_STEP` minutes at a time, up to the first stop whose clothing differs.
  const counts = [];
  let piece = null;
  let taken = null;
  let now = await session.gameMinutes(page);
  const watchHut = async () => {
    const start = clothingOf(await reads(page));
    const changed = async () => {
      const read = await reads(page);
      return read?.title !== "Tailor's hut" || clothingOf(read) !== start;
    };
    if ((await session.gameMinutes(page)) < clockMinutes(WEAR_STOPS.lastWatch)) {
      await session.reach(page, clockAt(Math.min((await session.gameMinutes(page)) + WEAR_STEP, clockMinutes(WEAR_STOPS.lastWatch))));
      await session.runUntil(page, changed, { every: WEAR_STEP, until: WEAR_STOPS.lastWatch });
    }
    await session.still(page);
    const read = await reads(page);
    now = await session.gameMinutes(page);
    counts.push(`${clockText(now)} ${read?.rows?.Clothing}`);
    return { read, from: start, to: clothingOf(read) };
  };
  /** Clicks settlers until one walks to the hut, up to 4 times 2 game minutes apart, as a settler that takes a piece sets out on its next look for work. Returns to the hut's panel when none does. */
  const findWalker = async (pieces) => {
    for (let tries = 0; tries < 4; tries++) {
      const { found } = await settlersIn(`wearing-search-${String(now).padStart(5, '0')}-${tries}`, (read) => read.rows.Doing === WEAR_WALK);
      for (const [name, { read, spot }] of found) if (read.rows.Doing === WEAR_WALK) return { name, read, spot, at: now, from: play.since(), pieces };
      await session.reach(page, clockAt(now + WEAR_STEP));
      now = await session.gameMinutes(page);
    }
    await deselect();
    const read = await selectOne(WEAR_SPOTS.hut, "Tailor's hut");
    now = await session.gameMinutes(page);
    counts.push(`${clockText(now)} ${read?.rows?.Clothing}`);
    if (!taken && clothingOf(read) < pieces) {
      taken = { at: now, from: pieces, to: clothingOf(read), read };
      await session.screenshot(page, 'wearing-hut-taken');
    }
    return null;
  };
  const panel = page.getByRole('region', { name: 'Selection' });
  const overlap = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const dusks = [];
  let walker = null;
  let fetched = null;
  let layout = null;
  while (!fetched && now < clockMinutes(WEAR_STOPS.lastWatch)) {
    if (!walker) {
      const change = await watchHut();
      if (change.read?.title !== "Tailor's hut") break;
      if (change.to > change.from) {
        if (!piece) {
          piece = { at: now, read: change.read };
          await session.screenshot(page, 'wearing-hut-piece');
        }
        walker = await findWalker(change.to);
      } else if (change.to < change.from && !taken) {
        taken = { at: now, from: change.from, to: change.to, read: change.read };
        await session.screenshot(page, 'wearing-hut-taken');
      }
      continue;
    }
    // A walker is selected: its panel stays open while it walks, at stops 2 game minutes apart.
    if (!layout) {
      const boxes = await uiBoxes(page);
      layout = { boxes, fits: Boolean(boxes.selection && boxes.stockpiles) && !overlap(boxes.selection, boxes.stockpiles) && (await panel.evaluate((node) => node.scrollHeight <= node.clientHeight)) };
    }
    await session.screenshot(page, 'wearing-walking');
    const stops = [];
    const widths = [(await panel.boundingBox())?.width ?? 0];
    let after = null;
    let last = walker.read;
    let night = null;
    while (now < walker.at + WEAR_WALK_MINUTES) {
      await session.reach(page, clockAt(now + WEAR_STEP));
      now = await session.gameMinutes(page);
      const read = await reads(page);
      stops.push(`${clockText(now)} ${read?.rows?.Doing} / ${read?.rows?.['Cold nights']}`);
      if (read?.title !== walker.name) break;
      if (wears(read)) {
        after = { read, at: now };
        break;
      }
      if (WEAR_NIGHT.test(read.rows.Doing)) {
        night = { read, at: now };
        break;
      }
      last = read;
      widths.push((await panel.boundingBox())?.width ?? 0);
    }
    if (after) {
      widths.push((await panel.boundingBox())?.width ?? 0);
      await session.screenshot(page, 'wearing-worn');
      fetched = { walker, after, last, stops, widths, to: play.since() + WEAR_MARGIN };
      break;
    }
    if (!night) break;
    // The dusk ends the walk and frees the piece, which nobody takes by night. The night passes in long steps with the hut's panel open, until its tailor is out again.
    await session.screenshot(page, 'wearing-dusk-walk');
    await deselect();
    const hutRead = await selectOne(WEAR_SPOTS.hut, "Tailor's hut");
    const nightAt = await session.gameMinutes(page);
    counts.push(`${clockText(nightAt)} ${hutRead?.rows?.Clothing}`);
    let dawn = hutRead;
    while (WEAR_NIGHT.test(dawn?.rows?.Doing ?? '')) {
      await session.reach(page, clockAt(now + WEAR_NIGHT_STEP));
      now = await session.gameMinutes(page);
      dawn = await reads(page);
    }
    now = await session.gameMinutes(page);
    counts.push(`${clockText(now)} ${dawn?.rows?.Clothing}`);
    dusks.push({ walker, night, hut: hutRead, at: nightAt, stops });
    walker = clothingOf(dawn) > 0 ? await findWalker(clothingOf(dawn)) : null;
    dusks.at(-1).next = walker?.name ?? null;
  }
  for (const dusk of dusks) {
    session.check(
      `the dusk falls on ${dusk.walker.name}'s walk to the hut: it gives the walk up for the camp, and the piece waits in the hut through the night`,
      !wears(dusk.night.read) && clothingOf(dusk.hut) >= 1,
      `at ${clockText(dusk.night.at)} the panel reads "${text(dusk.night.read)}"; at ${clockText(dusk.at)}, in the night, the hut reads "${dusk.hut?.rows?.Clothing}", and the first settler found on its way for it the next morning is ${dusk.next ?? 'none'}`,
    );
  }
  if (!fetched) fail(`no settler put a piece on by ${clockText(now)}: ${counts.join('; ')}`);
  const { after, last, stops, widths } = fetched;
  walker = fetched.walker;
  const before = walker.read;
  session.check(
    `at ${clockText(walker.at)} ${walker.name}, selected by a click, walks to the tailor's hut for a piece, carries nothing, and wears no clothing`,
    before.rows.Doing === WEAR_WALK && before.rows.Carries === 'Nothing' && !wears(before),
    `the panel reads "${text(before)}"`,
  );
  const { boxes } = layout;
  session.check(
    `at ${CLIP.width}x${CLIP.height} the settler's panel, with its clothing beside its cold nights, keeps clear of the Stockpiles panel and shows every row`,
    layout.fits,
    `the settler's panel is ${boxes.selection?.width.toFixed(0)}x${boxes.selection?.height.toFixed(0)} from y ${boxes.selection?.y.toFixed(0)}, the Stockpiles panel ${boxes.stockpiles?.width.toFixed(0)}x${boxes.stockpiles?.height.toFixed(0)} from y ${boxes.stockpiles?.y.toFixed(0)}, ending at y ${boxes.stockpiles ? (boxes.stockpiles.y + boxes.stockpiles.height).toFixed(0) : 'missing'}`,
  );
  session.check(
    `${walker.name} walks to the hut's door, puts the piece on there, and its panel reads that it wears clothing and carries nothing`,
    last.rows.Doing === WEAR_WALK && after.read.rows.Carries === 'Nothing' && after.read.rows.Doing !== WEAR_WALK,
    `at ${clockText(after.at)} the panel reads "${text(after.read)}"; the stops: ${stops.join('; ')}`,
  );
  session.check('the panel keeps its width through the walk', widths.every((value) => Math.abs(value - widths[0]) < 1), `widths ${widths.map((value) => value.toFixed(1)).join(', ')} px`);
  const fetchFrom = walker.from;
  const fetchTo = fetched.to;
  await deselect();
  const hutAfter = await selectOne(WEAR_SPOTS.hut, "Tailor's hut");
  session.check(
    `at ${await at(page)} the tailor's hut's panel reads one piece fewer than when ${walker.name} set out for it`,
    clothingOf(hutAfter) === walker.pieces - 1,
    `${walker.pieces} of 8 at ${clockText(walker.at)}, then "${text(hutAfter)}"`,
  );
  if (!taken && clothingOf(hutAfter) === walker.pieces - 1) taken = { at: await session.gameMinutes(page), from: walker.pieces, to: clothingOf(hutAfter), read: hutAfter };
  session.check(
    "with the tailor's hut's panel open, the hut reads a piece as the tailor makes it, and one fewer when a settler takes it",
    piece !== null && taken !== null && taken.to === taken.from - 1 && taken.at > piece.at,
    `the hut's clothing at each change: ${counts.join('; ')}${tailor ? `; its tailor is ${tailor}` : ''}`,
  );
  await deselect();

  await session.reach(page, WEAR_STOPS.noon);
  await session.still(page);
  const noon = await settlersIn('wearing-pair', () => false, 24);
  const clothed = new Set([...noon.found].filter(([, { read }]) => wears(read)).map(([name]) => name));
  const bare = [...noon.found].filter(([, { read }]) => !wears(read));
  const dressed = [...noon.found].filter(([name]) => clothed.has(name));
  session.check(
    `at ${await at(page)} a click finds a settler who wears clothing and one who wears none in the same paused frame, at the near view`,
    dressed.length > 0 && bare.length > 0,
    [...noon.found].map(([name, { read, spot }]) => `${name} at (${spot.x}, ${spot.y}): ${read.rows['Cold nights']}`).join('; ') || 'no settler found',
  );
  await deselect();

  await session.reach(page, WEAR_STOPS.before);
  const duskFrom = play.since();
  const campBefore = await selectOne(WEAR_SPOTS.camp, 'Camp');
  await session.screenshot(page, 'wearing-before-dusk');
  await deselect();
  const heard = new Set();
  const listen = async () => {
    for (const line of await lines(page)) heard.add(line);
  };
  await session.runUntil(page, async () => {
    await listen();
    return false;
  }, { every: COLD_LISTEN_STEP, until: WEAR_STOPS.after });
  await listen();
  await session.screenshot(page, 'wearing-news');
  const shown = await lines(page);
  const duskTo = play.since() + WEAR_MARGIN;
  const campAfter = await selectOne(WEAR_SPOTS.camp, 'Camp');
  await deselect();
  session.check(
    `at ${await at(page)} the camp's fire has burnt 4 firewood on the first winter night`,
    firewoodOf(campBefore) >= 4 && firewoodOf(campAfter) === firewoodOf(campBefore) - 4,
    `the camp's panel read "${text(campBefore)}" at 17:00 and "${text(campAfter)}" at 18:30`,
  );
  const cold = [
    ...new Set(
      [...heard].flatMap((line) => {
        const read = /^Day 10, \d\d:\d\d\. (.+) had a cold night\.$/.exec(line);
        return read ? namesIn(read[1]) : [];
      }),
    ),
  ];
  // A line shows for 30 s of wall time, so the check reads every text the line took while the scenario listened, and the stop at 18:30 only says whether it still shows.
  const told = [...heard].filter((line) => /^Day 10, \d\d:\d\d\. .+ had a cold night\.$/.test(line)).at(-1) ?? null;
  const stillShown = shown.includes(told);

  const morning = new Map();
  for (const stop of WEAR_STOPS.morning) {
    await session.reach(page, stop);
    await session.still(page);
    const { found } = await settlersIn(`wearing-morning-${stop.time.replace(':', '')}`, () => false, 24);
    for (const [name, value] of found) if (!morning.has(name)) morning.set(name, value.read);
    await deselect();
    if (morning.size >= 8) break;
  }
  // Clothing never comes off, so a settler that wore it at noon wore it at the dusk, and one without it on the morning after had none at the dusk.
  const unclothed = [...morning].filter(([, read]) => !wears(read)).map(([name]) => name);
  const bareAt = new Set([...bare.map(([name]) => name), ...unclothed]);
  session.check(
    'the news of the first winter dusk at the camp names the settlers without clothing as having had a cold night, and none of those who wear clothing',
    told !== null && cold.length > 0 && cold.every((name) => !clothed.has(name) && bareAt.has(name)) && unclothed.every((name) => cold.includes(name)),
    `the last text of the day 10 line: "${told ?? 'none'}", ${stillShown ? 'still' : 'no longer'} shown at ${clockText(clockMinutes(WEAR_STOPS.after))}; cold ${cold.join(', ') || 'nobody'}; wore clothing at noon of day 10 ${[...clothed].join(', ') || 'nobody'}; without clothing at noon of day 10 or on the morning after ${[...bareAt].join(', ') || 'nobody'}`,
  );
  const known = [...morning].filter(([name, read]) => clothed.has(name) || !wears(read));
  session.check(
    'on the morning after, each settler that wore clothing at the dusk reads no cold night, and each without reads 1 cold night',
    known.some(([name]) => clothed.has(name)) && known.some(([name]) => !clothed.has(name)) && known.every(([name, read]) => nightsOf(read) === (clothed.has(name) ? 'None' : '1, cold')),
    `${[...morning].map(([name, read]) => `${name}: Cold nights ${read.rows['Cold nights']}${clothed.has(name) ? ' (wore it at noon)' : ''}`).join('; ') || 'no settler found'}; ${morning.size} of 8 settlers found`,
  );

  await session.finishClips(play.context, page, [
    { label: 'wearing-fetch', from: Math.max(fetchFrom - WEAR_MARGIN, 0), to: fetchTo, ...WEAR_CLIPS.fetch },
    { label: 'wearing-dusk', from: duskFrom, to: duskTo, ...WEAR_CLIPS.dusk },
  ]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The readiness scenario. On seed 7, fed by `FED`, the player gives the orders of the cold scenario at 08:00 on day 1,
 * with the page paused at its first tick, from `COLD_ORDER_VIEW`, with one house, on (121, 122): the Chop drag over 35
 * trees, the Quarry drag, the stockpile, and the woodshed. At 08:30 on day 7, the first day of autumn, it places the second house on (121, 127) from the near view,
 * and follows that house until it holds the 6 firewood of the winter's 3 nights. In `src/sim` runs of this
 * layout with the orders at 08:28 to 08:34 on both days, the shed held 40 firewood and the camp 12 on day 7, the
 * second house was finished at 13:41 to 13:48, it held 2 firewood by 15:29 to 15:53, which takes its household out of
 * `Cold tonight`, and 6 at 16:09 to 16:33. Its fire burned at the dusk of day 10. The pixels are those of the cold
 * scenario.
 */
const READY_STOPS = {
  summer: { day: 6, time: '20:00' },
  autumn: { day: 7, time: '00:30' },
  second: { day: 7, time: '08:30' },
  tailor: { day: 4, time: '08:30' },
  yearRead: { day: 7, time: '07:30' },
  follow: ['13:00', '13:45', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30', '18:00'].map((time) => ({ day: 7, time })),
  winterNoon: { day: 10, time: '12:00' },
  before: { day: 10, time: '17:00' },
  after: { day: 10, time: '18:30' },
  morning: { day: 11, time: '08:00' },
};
/**
 * The year "wood and hides" of `bun scripts/winter-year.ts hides`, given through the toolbar from `HIDES_YEAR_VIEW`,
 * the cold scenario's order view moved to look at (125, 128), so every tile of the year lies clear of the panels. Its
 * commands, in the script's order, land at 08:00 on day 1, the script's tick 0, and its tailor's hut at 08:30 on day 4, once the lodge
 * stands: with the orders at 08:32 the lodge is not finished by 12:00 on day 3. In `src/sim` runs with the orders at
 * 08:27 to 08:34, the reading at 07:30 on day 7 is 0 of 4 households in a house, 0 of 0 houses, 8 cold tonight, and
 * the camp's fire out with 0 of 4 firewood in each, and 0 of 8 settlers in clothing in four runs and 1 of 8 in the
 * run at 08:30, whose tailor made its first piece before dawn. With the orders at tick 0 the page reads 0 of 8. Every pixel comes from `scripts/aim.ts`:
 * `bun .claude/skills/verify-survive-n-conquest/scripts/aim.ts 7 '{"wheel":-450,"turn":{"x":0,"y":0},"target":[125,128]}' '<the year's tiles>'`,
 * and each picks its own tile.
 */
const HIDES_YEAR_VIEW = { wheel: -450, turn: { x: 0, y: 0 }, pan: { x: 27, y: 11 } };
const HIDES_YEAR_SAID = {
  KeyC: /^1 tree marked for felling/,
  KeyM: /^1 rock tile marked for quarrying/,
  KeyP: /^6 tiles join the stockpile zone/,
  KeyG: /^Forager's hut site placed/,
  KeyB: /^Barn site placed/,
  KeyL: /^Hunter's lodge site placed/,
  KeyH: /^House site placed/,
  KeyK: /^Woodshed site placed/,
  KeyT: /^Tailor's hut site placed/,
};
const HIDES_YEAR_ORDERS = [
  ['KeyG', { x: 595, y: 311 }],
  ['KeyC', { x: 597, y: 327 }, { x: 597, y: 327 }],
  ['KeyC', { x: 604, y: 338 }, { x: 604, y: 338 }],
  ['KeyC', { x: 554, y: 330 }, { x: 554, y: 330 }],
  ['KeyC', { x: 548, y: 359 }, { x: 548, y: 359 }],
  ['KeyB', { x: 629, y: 320 }],
  ['KeyC', { x: 594, y: 352 }, { x: 594, y: 352 }],
  ['KeyC', { x: 637, y: 307 }, { x: 637, y: 307 }],
  ['KeyC', { x: 641, y: 301 }, { x: 641, y: 301 }],
  ['KeyC', { x: 615, y: 341 }, { x: 615, y: 341 }],
  ['KeyC', { x: 648, y: 310 }, { x: 648, y: 310 }],
  ['KeyC', { x: 632, y: 336 }, { x: 632, y: 336 }],
  ['KeyC', { x: 578, y: 378 }, { x: 578, y: 378 }],
  ['KeyC', { x: 655, y: 284 }, { x: 655, y: 284 }],
  ['KeyM', { x: 521, y: 194 }, { x: 521, y: 194 }],
  ['KeyL', { x: 467, y: 276 }],
  ['KeyC', { x: 618, y: 359 }, { x: 618, y: 359 }],
  ['KeyC', { x: 660, y: 313 }, { x: 660, y: 313 }],
  ['KeyC', { x: 652, y: 271 }, { x: 652, y: 271 }],
  ['KeyC', { x: 639, y: 346 }, { x: 639, y: 346 }],
  ['KeyM', { x: 517, y: 184 }, { x: 517, y: 184 }],
  ['KeyH', { x: 479, y: 226 }],
  ['KeyH', { x: 451, y: 248 }],
  ['KeyP', { x: 466, y: 248 }, { x: 472, y: 271 }],
  ['KeyK', { x: 494, y: 248 }],
  ['KeyC', { x: 630, y: 362 }, { x: 630, y: 362 }],
  ['KeyC', { x: 668, y: 323 }, { x: 668, y: 323 }],
  ['KeyC', { x: 579, y: 401 }, { x: 579, y: 401 }],
  ['KeyC', { x: 677, y: 288 }, { x: 677, y: 288 }],
  ['KeyC', { x: 637, y: 376 }, { x: 637, y: 376 }],
  ['KeyC', { x: 681, y: 349 }, { x: 681, y: 349 }],
  ['KeyC', { x: 668, y: 374 }, { x: 668, y: 374 }],
  ['KeyC', { x: 708, y: 300 }, { x: 708, y: 300 }],
  ['KeyC', { x: 704, y: 333 }, { x: 704, y: 333 }],
  ['KeyC', { x: 697, y: 347 }, { x: 697, y: 347 }],
  ['KeyC', { x: 658, y: 396 }, { x: 658, y: 396 }],
  ['KeyC', { x: 686, y: 369 }, { x: 686, y: 369 }],
  ['KeyC', { x: 593, y: 430 }, { x: 593, y: 430 }],
  ['KeyC', { x: 682, y: 378 }, { x: 682, y: 378 }],
  ['KeyC', { x: 630, y: 422 }, { x: 630, y: 422 }],
  ['KeyC', { x: 720, y: 302 }, { x: 720, y: 302 }],
  ['KeyC', { x: 713, y: 344 }, { x: 713, y: 344 }],
  ['KeyC', { x: 711, y: 272 }, { x: 711, y: 272 }],
  ['KeyC', { x: 699, y: 373 }, { x: 699, y: 373 }],
  ['KeyC', { x: 726, y: 290 }, { x: 726, y: 290 }],
  ['KeyC', { x: 619, y: 440 }, { x: 619, y: 440 }],
  ['KeyC', { x: 733, y: 334 }, { x: 733, y: 334 }],
  ['KeyC', { x: 716, y: 370 }, { x: 716, y: 370 }],
  ['KeyC', { x: 722, y: 275 }, { x: 722, y: 275 }],
  ['KeyC', { x: 717, y: 263 }, { x: 717, y: 263 }],
  ['KeyC', { x: 709, y: 385 }, { x: 709, y: 385 }],
  ['KeyC', { x: 744, y: 308 }, { x: 744, y: 308 }],
  ['KeyC', { x: 747, y: 302 }, { x: 747, y: 302 }],
  ['KeyC', { x: 568, y: 472 }, { x: 568, y: 472 }],
  ['KeyC', { x: 751, y: 325 }, { x: 751, y: 325 }],
  ['KeyC', { x: 736, y: 272 }, { x: 736, y: 272 }],
  ['KeyM', { x: 537, y: 198 }, { x: 537, y: 198 }],
  ['KeyM', { x: 530, y: 187 }, { x: 530, y: 187 }],
];
const HIDES_YEAR_TAILOR = ['KeyT', { x: 517, y: 253 }];

/** The news script, which writes every kind of line with the game's own words and names. */
const NEWS_LINES = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/newsLines.ts');
/** The day the longest line is dated, in the 84th year. Dated day 99999 it is a few pixels wider and takes as many rows. */
const NEWS_LAST_DAY = 999;
/** A short line, as the news of one settler's cold night gives. */
const READY_SHORT_NEWS = 'Day 10, 17:28. Nella had a cold night.';
/**
 * The second house's anchor, (121, 127), in the near view after `COLD_NEAR_PAN`, placed from there so the camera
 * does not move: a drag back to the order view does not land on the same pixel, and its click once hit the woodshed.
 * `scripts/aim.ts` with the near view of `COLD_NEAR_PAN` puts the tile there and picks it.
 */
const READY_SECOND_HOUSE = { x: 298, y: 258 };
/** The window sizes at which the reading must keep clear of every other panel. */
const READY_SIZES = [CLIP, { width: 960, height: 600 }, WIDE];
/** The clip keeps the clock, the Stockpiles panel, the reading, the houses, the camp, and the house's panel at the bottom left, and leaves out the toolbar. */
const READY_CLIP = { crop: { x: 0, y: 0, width: 800, height: 490 }, width: 560, colors: 40, decimate: true, speed: 4 };

SCENARIOS.readiness = async (session) => {
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, click } = selectionDriver(session);
  const { lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  // From the night of day 7 the strays kill the settlers at the camp, and the winter checks count them cold on day 10.
  const play = await session.open(CLIP, { record: true, search: `${COLD_SEARCH}&${NO_STRAYS}`, clock: 'paused' });
  const { page } = play;
  const away = () => page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const reading = () =>
    page.getByRole('status', { name: 'Winter readiness', includeHidden: true }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { shown: !node.hidden, title: node.querySelector('p')?.textContent.trim() ?? '', rows };
    });
  const readingText = (read) => (read.shown ? [read.title, ...Object.entries(read.rows).map(([name, value]) => `${name}: ${value}`)].join('; ') : 'hidden');
  const selectHouse = async (house) => {
    let read = null;
    for (const spot of house.clicks) {
      read = await click(page, spot);
      if (read?.title === 'House') break;
    }
    await away();
    await session.still(page);
    return read;
  };
  const place = async (key, pattern, spot) => {
    await page.keyboard.press(key);
    await page.mouse.move(spot.x, spot.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.up();
    const line = await said(page, pattern);
    await page.keyboard.press('Escape');
    await away();
    return line;
  };
  const heard = new Set();
  const listen = async () => {
    for (const line of await lines(page)) heard.add(line);
  };

  await takeForageView(session, page, COLD_ORDER_VIEW);
  const orderedAt = await at(page);
  const given = [];
  for (const [key, tool, pattern, spots] of [
    ['KeyC', 'Chop', /^35 trees marked for felling/, COLD_ORDERS.chop],
    ['KeyM', 'Quarry', /^2 rock tiles marked for quarrying/, COLD_ORDERS.quarry],
    ['KeyP', 'Stockpile', /^9 tiles join the stockpile zone/, COLD_ORDERS.stockpile],
  ]) {
    await page.keyboard.press(key);
    await session.drag(page, ...spots);
    given.push({ tool, pattern, line: await said(page, pattern) });
    await page.keyboard.press('Escape');
  }
  given.push({ tool: 'Woodshed', pattern: /^Woodshed site placed/, line: await place('KeyK', /^Woodshed site placed/, COLD_ORDERS.shed) });
  given.push({ tool: 'House', pattern: /^House site placed/, line: await place('KeyH', /^House site placed/, COLD_ORDERS.houses[0]) });
  session.check(
    `at ${orderedAt} the orders mark 35 trees, 2 rock tiles, and 9 stockpile tiles, and place a woodshed site and one house site`,
    given.every(({ pattern, line }) => pattern.test(line)) &&
      (await page.getByRole('status', { name: 'House site' }).count()) === 1 &&
      (await at(page)) === orderedAt,
    `${given.map(({ tool, line }) => `${tool}: "${line}"`).join(', ')} at ${await at(page)}`,
  );
  const spring = await reading();
  session.check(`at ${orderedAt} in spring the reading of readiness is hidden`, !spring.shown, readingText(spring));
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, COLD_CLOSER);
  await away();
  await session.still(page);
  await session.drag(page, COLD_NEAR_PAN.from, COLD_NEAR_PAN.to);
  await away();
  await session.still(page);

  await session.reach(page, READY_STOPS.summer);
  const summer = await reading();
  session.check(`at ${await at(page)}, the last evening of summer, the reading is hidden`, !summer.shown, readingText(summer));
  await session.reach(page, READY_STOPS.autumn);
  const autumn = await reading();
  session.check(
    `at ${await at(page)}, the first night of autumn, the reading shows with 3 cold nights to come and its four numbers`,
    autumn.shown && autumn.title === 'Winter readiness, 3 cold nights to come' &&
      ['Households in a house', 'Houses with firewood', 'Settlers in clothing', 'Cold tonight'].every((label) => label in autumn.rows),
    readingText(autumn),
  );

  await session.reach(page, READY_STOPS.second);
  await session.still(page);
  const first = await reading();
  await session.screenshot(page, 'readiness-autumn');
  session.check(
    `at ${await at(page)} on the first day of autumn, with one house stocked and 3 households at the camp, the reading counts 1 of 4 households housed, 1 of 1 houses with firewood, 0 of 8 in clothing, and 6 cold tonight, with the camp's fire lit`,
    first.rows['Households in a house'] === '1 of 4' && first.rows['Houses with firewood'] === '1 of 1' && first.rows['Settlers in clothing'] === '0 of 8' &&
      first.rows['Cold tonight'] === '6' && /^Lights, \d+ firewood$/.test(first.rows['Camp fire'] ?? ''),
    readingText(first),
  );
  const secondAt = await at(page);
  const secondLine = await place('KeyH', /^House site placed/, READY_SECOND_HOUSE);
  await session.still(page);
  session.check(
    `at ${secondAt} on day 7 the second house's site is placed with the clock paused`,
    /^House site placed/.test(secondLine) && (await page.getByRole('status', { name: 'House site' }).count()) === 1 && (await at(page)) === secondAt,
    `the status line reads "${secondLine}" at ${await at(page)}`,
  );

  let clipFrom = null;
  const follow = [];
  for (const stop of READY_STOPS.follow) {
    await session.reach(page, stop);
    clipFrom ??= play.since();
    const house = await selectHouse(COLD_SPOTS.houses[1]);
    const read = await reading();
    follow.push({ at: await at(page), house, read, firewood: house?.title === 'House' ? house.rows.Firewood : (house?.title ?? 'nothing') });
    if (read.rows['Houses with firewood'] === '2 of 2') break;
  }
  const clipTo = play.since();
  await session.screenshot(page, 'readiness-stocked');
  const followText = follow.map((step) => `${step.at}: house ${step.firewood}; ${step.read.rows['Households in a house']} housed, ${step.read.rows['Houses with firewood']} with firewood, ${step.read.rows['Cold tonight']} cold`).join(' | ');
  const finishedAt = follow.findIndex((step) => step.house?.title === 'House');
  const stockedAt = follow.findIndex((step) => step.read.rows['Houses with firewood'] === '2 of 2');
  session.check(
    'while the second house stands as a site the reading counts 1 of 1 houses; once finished, 2 of 4 households are housed and it counts 1 of 2 houses with firewood until its own holds 6',
    finishedAt > 0 &&
      follow.slice(0, finishedAt).every((step) => step.read.rows['Houses with firewood'] === '1 of 1' && step.read.rows['Households in a house'] === '1 of 4') &&
      follow.slice(finishedAt, stockedAt).every((step) => step.read.rows['Houses with firewood'] === '1 of 2' && step.read.rows['Households in a house'] === '2 of 4' && Number(/^(\d) of 6$/.exec(step.house.rows.Firewood)?.[1]) < 6),
    followText,
  );
  const last = follow[stockedAt];
  session.check(
    `at ${last?.at ?? 'no stop'} the last house holds 6 firewood and the reading counts 2 of 2 houses with firewood, and Cold tonight has fallen from 6 to 4`,
    Boolean(last) && last.house.rows.Firewood === '6 of 6' && last.read.rows['Cold tonight'] === '4' && last.read.rows['Households in a house'] === '2 of 4',
    followText,
  );
  await page.keyboard.press('Escape');
  await away();

  await session.reach(page, READY_STOPS.winterNoon);
  const noonHouse = await selectHouse(COLD_SPOTS.houses[1]);
  const noon = await reading();
  session.check(
    `at ${await at(page)}, the first winter day before any winter night, the house's panel reads No winter night yet beside its firewood`,
    noonHouse?.rows['Fire last night'] === 'No winter night yet' && /^\d of 6$/.test(noonHouse?.rows.Firewood ?? ''),
    `the panel reads "${text(noonHouse)}"; the reading "${readingText(noon)}"`,
  );
  await page.keyboard.press('Escape');
  await away();

  await session.reach(page, READY_STOPS.before);
  await session.still(page);
  const before = await reading();
  await session.runUntil(page, async () => {
    await listen();
    return false;
  }, { every: COLD_LISTEN_STEP, until: READY_STOPS.after });
  await listen();
  const after = await reading();
  const namesIn = (list) => list.split(/, | and /);
  const told = [...new Set([...heard].flatMap((line) => namesIn(/^Day 10, \d\d:\d\d\. (.+) had a cold night\.$/.exec(line)?.[1] ?? '').filter(Boolean)))];
  session.check(
    `the ${before.rows['Cold tonight']} settlers the reading counts cold tonight at ${READY_STOPS.before.time} on day 10 are as many as the news names cold at that dusk`,
    before.rows['Cold tonight'] === '4' && told.length === 4,
    `the reading "${readingText(before)}"; heard ${[...heard].filter((line) => line.startsWith('Day 10,')).map((line) => `"${line}"`).join(', ') || 'nothing on day 10'}`,
  );
  session.check(
    `at ${await at(page)}, after the first winter dusk, the reading counts 2 cold nights to come and both houses still hold firewood for them`,
    after.title === 'Winter readiness, 2 cold nights to come' && after.rows['Houses with firewood'] === '2 of 2',
    readingText(after),
  );

  await session.reach(page, READY_STOPS.morning);
  const morning = await selectHouse(COLD_SPOTS.houses[1]);
  await session.screenshot(page, 'readiness-house-winter-morning');
  session.check(
    `at ${await at(page)}, the morning after the first winter night, the house's panel reads that its fire burned last night, beside its firewood`,
    morning?.rows['Fire last night'] === 'Burned' && /^\d of 6$/.test(morning?.rows.Firewood ?? ''),
    `the panel reads "${text(morning)}"`,
  );

  // The longest line is the tallest, then the widest, of every kind of line naming the 8 widest names, measured in the log's own style.
  const newsScript = (...args) => {
    const run = spawnSync('bun', [NEWS_LINES, ...args], { cwd: ROOT, encoding: 'utf8' });
    if (run.status !== 0) fail(`newsLines.ts failed: ${run.stderr}`);
    return JSON.parse(run.stdout);
  };
  const { names, mostLines } = newsScript();
  const measureInLog = (texts) =>
    page.getByRole('log', { name: 'Settlement news', includeHidden: true }).evaluate((node, texts) => {
      const copy = node.cloneNode(false);
      copy.removeAttribute('aria-label');
      copy.hidden = false;
      node.after(copy);
      const sizes = texts.map((text) => {
        const line = Object.assign(document.createElement('p'), { textContent: text });
        copy.replaceChildren(line);
        const height = line.getBoundingClientRect().height;
        line.style.whiteSpace = 'nowrap';
        const width = line.scrollWidth;
        return { text, height, width };
      });
      copy.remove();
      return sizes;
    }, texts);
  const widest = (await measureInLog(names)).sort((a, b) => b.width - a.width).slice(0, 8).map(({ text }) => text);
  const longest = (await measureInLog(newsScript(JSON.stringify(widest), String(NEWS_LAST_DAY)))).sort((a, b) => b.height - a.height || b.width - a.width)[0];
  const newsFills = [
    { name: '1 short line', line: READY_SHORT_NEWS, count: 1 },
    { name: `${mostLines} short lines`, line: READY_SHORT_NEWS, count: mostLines },
    { name: `${mostLines} longest lines`, line: longest.text, count: mostLines },
  ];
  session.check(
    `the longest line the news can write is found among every kind of line, naming the 8 widest names on day ${NEWS_LAST_DAY}`,
    widest.length === 8 && longest.height > 0,
    `"${longest.text}", ${longest.height} px tall, ${longest.width} px wide on one row; the widest names ${widest.join(', ')}; the log shows ${mostLines} lines`,
  );
  // The news lines last 30 s of wall time, so a full log is a copy of the log that holds the lines of a fill. It stays on the page until the next copy, or `null`, replaces it.
  const newsCopy = (fill) =>
    page.getByRole('log', { name: 'Settlement news', includeHidden: true }).evaluate((node, fill) => {
      document.querySelector('[data-news-copy]')?.remove();
      if (!fill) return null;
      const copy = node.cloneNode(false);
      copy.removeAttribute('aria-label');
      copy.dataset.newsCopy = '';
      copy.hidden = false;
      for (let count = 0; count < fill.count; count++) copy.append(Object.assign(document.createElement('p'), { textContent: fill.line }));
      node.after(copy);
      const { x, y, width, height } = copy.getBoundingClientRect();
      return { x, y, width, height };
    }, fill);
  const layouts = [];
  for (const size of READY_SIZES) {
    await page.setViewportSize(size);
    await session.settle(page);
    const boxes = await uiBoxes(page);
    // The panel's max-height reads as an unresolved calc(), so the tallest box is measured with the panel stretched to it.
    const tallest = await page.getByRole('region', { name: 'Selection' }).evaluate((node) => {
      node.style.height = '100vh';
      const { x, y, width, height } = node.getBoundingClientRect();
      node.style.height = '';
      return { x, y, width, height };
    });
    await page.keyboard.press('KeyP');
    await said(page, /Drag over open ground/);
    boxes.status = await page.getByRole('status', { name: 'Order' }).boundingBox();
    await page.keyboard.press('Escape');
    const liveNews = boxes.news;
    boxes.news = await newsCopy(newsFills.at(-1));
    const { readiness, selection, ...rest } = boxes;
    const others = { ...rest, tallestSelection: tallest, selection };
    const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    const inside = (box) => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
    const describe = (box) => (box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing');
    const ok = Boolean(inside(readiness)) && Object.values(others).every((box) => !box || disjoint(readiness, box));
    const detail = [`readiness ${describe(readiness)}`, ...Object.entries(others).map(([name, box]) => `${name} ${describe(box)}`)].join('; ');
    layouts.push(detail);
    session.check(
      `at ${size.width}x${size.height} the reading, with its camp fire row, keeps clear of the clock, the toolbar, the Stockpiles panel, the camera hint, the status line, the house's panel, the news log with its ${mostLines} longest lines, and the tallest selection panel the page allows`,
      ok,
      detail,
    );

    const kinds = await measurePanels(page);
    const against = { clock: boxes.clock, toolbar: boxes.toolbar, stockpiles: boxes.stockpiles, hints: boxes.hints, status: boxes.status, readiness, news: boxes.news };
    const clash = (box) => [...(inside(box) ? [] : ['outside the page']), ...Object.entries(against).filter(([, other]) => other && !disjoint(box, other)).map(([name]) => `covers ${name}`)];
    const fault = (fit) => [...clash(fit.box), ...(showsEveryRow(fit) ? [] : [`rows take ${fit.holds} of ${fit.shown} px tall and ${fit.needs} of ${fit.wide} px wide`])];
    const most = (side) => kinds.reduce((best, fit) => (fit.box[side] > best.box[side] ? fit : best));
    session.check(
      `at ${size.width}x${size.height} every kind of selection panel, ${kinds.length} from the game's own list, with the longest reading of each row, shows every row, and every kind and the tallest panel the page allows keep clear of the clock, the toolbar, the Stockpiles panel, the camera hint, the status line, the reading, and the news with its ${mostLines} longest lines`,
      kinds.length > 0 && Object.values(against).every(Boolean) && kinds.every((fit) => fault(fit).length === 0) && clash(tallest).length === 0,
      [
        `tallest ${most('height').kind} ${describe(most('height').box)}`,
        `widest ${most('width').kind} ${describe(most('width').box)}`,
        `tallest the page allows ${describe(tallest)}${clash(tallest).length ? `, ${clash(tallest).join(', ')}` : ''}`,
        ...kinds.map((fit) => `${fit.kind} ${describe(fit.box)}, ${fit.rows} rows in ${fit.holds} of ${fit.shown} px${fault(fit).length ? `, ${fault(fit).join(', ')}` : ''}`),
        ...Object.entries(against).map(([name, box]) => `${name} ${describe(box)}`),
      ].join('; '),
    );

    await measurePanels(page, ['villager'], true);
    await session.screenshot(page, `readiness-settler-${size.width}x${size.height}`);
    await dropPanelCopies(page);
    const { news: _fullest, ...panels } = boxes;
    const fills = [];
    for (const fill of newsFills) fills.push({ ...fill, box: await newsCopy(fill) });
    await session.screenshot(page, `readiness-news-${size.width}x${size.height}`);
    await newsCopy(null);
    const covered = (box) => Object.entries({ ...panels, tallestSelection: tallest }).filter(([, other]) => other && !disjoint(box, other)).map(([name]) => name);
    session.check(
      `at ${size.width}x${size.height} the news, with 1 short line, with ${mostLines}, and with its ${mostLines} longest lines, keeps clear of the clock, the toolbar, the Stockpiles panel, the camera hint, the status line, the reading, the house's panel, and the tallest selection panel the page allows`,
      fills.every(({ box }) => inside(box) && covered(box).length === 0),
      [
        ...fills.map(({ name, box }) => `news with ${name} ${describe(box)}${inside(box) ? '' : ', outside the page'}${covered(box).length ? `, covers ${covered(box).join(', ')}` : ''}`),
        `live news ${describe(liveNews)}`,
        ...Object.entries({ ...panels, tallestSelection: tallest }).map(([name, box]) => `${name} ${describe(box)}`),
      ].join('; '),
    );
  }
  await page.setViewportSize(CLIP);
  await session.settle(page);
  await session.finishClips(play.context, page, [{ label: 'readiness-last-house', from: clipFrom, to: clipTo, ...READY_CLIP }]);

  const year = await session.open(CLIP, { search: '?seed=7', clock: 'paused' });
  const yearPage = year.page;
  await takeForageView(session, yearPage, HIDES_YEAR_VIEW);
  const giveYear = async (orders) => {
    const lines = [];
    for (const [key, from, to] of orders) {
      await yearPage.keyboard.press(key);
      if (to) await session.drag(yearPage, from, to);
      else {
        await yearPage.mouse.move(from.x, from.y, { steps: 3 });
        await yearPage.mouse.down();
        await yearPage.mouse.up();
      }
      lines.push(await said(yearPage, HIDES_YEAR_SAID[key]));
      await yearPage.keyboard.press('Escape');
    }
    await yearPage.mouse.move(CLIP.width - 5, CLIP.height - 5);
    return lines;
  };
  const yearAt = clockText(await session.gameMinutes(yearPage));
  const yearLines = await giveYear(HIDES_YEAR_ORDERS);
  const wrong = yearLines.filter((line, index) => !HIDES_YEAR_SAID[HIDES_YEAR_ORDERS[index][0]].test(line));
  const yearSites = await yearPage.getByRole('status', { name: /site$/ }).count();
  session.check(
    `at ${yearAt} the year's 6 sites stand as labels: the forager's hut, the barn, the hunter's lodge, two houses, and the woodshed`,
    yearSites === 6,
    `${yearSites} site labels`,
  );
  session.check(
    `at ${yearAt} the orders of the year "wood and hides" are given, ${HIDES_YEAR_ORDERS.length} of them, each as its status line says, with the clock paused`,
    wrong.length === 0 && clockText(await session.gameMinutes(yearPage)) === yearAt,
    wrong.length === 0 ? `${yearLines.length} orders, the last "${yearLines.at(-1)}", at ${clockText(await session.gameMinutes(yearPage))}` : `refused or unexpected: ${wrong.join(' | ')}`,
  );
  await session.reach(yearPage, READY_STOPS.tailor);
  const [tailorLine] = await giveYear([HIDES_YEAR_TAILOR]);
  session.check(`at ${clockText(await session.gameMinutes(yearPage))} the tailor's hut is placed`, /^Tailor's hut site placed/.test(tailorLine), `the status line reads "${tailorLine}"`);
  await session.reach(yearPage, READY_STOPS.yearRead);
  await session.still(yearPage);
  const yearRead = await yearPage.getByRole('status', { name: 'Winter readiness', includeHidden: true }).evaluate((node) => {
    const rows = {};
    for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
    return { shown: !node.hidden, title: node.querySelector('p')?.textContent.trim() ?? '', rows };
  });
  await session.screenshot(yearPage, 'readiness-wood-and-hides-autumn');
  session.check(
    `at ${clockText(await session.gameMinutes(yearPage))} on the first day of autumn in the year "wood and hides", the reading shows no household housed, no house, nobody in clothing, all 8 cold, and the camp's fire out`,
    yearRead.shown && yearRead.rows['Households in a house'] === '0 of 4' && yearRead.rows['Houses with firewood'] === '0 of 0' &&
      yearRead.rows['Settlers in clothing'] === '0 of 8' && yearRead.rows['Cold tonight'] === '8' && yearRead.rows['Camp fire'] === 'Out, 0 of 4 firewood',
    readingText(yearRead),
  );
  await year.context.close();
  session.check('no page errors', play.errors.length === 0 && year.errors.length === 0, [...play.errors, ...year.errors].join(' | ') || 'none');
};


/**
 * The year "near houses, late woodshed" of `bun scripts/firewood-years.ts near-houses-at-minutes`, the first year on
 * seed 7 found in which all 8 settlers live through the winter. Its commands at 08:00 on day 1 are #30's hut, barn,
 * and lodge with their trees and rocks, 4.2's stockpile, and four houses on the places nearest the camp, each with the
 * 6 nearest trees and a rock tile, in the script's order. Its woodshed and 9 trees follow at 06:17 on day 5, the first
 * minute after no site lacks a log. Every pixel comes from `scripts/aim.ts` at `HIDES_YEAR_VIEW`, with the tiles that
 * `scripts/firewood-years.ts` gives, and each picks its own tile.
 */
const FIREWOOD_YEAR_SAID = {
  KeyC: /^1 tree marked for felling/,
  KeyM: /^1 rock tile marked for quarrying/,
  KeyP: /^9 tiles join the stockpile zone/,
  KeyG: /^Forager's hut site placed/,
  KeyB: /^Barn site placed/,
  KeyL: /^Hunter's lodge site placed/,
  KeyH: /^House site placed/,
  KeyK: /^Woodshed site placed/,
};
const FIREWOOD_YEAR_START = [
  ['KeyG', {x:595,y:311}],
  ['KeyC', {x:597,y:327}, {x:597,y:327}],
  ['KeyC', {x:604,y:338}, {x:604,y:338}],
  ['KeyC', {x:554,y:330}, {x:554,y:330}],
  ['KeyC', {x:548,y:359}, {x:548,y:359}],
  ['KeyB', {x:629,y:320}],
  ['KeyC', {x:594,y:352}, {x:594,y:352}],
  ['KeyC', {x:637,y:307}, {x:637,y:307}],
  ['KeyC', {x:641,y:301}, {x:641,y:301}],
  ['KeyC', {x:615,y:341}, {x:615,y:341}],
  ['KeyC', {x:648,y:310}, {x:648,y:310}],
  ['KeyC', {x:632,y:336}, {x:632,y:336}],
  ['KeyC', {x:578,y:378}, {x:578,y:378}],
  ['KeyC', {x:655,y:284}, {x:655,y:284}],
  ['KeyM', {x:521,y:194}, {x:521,y:194}],
  ['KeyL', {x:467,y:276}],
  ['KeyC', {x:618,y:359}, {x:618,y:359}],
  ['KeyC', {x:660,y:313}, {x:660,y:313}],
  ['KeyC', {x:652,y:271}, {x:652,y:271}],
  ['KeyC', {x:639,y:346}, {x:639,y:346}],
  ['KeyM', {x:517,y:184}, {x:517,y:184}],
  ['KeyP', {x:539,y:286}, {x:549,y:305}],
  ['KeyH', {x:526,y:258}],
  ['KeyC', {x:630,y:362}, {x:630,y:362}],
  ['KeyC', {x:668,y:323}, {x:668,y:323}],
  ['KeyC', {x:579,y:401}, {x:579,y:401}],
  ['KeyC', {x:677,y:288}, {x:677,y:288}],
  ['KeyC', {x:637,y:376}, {x:637,y:376}],
  ['KeyC', {x:681,y:349}, {x:681,y:349}],
  ['KeyM', {x:537,y:198}, {x:537,y:198}],
  ['KeyH', {x:475,y:254}],
  ['KeyC', {x:668,y:374}, {x:668,y:374}],
  ['KeyC', {x:708,y:300}, {x:708,y:300}],
  ['KeyC', {x:704,y:333}, {x:704,y:333}],
  ['KeyC', {x:697,y:347}, {x:697,y:347}],
  ['KeyC', {x:658,y:396}, {x:658,y:396}],
  ['KeyC', {x:686,y:369}, {x:686,y:369}],
  ['KeyM', {x:530,y:187}, {x:530,y:187}],
  ['KeyH', {x:493,y:308}],
  ['KeyC', {x:593,y:430}, {x:593,y:430}],
  ['KeyC', {x:682,y:378}, {x:682,y:378}],
  ['KeyC', {x:630,y:422}, {x:630,y:422}],
  ['KeyC', {x:720,y:302}, {x:720,y:302}],
  ['KeyC', {x:713,y:344}, {x:713,y:344}],
  ['KeyC', {x:711,y:272}, {x:711,y:272}],
  ['KeyM', {x:522,y:179}, {x:522,y:179}],
  ['KeyH', {x:563,y:277}],
  ['KeyC', {x:699,y:373}, {x:699,y:373}],
  ['KeyC', {x:726,y:290}, {x:726,y:290}],
  ['KeyC', {x:619,y:440}, {x:619,y:440}],
  ['KeyC', {x:733,y:334}, {x:733,y:334}],
  ['KeyC', {x:716,y:370}, {x:716,y:370}],
  ['KeyC', {x:722,y:275}, {x:722,y:275}],
];
const FIREWOOD_YEAR_SHED = [
  ['KeyK', {x:496,y:235}],
  ['KeyC', {x:717,y:263}, {x:717,y:263}],
  ['KeyC', {x:709,y:385}, {x:709,y:385}],
  ['KeyC', {x:744,y:308}, {x:744,y:308}],
  ['KeyC', {x:747,y:302}, {x:747,y:302}],
  ['KeyC', {x:568,y:472}, {x:568,y:472}],
  ['KeyC', {x:751,y:325}, {x:751,y:325}],
  ['KeyC', {x:736,y:272}, {x:736,y:272}],
  ['KeyC', {x:582,y:478}, {x:582,y:478}],
  ['KeyC', {x:730,y:259}, {x:730,y:259}],
];
/**
 * In `src/sim` with the same commands at the same ticks, at 12:00 on day 10 the reading is 4 of 4 households in a
 * house, 2 of 4 houses with 6 firewood, 0 of 8 in clothing, and 0 cold tonight, with no camp fire row; at 17:00 on
 * day 10, 4 of 4 houses with firewood; and at 05:00 on day 13, after the last winter night, 8 settlers live, 5 with a
 * job and 3 with none, beside the 4 children born to them, with 24 food in the barn and at the camp and 20 in homes.
 * Before births it was 33 and 16: the children ate the difference.
 */
const FIREWOOD_YEAR_STOPS = { shed: { day: 5, time: '06:17' }, noon: { day: 10, time: '12:00' }, dusk: { day: 10, time: '17:00' }, end: { day: 13, time: '05:00' } };

/**
 * Gives `orders`, each a key and a pixel of `HIDES_YEAR_VIEW` or a drag between two, through the toolbar, and returns the
 * orders whose status line did not say what `FIREWOOD_YEAR_SAID` expects.
 */
async function giveYearOrders(session, page, orders, said) {
  const wrong = [];
  for (const [key, from, to] of orders) {
    await page.keyboard.press(key);
    if (to) await session.drag(page, from, to);
    else {
      await page.mouse.move(from.x, from.y, { steps: 3 });
      await page.mouse.down();
      await page.mouse.up();
    }
    const line = await said(page, FIREWOOD_YEAR_SAID[key]);
    if (!FIREWOOD_YEAR_SAID[key].test(line)) wrong.push(`${key} at ${from.x},${from.y}: "${line}"`);
    await page.keyboard.press('Escape');
  }
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  return wrong;
}

SCENARIOS['firewood-year'] = async (session) => {
  const { said } = siteDriver(session);
  const { stockpiles } = hungerDriver(session);
  const { page } = await session.open(CLIP, { search: '?seed=7', clock: 'paused' });
  const at = async () => clockText(await session.gameMinutes(page));
  const rowsOf = (locator) =>
    locator.evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { shown: !node.hidden, title: node.querySelector('p')?.textContent.trim() ?? '', rows };
    });
  const reading = () => rowsOf(page.getByRole('status', { name: 'Winter readiness', includeHidden: true }));
  const text = (read) => [read.title, ...Object.entries(read.rows).map(([name, value]) => `${name}: ${value}`)].join('; ');
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const give = (orders) => giveYearOrders(session, page, orders, said);
  const startAt = await at();
  const wrongStart = await give(FIREWOOD_YEAR_START);
  session.check(
    `at ${startAt} the year's ${FIREWOOD_YEAR_START.length} orders are given, each as its status line says, with the clock paused`,
    wrongStart.length === 0 && (await at()) === startAt,
    wrongStart.length === 0 ? `${FIREWOOD_YEAR_START.length} orders at ${await at()}` : wrongStart.join(' | '),
  );
  await session.reach(page, FIREWOOD_YEAR_STOPS.shed);
  const shedAt = await at();
  const wrongShed = await give(FIREWOOD_YEAR_SHED);
  session.check(
    `at ${shedAt} the woodshed and its 9 trees are given, each as its status line says`,
    wrongShed.length === 0,
    wrongShed.length === 0 ? `${FIREWOOD_YEAR_SHED.length} orders at ${await at()}` : wrongShed.join(' | '),
  );
  await session.reach(page, FIREWOOD_YEAR_STOPS.noon);
  await session.still(page);
  const noon = await reading();
  await session.screenshot(page, 'firewood-year-day-10');
  session.check(
    `at ${await at()} the reading shows 4 of 4 households housed, 2 of 4 houses with firewood, 0 of 8 in clothing, 0 cold tonight, and no camp fire row`,
    noon.shown && noon.rows['Households in a house'] === '4 of 4' && noon.rows['Houses with firewood'] === '2 of 4' &&
      noon.rows['Settlers in clothing'] === '0 of 8' && noon.rows['Cold tonight'] === '0' && !('Camp fire' in noon.rows),
    text(noon),
  );
  await session.reach(page, FIREWOOD_YEAR_STOPS.dusk);
  const dusk = await reading();
  session.check(`at ${await at()} the reading shows 4 of 4 houses with firewood and 0 cold tonight`, dusk.rows['Houses with firewood'] === '4 of 4' && dusk.rows['Cold tonight'] === '0', text(dusk));
  await session.reach(page, FIREWOOD_YEAR_STOPS.end);
  await session.still(page);
  const end = await rowsOf(stockpiles(page));
  const gone = await reading();
  await session.screenshot(page, 'firewood-year-end');
  const living = Number(end.rows['Settlers with a job']) + Number(end.rows['Settlers with no job']);
  session.check(
    `at ${await at()}, after the last winter night, 8 settlers and the 4 children born to them live, the 8 with 5 with a job and 3 with none, with 24 food in the barn and at the camp and 20 in homes, and the reading is gone`,
    living === 8 && end.rows.Children === '4' && end.rows['Settlers with a job'] === '5' && end.rows['Barn and camp food'] === '24' && end.rows['Food in homes'] === '20' && !gone.shown,
    `${Object.entries(end.rows).map(([name, value]) => `${name}: ${value}`).join('; ')}; reading ${gone.shown ? 'shown' : 'hidden'}`,
  );
};

/**
 * #40's year "wood" of `bun scripts/winter-year.ts wood`, in which the carriers take every felled log to a building
 * site, given through the toolbar from `HIDES_YEAR_VIEW` at 08:00 on day 1, the script's tick 0, in the script's
 * order. Every pixel comes from `scripts/aim.ts` at that view with the year's tiles, and each picks its own tile. In
 * `src/sim` with these commands the woodshed stands at 15:37 on day 2, Ulvar becomes its woodcutter, and he splits no
 * log until the 4th house's site has its logs, which it never has. The woodshed's middle is under `WOOD_YEAR_SHED`.
 */
const WOOD_YEAR_ORDERS = [
  ['KeyG', {x:595,y:311}],
  ['KeyC', {x:597,y:327}, {x:597,y:327}],
  ['KeyC', {x:604,y:338}, {x:604,y:338}],
  ['KeyC', {x:554,y:330}, {x:554,y:330}],
  ['KeyC', {x:548,y:359}, {x:548,y:359}],
  ['KeyB', {x:629,y:320}],
  ['KeyC', {x:594,y:352}, {x:594,y:352}],
  ['KeyC', {x:637,y:307}, {x:637,y:307}],
  ['KeyC', {x:641,y:301}, {x:641,y:301}],
  ['KeyC', {x:615,y:341}, {x:615,y:341}],
  ['KeyC', {x:648,y:310}, {x:648,y:310}],
  ['KeyC', {x:632,y:336}, {x:632,y:336}],
  ['KeyC', {x:578,y:378}, {x:578,y:378}],
  ['KeyC', {x:655,y:284}, {x:655,y:284}],
  ['KeyM', {x:521,y:194}, {x:521,y:194}],
  ['KeyL', {x:467,y:276}],
  ['KeyC', {x:618,y:359}, {x:618,y:359}],
  ['KeyC', {x:660,y:313}, {x:660,y:313}],
  ['KeyC', {x:652,y:271}, {x:652,y:271}],
  ['KeyC', {x:639,y:346}, {x:639,y:346}],
  ['KeyM', {x:517,y:184}, {x:517,y:184}],
  ['KeyH', {x:479,y:226}],
  ['KeyH', {x:451,y:248}],
  ['KeyH', {x:420,y:270}],
  ['KeyH', {x:434,y:216}],
  ['KeyP', {x:539,y:286}, {x:549,y:305}],
  ['KeyK', {x:517,y:253}],
  ['KeyC', {x:630,y:362}, {x:630,y:362}],
  ['KeyC', {x:668,y:323}, {x:668,y:323}],
  ['KeyC', {x:579,y:401}, {x:579,y:401}],
  ['KeyC', {x:677,y:288}, {x:677,y:288}],
  ['KeyC', {x:637,y:376}, {x:637,y:376}],
  ['KeyC', {x:681,y:349}, {x:681,y:349}],
  ['KeyC', {x:668,y:374}, {x:668,y:374}],
  ['KeyC', {x:708,y:300}, {x:708,y:300}],
  ['KeyC', {x:704,y:333}, {x:704,y:333}],
  ['KeyC', {x:697,y:347}, {x:697,y:347}],
  ['KeyC', {x:658,y:396}, {x:658,y:396}],
  ['KeyC', {x:686,y:369}, {x:686,y:369}],
  ['KeyC', {x:593,y:430}, {x:593,y:430}],
  ['KeyC', {x:682,y:378}, {x:682,y:378}],
  ['KeyC', {x:630,y:422}, {x:630,y:422}],
  ['KeyC', {x:720,y:302}, {x:720,y:302}],
  ['KeyC', {x:713,y:344}, {x:713,y:344}],
  ['KeyC', {x:711,y:272}, {x:711,y:272}],
  ['KeyC', {x:699,y:373}, {x:699,y:373}],
  ['KeyC', {x:726,y:290}, {x:726,y:290}],
  ['KeyC', {x:619,y:440}, {x:619,y:440}],
  ['KeyC', {x:733,y:334}, {x:733,y:334}],
  ['KeyC', {x:716,y:370}, {x:716,y:370}],
  ['KeyC', {x:722,y:275}, {x:722,y:275}],
  ['KeyC', {x:717,y:263}, {x:717,y:263}],
  ['KeyC', {x:709,y:385}, {x:709,y:385}],
  ['KeyC', {x:744,y:308}, {x:744,y:308}],
  ['KeyC', {x:747,y:302}, {x:747,y:302}],
  ['KeyC', {x:568,y:472}, {x:568,y:472}],
  ['KeyC', {x:751,y:325}, {x:751,y:325}],
  ['KeyC', {x:736,y:272}, {x:736,y:272}],
  ['KeyC', {x:582,y:478}, {x:582,y:478}],
  ['KeyC', {x:730,y:259}, {x:730,y:259}],
  ['KeyC', {x:755,y:349}, {x:755,y:349}],
  ['KeyC', {x:747,y:370}, {x:747,y:370}],
  ['KeyC', {x:739,y:267}, {x:739,y:267}],
  ['KeyC', {x:642,y:461}, {x:642,y:461}],
  ['KeyC', {x:711,y:419}, {x:711,y:419}],
  ['KeyC', {x:661,y:456}, {x:661,y:456}],
  ['KeyM', {x:537,y:198}, {x:537,y:198}],
  ['KeyM', {x:530,y:187}, {x:530,y:187}],
  ['KeyM', {x:522,y:179}, {x:522,y:179}],
];
/**
 * The births scenario. On seed 7 the `settlers` setting states four households that have each seen 6 dawns before the
 * map's first tick, so each draws for a child at its first dawn with a house: Merek and Elsi, 28; Ulvar and Ysa, 30,
 * with three children, a house of 5; Jorrin and Fenna, whose woman is 40 from 17:36 on day 3; and Dorran and Nella, 27.
 * The page gives `firewood-year`'s orders at 08:00 on day 1: four houses, which go to the households in the order they
 * stand. `scripts/births.ts` plays the same commands in `src/sim` and prints each dawn's draws and births, and the
 * scenario checks the page against it. With `?food=200` every household is fed: Merek and Elsi have a child at the dawn
 * of day 4, while Dorran and Nella, whose draw falls under the chance too, still live at the camp; at the dawn of day 5
 * the house of 5 and the woman of 40 draw under the chance in their houses and have none; at the dawn of day 6 Dorran
 * and Nella have a child in their own house. A page with the camp's own 24 food has the same orders, and there Dorran
 * and Nella moved into an empty house and are hungry at that dawn, and have none.
 */
const BIRTHS_SCRIPT = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/births.ts');
const BIRTHS_SETTLERS = 'm30,w28@6;m32,w30,w8,m6,w3@6;m33,w39@6;m29,w27@6';
const BIRTHS_FED = '200';
/**
 * The roof of the house in each site slot of `FIREWOOD_YEAR_START`, whose houses are slots 3 to 6, at `HIDES_YEAR_VIEW`:
 * `aim.ts` puts a point 2 m over each house's tile there. A click on the tile itself can take the camp's fire or the
 * lodge beside it.
 */
const BIRTH_HOUSES = { 3: { x: 527, y: 241 }, 4: { x: 474, y: 237 }, 5: { x: 493, y: 291 }, 6: { x: 564, y: 261 } };
/** Wheel pixels in over a house, so a child by its door stands apart from its parents. */
const BIRTHS_CLOSER = -500;
/** Pixels from a tunic's middle at which a click can find a child that stands beside an adult, at `BIRTHS_CLOSER`. */
const CHILD_REACH = 10;
/** At `BIRTHS_CLOSER` over the house of Merek and Elsi, the house, its doors, and the news log below them. */
const BIRTHS_CLIP = { crop: { x: 320, y: 150, width: 480, height: 340 }, width: 480, colors: 64 };
const BIRTH_DAWNS = { first: 3, full: 4, second: 5 };

function birthsDriver(session) {
  const { reads, text, tunics, click, uiBoxes, apart } = selectionDriver(session);
  const { stockpiles, lines } = hungerDriver(session);
  const expected = (food) => {
    const run = spawnSync('bun', [BIRTHS_SCRIPT, BIRTHS_SETTLERS, food, String(BIRTH_DAWNS.second)], { cwd: ROOT, encoding: 'utf8' });
    if (run.status !== 0) fail(`births.ts failed: ${run.stderr}`);
    return JSON.parse(run.stdout);
  };
  const counts = (page) =>
    stockpiles(page).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
      return { children: rows.Children, adults: Number(rows['Settlers with a job']) + Number(rows['Settlers with no job']) };
    });
  /** Selects the house in `slot` by the pixel its order clicked, and returns its panel. */
  const house = async (page, slot) => {
    const read = await click(page, BIRTH_HOUSES[slot]);
    await page.keyboard.press('Escape');
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    return read;
  };
  /** Wheels the view `wheel` pixels in over the house in `slot`, or back out with the opposite wheel. */
  const closer = async (page, slot, wheel) => {
    await page.mouse.move(BIRTH_HOUSES[slot].x, BIRTH_HOUSES[slot].y);
    await page.mouse.wheel(0, wheel);
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
  };
  /**
   * Clicks the `most` tunics of a paused frame nearest the house in `slot`, the nearest first, until a panel titled `title` opens. A child
   * beside an adult joins the adult's spot, so each spot is tried at its middle and `CHILD_REACH` pixels to each side.
   */
  const selectTitled = async (page, title, slot, label, most = 16) => {
    const png = await session.screenshot(page, label);
    const near = BIRTH_HOUSES[slot];
    const spots = (await tunics(page, png)).sort((a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y));
    const tried = [];
    for (const spot of spots.slice(0, most)) {
      for (const [dx, dy] of [[0, 0], [CHILD_REACH, 0], [-CHILD_REACH, 0], [0, CHILD_REACH], [0, -CHILD_REACH]]) {
        const read = await click(page, { x: spot.x + dx, y: spot.y + dy });
        tried.push(read?.title ?? 'nothing');
        if (read?.title === title) return { read, tried };
      }
    }
    return { read: null, tried };
  };
  /** Steps the paused clock a minute at a time from `from` to `until`, and returns every news line with the stop it was first read at. */
  const listen = async (page, from, until) => {
    await session.reach(page, from);
    const heard = new Map();
    await session.runUntil(
      page,
      async () => {
        for (const line of await lines(page)) if (!heard.has(line)) heard.set(line, clockText(await session.gameMinutes(page)));
        return null;
      },
      { every: 1, until },
    );
    return heard;
  };
  return { reads, text, click, uiBoxes, apart, expected, counts, house, closer, selectTitled, listen };
}

SCENARIOS.births = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, click, uiBoxes, apart, expected, counts, house, closer, selectTitled, listen } = birthsDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const fed = expected(BIRTHS_FED);
  const hungry = expected('-');
  const dawn = (run, number) => run.find((entry) => entry.dawn === number);
  const household = (run, number, h) => dawn(run, number).households.find((entry) => entry.household === h);
  const cases = {
    birth: dawn(fed, BIRTH_DAWNS.first).born.find((child) => child.household === 1),
    camp: household(fed, BIRTH_DAWNS.first, 4),
    full: household(fed, BIRTH_DAWNS.full, 2),
    old: household(fed, BIRTH_DAWNS.full, 3),
    second: dawn(fed, BIRTH_DAWNS.second).born.find((child) => child.household === 4),
    hungry: household(hungry, BIRTH_DAWNS.second, 4),
  };
  session.check(
    'in src/sim the same commands give this page its cases: a child of household 1 at the dawn of day 4, while household 4 draws under the chance at the camp; household 2 in a house of 5 and household 3 with a woman of 40, both fed, draw under it at the dawn of day 5; with the camp\'s own food household 4 is hungry in its house when it draws under it at the dawn of day 6',
    Boolean(cases.birth && cases.second) &&
      cases.camp.slot === -1 && cases.camp.lucky && cases.camp.wanting === 0 &&
      cases.full.slot >= 0 && cases.full.living === 5 && cases.full.lucky && cases.full.wanting === 0 &&
      cases.old.slot >= 0 && cases.old.woman === 40 && cases.old.lucky && cases.old.wanting === 0 && cases.old.living < 5 &&
      cases.hungry.slot >= 0 && cases.hungry.living < 5 && cases.hungry.lucky && cases.hungry.wanting > 0 && cases.hungry.woman < 40 && dawn(hungry, BIRTH_DAWNS.second).born.length === 0,
    JSON.stringify(cases),
  );

  const player = await session.open(CLIP, { search: `?seed=7&food=${BIRTHS_FED}&settlers=${BIRTHS_SETTLERS}`, clock: 'player' });
  await session.pause(player.page);
  const playerCounts = await counts(player.page);
  session.check("a player's page, without clock=paused, ignores the settlers setting: it opens with the seed's 8 settlers and no child", playerCounts.children === '0' && playerCounts.adults === 8, JSON.stringify(playerCounts));
  await player.context.close();
  seen.push(...player.errors);

  const a = await session.open(CLIP, { record: true, search: `?seed=7&food=${BIRTHS_FED}&settlers=${BIRTHS_SETTLERS}`, clock: 'paused' });
  const { page } = a;
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const opening = await counts(page);
  session.check('the settlers setting opens the map with its 8 settlers and the 3 children after the couple of household 2, counted apart from the settlers with a job and without one', opening.children === '3' && opening.adults === 8, JSON.stringify(opening));
  const wrong = await giveYearOrders(session, page, FIREWOOD_YEAR_START, said);
  session.check(`at ${await at(page)} the year's ${FIREWOOD_YEAR_START.length} orders are given, each as its status line says`, wrong.length === 0, wrong.join(' | ') || 'all said');

  const first = dawn(fed, BIRTH_DAWNS.first);
  const firstStop = clockMinutes(first.stop);
  const clipFrom = clockAt(firstStop - 10);
  await session.reach(page, clipFrom);
  await closer(page, 6, BIRTHS_CLOSER);
  const from = a.since();
  const heard = await listen(page, clipFrom, clockAt(firstStop + 2));
  const bornLine = `${first.news}. ${cases.birth.name} was born to Merek and Elsi.`;
  session.check(`the news says "${bornLine}" at the dawn the draw gives`, heard.get(bornLine) === clockText(firstStop), [...heard.entries()].map(([line, when]) => `"${line}" by ${when}`).join('; ') || 'nothing');
  session.check(
    `no line names a birth to Dorran and Nella at that dawn, though their draw falls under the chance: they live at the camp`,
    ![...heard.keys()].some((line) => line.includes('Dorran and Nella')),
    [...heard.keys()].join('; '),
  );
  const afterFirst = await counts(page);
  session.check(`at ${await at(page)} the top-left panel counts 4 children and still 8 settlers with a job or without one`, afterFirst.children === '4' && afterFirst.adults === 8, JSON.stringify(afterFirst));
  await session.reach(page, clockAt(firstStop + 30));
  await session.screenshot(page, 'births-dawn');
  const to = a.since();

  await session.reach(page, { day: 4, time: '09:00' });
  const childTitle = `${cases.birth.name}, ${cases.birth.girl ? 'daughter' : 'son'} of Merek and Elsi`;
  const found = await selectTitled(page, childTitle, 6, 'births-child-aim');
  const child = found.read;
  session.check(
    `at ${await at(page)} a click by the house of Merek and Elsi selects the child, whose panel says it is a child who works at 10, its sex and age 0, its household, and that it plays by the house`,
    child?.rows.Job === 'Child, works at 10' && child.rows['Sex and age'] === `${cases.birth.girl ? 'Girl' : 'Boy'}, 0` && child.rows.Household === 'Merek and Elsi, 1 child' &&
      child.rows.Home === 'A house' && child.rows.Doing === 'Playing by the house' && child.rows['Missed meals'] === 'None',
    child ? text(child) : `tried ${found.tried.join(', ')}`,
  );
  await session.screenshot(page, 'births-child-panel');
  for (const size of READY_SIZES) {
    await page.setViewportSize(size);
    await session.settle(page);
    await session.still(page);
    const { ok, detail } = apart(await uiBoxes(page));
    session.check(`at ${size.width}x${size.height} the child's panel covers no other panel`, ok, detail);
    await session.screenshot(page, `births-child-panel-${size.width}x${size.height}`);
  }
  await page.setViewportSize(CLIP);
  await session.settle(page);
  await session.reach(page, { day: 4, time: '22:00' });
  const night = await reads(page);
  session.check(`at ${await at(page)} the child is inside with its household and ate at dusk`, night?.title === childTitle && night.rows.Doing === 'At home' && night.rows['Missed meals'] === 'None', text(night));
  await page.keyboard.press('Escape');
  await closer(page, 6, -BIRTHS_CLOSER);
  const home = await house(page, 6);
  session.check(`the house of Merek and Elsi reads its household as its couple and one child`, home?.title === 'House' && home.rows.Household === 'Merek and Elsi, 1 child', text(home));

  const full = dawn(fed, BIRTH_DAWNS.full);
  const fullHeard = await listen(page, clockAt(clockMinutes(full.stop) - 2), clockAt(clockMinutes(full.stop) + 1));
  const ofFive = await house(page, cases.full.slot);
  const ofForty = await house(page, cases.old.slot);
  session.check(
    `at the dawn of day 5 no child is born to the house of 5, which reads "Ulvar and Ysa, 3 children", nor to Jorrin and Fenna, whose woman is 40, though both draw under the chance and are fed`,
    ![...fullHeard.keys()].some((line) => line.includes('was born')) && ofFive?.rows.Household === 'Ulvar and Ysa, 3 children' && ofForty?.rows.Household === 'Jorrin and Fenna',
    `${text(ofFive)} | ${text(ofForty)} | heard ${[...fullHeard.keys()].join('; ') || 'nothing'}`,
  );
  await session.screenshot(page, 'births-house-of-five');

  const second = dawn(fed, BIRTH_DAWNS.second);
  const secondHeard = await listen(page, clockAt(clockMinutes(second.stop) - 2), clockAt(clockMinutes(second.stop) + 1));
  const secondLine = `${second.news}. ${cases.second.name} was born to Dorran and Nella.`;
  const theirs = await house(page, cases.hungry.slot);
  session.check(`at the dawn of day 6, fed and in their own house, Dorran and Nella have a child: "${secondLine}"`, secondHeard.has(secondLine) && theirs?.rows.Household === 'Dorran and Nella, 1 child', `${text(theirs)} | heard ${[...secondHeard.keys()].join('; ') || 'nothing'}`);
  await session.reach(page, { day: 6, time: '09:00' });
  const byDay = await click(page, BIRTH_HOUSES[6]);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  await session.screenshot(page, 'births-house-panel');
  session.check(`at ${await at(page)} the house of Merek and Elsi still reads its couple and one child`, byDay?.title === 'House' && byDay.rows.Household === 'Merek and Elsi, 1 child', text(byDay));
  await session.finishClips(a.context, page, [{ label: 'births-dawn', from, to, ...BIRTHS_CLIP }]);
  seen.push(...a.errors);

  const b = await session.open(CLIP, { search: `?seed=7&settlers=${BIRTHS_SETTLERS}`, clock: 'paused' });
  await takeForageView(session, b.page, HIDES_YEAR_VIEW);
  const wrongB = await giveYearOrders(session, b.page, FIREWOOD_YEAR_START, said);
  if (wrongB.length > 0) fail(`the orders of the page with the camp's own food went wrong: ${wrongB.join(' | ')}`);
  const hungryHeard = await listen(b.page, { day: 5, time: '17:00' }, clockAt(clockMinutes(second.stop) + 1));
  const kept = await house(b.page, cases.hungry.slot);
  session.check(
    `with the camp's own 24 food, Dorran and Nella went hungry in the house they moved into, and at the dawn of day 6 they have no child, though their draw falls under the chance`,
    [...hungryHeard.keys()].some((line) => / went hungry\.$/.test(line) && /Dorran|Nella/.test(line)) && ![...hungryHeard.keys()].some((line) => line.includes('born to Dorran')) && kept?.rows.Household === 'Dorran and Nella',
    `${text(kept)} | heard ${[...hungryHeard.entries()].map(([line, when]) => `"${line}" by ${when}`).join('; ') || 'nothing'}`,
  );
  await session.screenshot(b.page, 'births-hungry-house');
  await b.context.close();
  seen.push(...b.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * The growing-up scenario. On seed 7 the `settlers` setting states four households, each a couple and a child of 9, fed
 * with `?food=200`, and the page gives `firewood-year`'s orders at 08:00 on day 1. Every child turns 10 at 17:36 on day 3
 * and starts to work at the dawn of day 4. The house of Merek and Elsi stands on day 3, so their son plays by its door
 * that evening, and the houses of the others stand on day 4. No household has seen a dawn before the first tick, so no
 * child is born before the dawn of day 8. `scripts/births.ts` plays the same commands in `src/sim` and prints who starts
 * to work at each dawn.
 */
const GROWING_SETTLERS = 'm30,w28,m9;m32,w30,w9;m33,w31,m9;m29,w27,w9';
const GROWING_DAWN = 3;
const GROWING_STOPS = { before: { day: 3, time: '15:00' }, tree: { day: 4, time: '12:00' }, autumn: { day: 7, time: '09:00' } };
/**
 * The clip's view: from `HIDES_YEAR_VIEW` a drag of `pan` brings the point midway between the house of Merek and Elsi on
 * tile (129, 122) and the tree their son chops on day 4 on tile (145, 119) to the middle, and the wheel takes it closer.
 * `aim.ts` puts the two tiles at (366, 246) and (627, 285) there, clear of the panels.
 */
const GROWING_VIEW = { pan: { x: -148, y: -3 }, wheel: -300 };
/** The whole page, so the clip holds the top-left counts, the son's panel, and the news log beside the house and the tree, with one frame of every 6 the run drew. */
const GROWING_CLIP = { width: 640, colors: 64, decimate: true, speed: 6 };
/** The names of a news line, as the game lists up to eight: `Sten`, `Sten and Tilde`, `Sten, Tilde and Tobin`. */
const namesInNews = (names) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

SCENARIOS['growing-up'] = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, uiBoxes, apart, counts, closer, selectTitled, listen } = birthsDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const run = spawnSync('bun', [BIRTHS_SCRIPT, GROWING_SETTLERS, BIRTHS_FED, String(GROWING_DAWN)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`births.ts failed: ${run.stderr}`);
  const dawn = JSON.parse(run.stdout).find((entry) => entry.dawn === GROWING_DAWN);
  const son = dawn.started.find((child) => child.household === 1);
  session.check(
    'in src/sim the four children of 9 start to work at the dawn of day 4, when only the house of Merek and Elsi stands, and nobody is born',
    dawn.news === 'Day 4, 03:36' && dawn.started.length === 4 && Boolean(son) && !son.girl && dawn.households[0].slot === 6 &&
      dawn.households.slice(1).every((household) => household.slot === -1) && dawn.born.length === 0,
    JSON.stringify(dawn),
  );
  const title = `${son.name}, son of Merek and Elsi`;
  const startedLine = `${dawn.news}. ${namesInNews(dawn.started.map((child) => child.name))} started to work.`;

  const a = await session.open(CLIP, { record: true, search: `?seed=7&food=${BIRTHS_FED}&settlers=${GROWING_SETTLERS}`, clock: 'paused' });
  const { page } = a;
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const opening = await counts(page);
  session.check('the settlers setting opens the map with 8 settlers and 4 children of 9', opening.children === '4' && opening.adults === 8, JSON.stringify(opening));
  const wrong = await giveYearOrders(session, page, FIREWOOD_YEAR_START, said);
  session.check(`at ${await at(page)} the year's ${FIREWOOD_YEAR_START.length} orders are given, each as its status line says`, wrong.length === 0, wrong.join(' | ') || 'all said');

  await session.reach(page, GROWING_STOPS.before);
  await closer(page, 6, BIRTHS_CLOSER);
  const found = await selectTitled(page, title, 6, 'growing-up-before-aim');
  const before = found.read;
  session.check(
    `at ${await at(page)} on the day before, the son of Merek and Elsi plays by their house's door: a child who works at 10, a boy of 9`,
    before?.rows.Job === 'Child, works at 10' && before.rows['Sex and age'] === 'Boy, 9' && before.rows.Doing === 'Playing by the house' && before.rows.Home === 'A house',
    before ? text(before) : `tried ${found.tried.join(', ')}`,
  );
  await session.screenshot(page, 'growing-up-before-panel');
  await closer(page, 6, -BIRTHS_CLOSER);
  const middle = { x: CLIP.width / 2, y: CLIP.height / 2 };
  const panFrom = { x: middle.x - GROWING_VIEW.pan.x / 2, y: middle.y - GROWING_VIEW.pan.y / 2 };
  await session.drag(page, panFrom, { x: panFrom.x + GROWING_VIEW.pan.x, y: panFrom.y + GROWING_VIEW.pan.y }, 'left');
  await session.still(page);
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.wheel(0, GROWING_VIEW.wheel);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const from = a.since();

  const dawnStop = clockMinutes(dawn.stop);
  const heard = await listen(page, clockAt(dawnStop - 2), clockAt(dawnStop + 1));
  session.check(`the news says "${startedLine}" at the dawn of day 4`, heard.get(startedLine) === clockText(dawnStop), [...heard.entries()].map(([line, when]) => `"${line}" by ${when}`).join('; ') || 'nothing');
  const afterDawn = await counts(page);
  session.check(`at ${await at(page)} the top-left panel counts 0 children and 12 settlers with a job or without one`, afterDawn.children === '0' && afterDawn.adults === 12, JSON.stringify(afterDawn));
  const started = await reads(page);
  session.check(
    `at ${await at(page)} his panel keeps his parents in its title, has no job, and reads a boy of 10`,
    started?.title === title && started.rows.Job === 'None' && started.rows['Sex and age'] === 'Boy, 10',
    text(started),
  );
  const atTree = await session.runUntil(
    page,
    async () => {
      const read = await reads(page);
      return read?.rows.Doing === 'Chopping a tree' ? read : null;
    },
    { every: 5, until: GROWING_STOPS.tree },
  );
  session.check(`on the day after, by ${await at(page)}, he chops a tree marked for the houses`, atTree?.title === title, atTree ? text(atTree) : 'not by the stop');
  await session.screenshot(page, 'growing-up-at-tree');
  const to = a.since();
  await session.screenshot(page, 'growing-up-after-panel');
  for (const size of READY_SIZES) {
    await page.setViewportSize(size);
    await session.settle(page);
    await session.still(page);
    const { ok, detail } = apart(await uiBoxes(page));
    session.check(`at ${size.width}x${size.height} his panel covers no other panel`, ok, detail);
    await session.screenshot(page, `growing-up-after-panel-${size.width}x${size.height}`);
  }
  await page.setViewportSize(CLIP);
  await session.settle(page);

  await session.reach(page, GROWING_STOPS.autumn);
  const readiness = await page.getByRole('status', { name: 'Winter readiness', includeHidden: true }).evaluate((node) => {
    const rows = {};
    for (const name of node.querySelectorAll('dt')) rows[name.textContent.trim()] = name.nextElementSibling?.textContent.trim() ?? '';
    return { shown: !node.hidden, rows };
  });
  session.check(`at ${await at(page)}, the first autumn, the readiness panel counts the 12 who work among the settlers who can wear clothing`, readiness.shown && /^\d+ of 12$/.test(readiness.rows['Settlers in clothing'] ?? ''), JSON.stringify(readiness));
  await session.finishClips(a.context, page, [{ label: 'growing-up', from, to, ...GROWING_CLIP }]);
  seen.push(...a.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

const PAIRING_SCRIPT = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/pairing.ts');
/** Two households whose children are 14, so they turn 16 at 03:12 on day 6 and pair at its dawn, when the third house stands empty. Every woman is 40 or older, so no child is born. */
const PAIRING_MOVE = 'm44,w42,m14@6;m45,w43,w14@6';
/** The same households with children of 17 and 16, who pair at the first dawn, at the camp, before any house stands. */
const PAIRING_CAMP = 'm44,w42,m17@6;m45,w43,w16@6';
/**
 * Six single settlers in three households, each household's couple their parents: a daughter of 18 and a son of 18, a
 * daughter of 18 and a son of 19, and a daughter of 16 and a son of 17. Ids 2, 3, 6, 7, 10, and 11.
 */
const PAIRING_SIX = 'm50,w48,w18,m18@6;m51,w49,w18,m19@6;m52,w50,w16,m17@6';
/**
 * The pairings the rule gives the six, by id, worked by hand. The women of 18, ids 2 and 6, go first, the lower id
 * first. Id 2's brother, 3, is nearest her in age and cannot pair with her; 7, of 19, and 11, of 17, are as near, and
 * the older, 7, is hers. Id 6 takes 3, of 18. Id 10, of 16, is left only her brother, 11, and stays single.
 */
const PAIRING_SIX_RULE = [{ woman: 2, man: 7 }, { woman: 6, man: 3 }];
const PAIRING_SIX_SINGLE = [10, 11];
const PAIRING_FOOD = '200';
/** The house slots of the move page, by the order they stand: Merek and Elsi's, Ulvar and Ysa's, and the third. */
const PAIRING_HOUSES = { first: 3, second: 6, third: 5 };
/** At `BIRTHS_CLOSER` over the third house, the three houses, the selection panel at the bottom left, and the news log. */
const PAIRING_CLIP = { crop: { x: 0, y: 100, width: 800, height: 440 }, width: 640, colors: 64, decimate: true };
/**
 * Three households, the first two with a child of 14 and the third a couple, so the three houses of `PAIRING_ROOF_ORDERS`
 * are theirs before the children are 16 at the dawn of day 6, and no house stands empty then. Every woman is 40 or older.
 */
const PAIRING_ROOF = 'm44,w42,m14@6;m45,w43,w14@6;m46,w44@6';
/** `FIREWOOD_YEAR_START` up to its fourth house, and that house with its chop orders, which the roof page gives later. */
const PAIRING_ROOF_ORDERS = FIREWOOD_YEAR_START.slice(0, FIREWOOD_YEAR_START.findLastIndex(([key]) => key === 'KeyH'));
const PAIRING_ROOF_LATE = FIREWOOD_YEAR_START.slice(PAIRING_ROOF_ORDERS.length);
/** The roof page gives the fourth house at this minute, after the dusk of the pairing's day. */
const PAIRING_ROOF_LATE_AT = { day: 7, time: '08:00' };
/** The roof page's houses by site slot, as `pairing.ts` gives them with the fourth house held back. */
const PAIRING_ROOF_HOUSES = { first: 3, second: 5, third: 4, fourth: 6 };
/** The dusk the roof pages watch, from before nightfall at 20:24 to after Sten, a hunter far out, goes in at 21:59. Tilde goes in at 20:59. */
const PAIRING_ROOF_DUSK = { from: { day: 6, time: '20:10' }, until: { day: 6, time: '22:05' } };
/** The whole page with the clock and the news log, so the two walking home are in the picture with the minute. */
const PAIRING_ROOF_CLIP = { width: 640, colors: 64, decimate: true };

/**
 * Two households in which nobody is single but Pell, 24, the son of the second. Merek's span of 46 ends at the dawn of
 * day 6, so Elsi, 44 by then, is widowed at that dawn with her two children and her house, and the rule pairs her with
 * Pell, 26, at it, before the births. Every woman is 40 or older, so no child is born.
 */
const PAIRING_WIDOW = 'm44:46,w42,w8,m6@6;m50,w48,m24@6';
/** The widow page's houses by site slot: Merek and Elsi's, finished at 16:59 on day 5, and Pell's parents', at 18:21. */
const PAIRING_WIDOW_HOUSES = { hers: 5, his: 6 };
/**
 * The widow page's stops. Until the dawn of day 6 a build with the rule and one without it play the same, so the page
 * opens Elsi's panel at 09:00 on day 1 and Pell's at 20:00 on day 5, where both builds find them, and holds each open
 * to the readings of day 6. At 09:00 on day 6 Elsi forages far out on `main`, out of the view.
 */
const PAIRING_WIDOW_STOPS = { widow: { day: 1, time: '09:00' }, houses: { day: 5, time: '19:30' }, single: { day: 5, time: '20:00' }, panels: { day: 6, time: '09:00' } };
/** Tunics the widow page tries at each of its selections, nearest Elsi's house first. */
const PAIRING_WIDOW_SPOTS = 60;
/** The dusk the widow page watches, from before nightfall at 20:24 to after the household is in. */
const PAIRING_WIDOW_DUSK = { from: { day: 6, time: '20:10' }, until: { day: 6, time: '22:05' } };

SCENARIOS.pairing = async (session) => {
  const seen = [];
  const { said } = siteDriver(session);
  const { reads, text, click, uiBoxes, apart, counts, closer, selectTitled, listen } = birthsDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const expected = (settlers, food, dawns, late) => {
    const run = spawnSync('bun', [PAIRING_SCRIPT, settlers, food, String(dawns), ...(late ? [String(late.day), late.time] : [])], { cwd: ROOT, encoding: 'utf8' });
    if (run.status !== 0) fail(`pairing.ts failed: ${run.stderr}`);
    return JSON.parse(run.stdout);
  };
  const paired = (run) => run.dawns.find((dawn) => dawn.pairings.length > 0);
  const coupleOf = ({ man, woman }) => `${man.name} and ${woman.name}`;
  /** Selects the house in `slot`, saves the page with its panel as `label`, and returns the panel. */
  const housePanel = async (page, slot, label) => {
    const read = await click(page, BIRTH_HOUSES[slot]);
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
    await session.screenshot(page, label);
    await page.keyboard.press('Escape');
    return read;
  };

  const six = expected(PAIRING_SIX, '-', 2);
  const sixDawn = paired(six);
  const byRule = sixDawn?.pairings.map(({ woman, man }) => ({ woman: woman.id, man: man.id }));
  session.check(
    'in src/sim the six single settlers pair at the first dawn as the rule gives: the women of 18 by the lower id first, the older of two men as near, never a brother, and the woman of 16 left single with only her brother',
    JSON.stringify(byRule) === JSON.stringify(PAIRING_SIX_RULE) && JSON.stringify(sixDawn.singles.map(({ id }) => id)) === JSON.stringify(PAIRING_SIX_SINGLE) && sixDawn.dawn === 1 && sixDawn.pairings.every(({ household }, at) => household === 4 + at),
    JSON.stringify({ pairings: sixDawn?.pairings ?? null, singles: sixDawn?.singles ?? null }),
  );
  const move = expected(PAIRING_MOVE, PAIRING_FOOD, 6);
  const moveDawn = paired(move);
  const pair = moveDawn?.pairings[0];
  const third = move.houses[2];
  session.check(
    "in src/sim the move page's 14-year-olds pair at the dawn of day 6 and take at once the third house, which stands empty since day 5",
    moveDawn?.news === 'Day 6, 03:36' && moveDawn.pairings.length === 1 && pair.household === 3 && pair.slot === PAIRING_HOUSES.third && third?.slot === PAIRING_HOUSES.third &&
      move.houses[0].slot === PAIRING_HOUSES.first && move.houses[1].slot === PAIRING_HOUSES.second,
    JSON.stringify({ houses: move.houses, pairings: moveDawn?.pairings ?? null }),
  );
  const camp = expected(PAIRING_CAMP, PAIRING_FOOD, 5);
  const campDawn = paired(camp);
  session.check(
    "in src/sim the camp page's children of 17 and 16 pair at the first dawn with no house standing, and move into the third house when it is finished",
    campDawn?.dawn === 1 && campDawn.pairings[0].slot === -1 && camp.dawns.at(-1).households[2].slot === camp.houses[2]?.slot,
    JSON.stringify({ houses: camp.houses, pairings: campDawn?.pairings ?? null, last: camp.dawns.at(-1).households }),
  );

  const player = await session.open(CLIP, { search: `?seed=7&food=${PAIRING_FOOD}&settlers=${PAIRING_SIX}`, clock: 'player' });
  await session.pause(player.page);
  const playerCounts = await counts(player.page);
  session.check("a player's page, without clock=paused, ignores the settlers setting: it opens with the seed's 8 settlers", playerCounts.children === '0' && playerCounts.adults === 8, JSON.stringify(playerCounts));
  await player.context.close();
  seen.push(...player.errors);

  const sixPage = await session.open(CLIP, { search: `?seed=7&settlers=${PAIRING_SIX}`, clock: 'paused' });
  await takeForageView(session, sixPage.page, HIDES_YEAR_VIEW);
  const sixHeard = await listen(sixPage.page, clockAt(clockMinutes(sixDawn.stop) - 3), clockAt(clockMinutes(sixDawn.stop) + 2));
  const sixLine = `${sixDawn.news}. ${coupleOf(sixDawn.pairings[0])} formed a household, and so did ${coupleOf(sixDawn.pairings[1])}.`;
  session.check(
    `the page's news names the couples in the order of the rule: "${sixLine}"`,
    sixHeard.get(sixLine) === clockText(clockMinutes(sixDawn.stop)) && [...sixHeard.keys()].filter((line) => line.includes('formed')).length === 1,
    [...sixHeard.entries()].map(([line, when]) => `"${line}" by ${when}`).join('; ') || 'nothing',
  );
  await session.still(sixPage.page);
  await session.screenshot(sixPage.page, 'pairing-six-news');
  await sixPage.context.close();
  seen.push(...sixPage.errors);

  const a = await session.open(CLIP, { record: true, search: `?seed=7&food=${PAIRING_FOOD}&settlers=${PAIRING_MOVE}`, clock: 'paused' });
  const { page } = a;
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const opening = await counts(page);
  session.check('the settlers setting opens the map with its 6 settlers, the 14-year-olds among the settlers with a job or without one, and no child', opening.children === '0' && opening.adults === 6, JSON.stringify(opening));
  const wrong = await giveYearOrders(session, page, FIREWOOD_YEAR_START, said);
  session.check(`at ${await at(page)} the year's ${FIREWOOD_YEAR_START.length} orders are given, each as its status line says`, wrong.length === 0, wrong.join(' | ') || 'all said');

  await session.reach(page, { day: 5, time: '22:00' });
  const parents = move.dawns.at(-1).households;
  const [firstCouple, secondCouple] = [parents[0].couple, parents[1].couple];
  const before = {
    first: await housePanel(page, PAIRING_HOUSES.first, 'pairing-first-house-before'),
    second: await housePanel(page, PAIRING_HOUSES.second, 'pairing-second-house-before'),
    third: await housePanel(page, PAIRING_HOUSES.third, 'pairing-third-house-before'),
  };
  session.check(
    `at ${await at(page)}, the night before the pairing, each parents' house counts its single child among its people, and the third house stands empty`,
    before.first?.rows.Household === `${firstCouple}, 1 child` && before.second?.rows.Household === `${secondCouple}, 1 child` && before.third?.title === 'House' && before.third.rows.Household === 'Nobody',
    `${text(before.first)} | ${text(before.second)} | ${text(before.third)}`,
  );

  const stop = clockMinutes(moveDawn.stop);
  const dawnFrom = clockAt(stop - 10);
  await session.reach(page, dawnFrom);
  await click(page, BIRTH_HOUSES[PAIRING_HOUSES.third]);
  await closer(page, PAIRING_HOUSES.third, BIRTHS_CLOSER);
  const dawnStart = a.since();
  const heard = await listen(page, dawnFrom, clockAt(stop + 3));
  const line = `${moveDawn.news}. ${coupleOf(pair)} formed a household.`;
  session.check(`the news says "${line}" at the dawn the rule gives`, heard.get(line) === clockText(stop), [...heard.entries()].map(([words, when]) => `"${words}" by ${when}`).join('; ') || 'nothing');
  await session.reach(page, clockAt(stop + 20));
  const watched = await reads(page);
  session.check(
    `the third house's panel, open through the dawn, reads the new household at ${await at(page)}`,
    watched?.title === 'House' && watched.rows.Household === coupleOf(pair),
    text(watched),
  );
  const dawnEnd = a.since();
  await page.keyboard.press('Escape');
  await closer(page, PAIRING_HOUSES.third, -BIRTHS_CLOSER);
  const after = {
    first: await housePanel(page, PAIRING_HOUSES.first, 'pairing-first-house-after'),
    second: await housePanel(page, PAIRING_HOUSES.second, 'pairing-second-house-after'),
    third: await housePanel(page, PAIRING_HOUSES.third, 'pairing-third-house-after'),
  };
  session.check(
    `at ${await at(page)} the parents' houses count one member fewer, and the third house reads the new household by its couple`,
    after.first?.rows.Household === firstCouple && after.second?.rows.Household === secondCouple && after.third?.rows.Household === coupleOf(pair),
    `${text(after.first)} | ${text(after.second)} | ${text(after.third)}`,
  );

  await session.reach(page, { day: 6, time: '09:00' });
  const manTitle = `${pair.man.name}, son of ${firstCouple}`;
  const found = await selectTitled(page, manTitle, PAIRING_HOUSES.third, 'pairing-settler-aim');
  const man = found.read;
  session.check(
    `at ${await at(page)} the panel of ${pair.man.name} keeps his parents in its title and reads his new household and its house`,
    man?.rows.Household === coupleOf(pair) && man.rows.Home === 'A house' && man.rows['Sex and age'] === 'Man, 16',
    man ? text(man) : `tried ${found.tried.join(', ')}`,
  );
  await session.screenshot(page, 'pairing-settler-panel');
  for (const size of READY_SIZES) {
    await page.setViewportSize(size);
    await session.settle(page);
    await session.still(page);
    const { ok, detail } = apart(await uiBoxes(page));
    session.check(`at ${size.width}x${size.height} the panel of a settler of a new household covers no other panel`, ok, detail);
    await session.screenshot(page, `pairing-settler-panel-${size.width}x${size.height}`);
  }
  await page.setViewportSize(CLIP);
  await session.settle(page);

  await session.reach(page, { day: 6, time: '20:10' });
  await closer(page, PAIRING_HOUSES.third, BIRTHS_CLOSER);
  const duskStart = a.since();
  const home = await session.runUntil(
    page,
    async () => {
      const read = await reads(page);
      return read?.rows.Doing === 'At home' ? { read, at: await at(page) } : null;
    },
    { every: 1, until: { day: 6, time: '21:30' } },
  );
  await session.reach(page, clockAt(clockMinutes({ day: 6, time: '21:30' })));
  await session.screenshot(page, 'pairing-dusk');
  const duskEnd = a.since();
  session.check(
    `at the dusk of day 6 ${pair.man.name} goes in to the third house, his household's own, and eats there`,
    home !== null && home.read.rows['Missed meals'] === 'None',
    home ? `${text(home.read)} by ${home.at}` : 'never at home by 21:30',
  );
  await session.finishClips(a.context, page, [{ label: 'pairing-dawn-to-dusk', spans: [[dawnStart, dawnEnd], [duskStart, duskEnd]], ...PAIRING_CLIP }]);
  seen.push(...a.errors);

  const b = await session.open(CLIP, { search: `?seed=7&food=${PAIRING_FOOD}&settlers=${PAIRING_CAMP}`, clock: 'paused' });
  await takeForageView(session, b.page, HIDES_YEAR_VIEW);
  const wrongB = await giveYearOrders(session, b.page, FIREWOOD_YEAR_START, said);
  if (wrongB.length > 0) fail(`the orders of the camp page went wrong: ${wrongB.join(' | ')}`);
  const campPair = campDawn.pairings[0];
  const campHeard = await listen(b.page, clockAt(clockMinutes(campDawn.stop) - 2), clockAt(clockMinutes(campDawn.stop) + 1));
  const campLine = `${campDawn.news}. ${coupleOf(campPair)} formed a household.`;
  session.check(`with no house standing, "${campLine}"`, campHeard.has(campLine), [...campHeard.keys()].join('; ') || 'nothing');
  const [day, time] = camp.houses[2].finished.replace('day ', '').split(' ');
  await session.reach(b.page, clockAt(clockMinutes({ day: Number(day), time }) + 5));
  const moved = await housePanel(b.page, camp.houses[2].slot, 'pairing-camp-house');
  session.check(
    `at ${await at(b.page)}, the third house finished, the household that lived at the camp has moved into it`,
    moved?.rows.Household === coupleOf(campPair),
    text(moved),
  );
  await b.context.close();
  seen.push(...b.errors);

  const roof = expected(PAIRING_ROOF, PAIRING_FOOD, 9, PAIRING_ROOF_LATE_AT);
  const roofDawn = paired(roof);
  const roofPair = roofDawn?.pairings[0];
  const fourth = roof.houses[3];
  const finishedBefore = (finished, dawn) => clockMinutes({ day: Number(finished.split(' ')[1]), time: finished.split(' ')[2] }) < clockMinutes(dawn);
  session.check(
    "in src/sim the roof page's 14-year-olds pair at the dawn of day 6, when the three houses are their parents' and the third couple's and none stands empty, and each lives on in its parents' house",
    roofDawn?.news === 'Day 6, 03:36' && roofDawn.pairings.length === 1 && roofPair.household === 4 && roofPair.slot === -1 &&
      roofPair.man.livesIn === PAIRING_ROOF_HOUSES.first && roofPair.woman.livesIn === PAIRING_ROOF_HOUSES.second &&
      roof.houses.slice(0, 3).every((house) => finishedBefore(house.finished, roofDawn.stop)) &&
      JSON.stringify(roofDawn.households.slice(0, 3).map(({ slot }) => slot)) === JSON.stringify([PAIRING_ROOF_HOUSES.first, PAIRING_ROOF_HOUSES.second, PAIRING_ROOF_HOUSES.third]),
    JSON.stringify({ houses: roof.houses, pairings: roofDawn?.pairings ?? null, households: roofDawn?.households ?? null }),
  );
  session.check(
    `in src/sim the fourth house, ordered at ${clockText(clockMinutes(PAIRING_ROOF_LATE_AT))}, is finished after the dusk of day 6, and the new household moves into it`,
    fourth?.slot === PAIRING_ROOF_HOUSES.fourth && !finishedBefore(fourth.finished, PAIRING_ROOF_LATE_AT) && roof.dawns.at(-1).households[3].slot === PAIRING_ROOF_HOUSES.fourth,
    JSON.stringify({ fourth, last: roof.dawns.at(-1).households }),
  );

  const [roofMan, roofWoman] = [roofPair.man.name, roofPair.woman.name];
  const roofCouple = coupleOf(roofPair);
  const [hisParents, herParents] = [roof.dawns.at(-1).households[0].couple, roof.dawns.at(-1).households[1].couple];
  const herTitle = `${roofWoman}, daughter of ${herParents}`;
  const hisTitle = `${roofMan}, son of ${hisParents}`;
  /** Steps the paused clock a minute at a time from the roof page's dusk until the open panel reads `At home`, and returns it with the stop. */
  const goesIn = (page) =>
    session.runUntil(
      page,
      async () => {
        const read = await reads(page);
        return read?.rows.Doing === 'At home' ? { read, at: await at(page) } : null;
      },
      { every: 1, until: PAIRING_ROOF_DUSK.until },
    );
  const wentIn = (found) => found !== null && found.read.rows.Home === "Parents' house" && found.read.rows['Missed meals'] === 'None';

  const c = await session.open(CLIP, { record: true, search: `?seed=7&food=${PAIRING_FOOD}&settlers=${PAIRING_ROOF}`, clock: 'paused' });
  const r = c.page;
  await takeForageView(session, r, HIDES_YEAR_VIEW);
  const wrongC = await giveYearOrders(session, r, PAIRING_ROOF_ORDERS, said);
  session.check(`at ${await at(r)} the roof page's ${PAIRING_ROOF_ORDERS.length} orders, the year's without its fourth house, are given, each as its status line says`, wrongC.length === 0, wrongC.join(' | ') || 'all said');
  const roofStop = clockMinutes(roofDawn.stop);
  const roofFrom = clockAt(roofStop - 10);
  await session.reach(r, roofFrom);
  await click(r, BIRTH_HOUSES[PAIRING_ROOF_HOUSES.second]);
  await r.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const roofDawnStart = c.since();
  const roofHeard = await listen(r, roofFrom, clockAt(roofStop + 3));
  const roofLine = `${roofDawn.news}. ${roofCouple} formed a household.`;
  session.check(`with no house empty, the news says "${roofLine}" at the dawn the rule gives`, roofHeard.get(roofLine) === clockText(roofStop), [...roofHeard.entries()].map(([words, when]) => `"${words}" by ${when}`).join('; ') || 'nothing');
  await session.reach(r, clockAt(roofStop + 20));
  const roofWatched = await reads(r);
  session.check(
    `the house of ${herParents}, open through the dawn, still counts ${roofWoman} among the people who live in it at ${await at(r)}`,
    roofWatched?.title === 'House' && roofWatched.rows.Household === `${herParents}, 1 child`,
    text(roofWatched),
  );
  const roofDawnEnd = c.since();
  await r.keyboard.press('Escape');

  await session.reach(r, { day: 6, time: '09:00' });
  const roofHouse = await housePanel(r, PAIRING_ROOF_HOUSES.second, 'pairing-roof-house-panel');
  session.check(
    `at ${await at(r)} the panel of the house ${roofWoman} lives in reads its household with ${roofWoman} among its children`,
    roofHouse?.rows.Household === `${herParents}, 1 child`,
    text(roofHouse),
  );
  const herFound = await selectTitled(r, herTitle, PAIRING_ROOF_HOUSES.first, 'pairing-roof-settler-aim');
  session.check(
    `at ${await at(r)} the panel of ${roofWoman} reads her new household and that she lives in her parents' house until her own is free`,
    herFound.read?.rows.Household === roofCouple && herFound.read.rows.Home === "Parents' house",
    herFound.read ? text(herFound.read) : `tried ${herFound.tried.join(', ')}`,
  );
  await session.screenshot(r, 'pairing-roof-settler-panel');
  for (const size of READY_SIZES) {
    await r.setViewportSize(size);
    await session.settle(r);
    await session.still(r);
    const { ok, detail } = apart(await uiBoxes(r));
    session.check(`at ${size.width}x${size.height} the panel of a settler who lives in its parents' house covers no other panel`, ok, detail);
  }
  await r.setViewportSize(CLIP);
  await session.settle(r);

  await session.reach(r, PAIRING_ROOF_DUSK.from);
  const roofDuskStart = c.since();
  const herInside = await goesIn(r);
  await session.reach(r, PAIRING_ROOF_DUSK.until);
  await session.screenshot(r, 'pairing-roof-dusk');
  const roofDuskEnd = c.since();
  session.check(
    `at the dusk of day 6 ${roofWoman} goes in to her parents' house and eats there`,
    herFound.read !== null && wentIn(herInside),
    herInside ? `${text(herInside.read)} by ${herInside.at}` : `never at home by ${clockText(clockMinutes(PAIRING_ROOF_DUSK.until))}; ${text(await reads(r))}`,
  );
  await r.keyboard.press('Escape');
  const campTried = [];
  let campRead = null;
  for (const aim of PEOPLE_CAMP_AIMS) {
    campRead = await click(r, aim);
    campTried.push(`${aim.x},${aim.y}: ${campRead?.title ?? 'nothing'}`);
    if (campRead?.title === 'Camp') break;
  }
  await r.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(r);
  await session.screenshot(r, 'pairing-roof-camp-night');
  session.check(
    `at ${await at(r)} the camp's panel counts nobody there`,
    campRead?.title === 'Camp' && campRead.rows['Settlers here'] === '0',
    campRead?.title === 'Camp' ? text(campRead) : campTried.join('; '),
  );
  await r.keyboard.press('Escape');

  await session.reach(r, PAIRING_ROOF_LATE_AT);
  const wrongLate = await giveYearOrders(session, r, PAIRING_ROOF_LATE, said);
  session.check(`at ${await at(r)} the fourth house and its ${PAIRING_ROOF_LATE.length - 1} chop orders are given, each as its status line says`, wrongLate.length === 0, wrongLate.join(' | ') || 'all said');
  const fourthAt = clockMinutes({ day: Number(fourth.finished.split(' ')[1]), time: fourth.finished.split(' ')[2] });
  await session.reach(r, clockAt(fourthAt - 5));
  const moveBefore = await housePanel(r, PAIRING_ROOF_HOUSES.second, 'pairing-roof-move-before');
  await session.reach(r, clockAt(fourthAt + 5));
  const moveAfter = {
    parents: await housePanel(r, PAIRING_ROOF_HOUSES.second, 'pairing-roof-move-after-parents'),
    fourth: await housePanel(r, PAIRING_ROOF_HOUSES.fourth, 'pairing-roof-move-after'),
  };
  session.check(
    `5 minutes before the fourth house is finished ${roofWoman} still lives in her parents' house, and 5 minutes after it her household has moved into the fourth house and her parents' house counts one fewer`,
    moveBefore?.rows.Household === `${herParents}, 1 child` && moveAfter.parents?.rows.Household === herParents && moveAfter.fourth?.title === 'House' && moveAfter.fourth.rows.Household === roofCouple,
    `${text(moveBefore)} | ${text(moveAfter.parents)} | ${text(moveAfter.fourth)}`,
  );
  await session.finishClips(c.context, r, [{ label: 'pairing-roof-dawn-to-dusk', spans: [[roofDawnStart, roofDawnEnd], [roofDuskStart, roofDuskEnd]], ...PAIRING_ROOF_CLIP }]);
  seen.push(...c.errors);

  const d = await session.open(CLIP, { search: `?seed=7&food=${PAIRING_FOOD}&settlers=${PAIRING_ROOF}`, clock: 'paused' });
  const t = d.page;
  await takeForageView(session, t, HIDES_YEAR_VIEW);
  const wrongD = await giveYearOrders(session, t, PAIRING_ROOF_ORDERS, said);
  if (wrongD.length > 0) fail(`the orders of the second roof page went wrong: ${wrongD.join(' | ')}`);
  await session.reach(t, { day: 6, time: '09:00' });
  const hisFound = await selectTitled(t, hisTitle, PAIRING_ROOF_HOUSES.first, 'pairing-roof-his-aim');
  await t.mouse.move(CLIP.width - 5, CLIP.height - 5);
  session.check(
    `at ${await at(t)} the panel of ${roofMan} reads his new household and that he lives in his parents' house`,
    hisFound.read?.rows.Household === roofCouple && hisFound.read.rows.Home === "Parents' house",
    hisFound.read ? text(hisFound.read) : `tried ${hisFound.tried.join(', ')}`,
  );
  await session.reach(t, PAIRING_ROOF_DUSK.from);
  const hisInside = await goesIn(t);
  await session.screenshot(t, 'pairing-roof-his-dusk');
  session.check(
    `at the dusk of day 6 ${roofMan}, who hunts far out, goes in to his parents' house and eats there`,
    hisFound.read !== null && wentIn(hisInside),
    hisInside ? `${text(hisInside.read)} by ${hisInside.at}` : `never at home by ${clockText(clockMinutes(PAIRING_ROOF_DUSK.until))}; ${text(await reads(t))}`,
  );
  await d.context.close();
  seen.push(...d.errors);

  const widow = expected(PAIRING_WIDOW, PAIRING_FOOD, 6);
  const widowDawn = widow.dawns.find((dawn) => dawn.news.startsWith('Day 6,'));
  const again = widowDawn?.pairedAgain?.[0];
  const widowHouses = widow.houses.map(({ slot }) => slot);
  session.check(
    "in src/sim the widow page's Merek dies at the dawn of day 6, and at that dawn his widow Elsi pairs with Pell, who never had a partner, into her household and her house, and no household forms",
    widowDawn?.pairings.length === 0 && widowDawn.pairedAgain?.length === 1 && again.household === 1 && again.slot === PAIRING_WIDOW_HOUSES.hers && again.woman.id === 1 && again.man.left === 2 && again.man.livesIn === PAIRING_WIDOW_HOUSES.hers &&
      widowHouses[0] === PAIRING_WIDOW_HOUSES.hers && widowHouses[1] === PAIRING_WIDOW_HOUSES.his,
    JSON.stringify({ houses: widow.houses, dawn: widowDawn ?? null }),
  );
  const widowNight = widow.dawns.find((dawn) => dawn.news.startsWith('Day 5,'))?.households ?? [];
  const [widowCouple, singleParents] = [widowNight[0]?.couple, widowNight[1]?.couple];
  const [husband, widowName] = (widowCouple ?? ' and ').split(' and ');
  const single = again?.man.name ?? 'Pell';
  const newCouple = `${single} and ${widowName}`;
  const widowLine = `${widowDawn?.news}. ${newCouple} formed a couple.`;
  const deathLine = `${widowDawn?.news}. ${husband} died of old age.`;
  const widowed = `${widowName}, 2 children, 1 died`;
  const remarried = `${newCouple}, 2 children, 1 died`;

  const w = await session.open(CLIP, { record: true, search: `?seed=7&food=${PAIRING_FOOD}&settlers=${PAIRING_WIDOW}`, clock: 'paused' });
  const wp = w.page;
  await takeForageView(session, wp, HIDES_YEAR_VIEW);
  const wrongW = await giveYearOrders(session, wp, FIREWOOD_YEAR_START, said);
  session.check(`at ${await at(wp)} the widow page's ${FIREWOOD_YEAR_START.length} orders are given, each as its status line says`, wrongW.length === 0, wrongW.join(' | ') || 'all said');
  await session.reach(wp, PAIRING_WIDOW_STOPS.houses);
  const widowBefore = { hers: await housePanel(wp, PAIRING_WIDOW_HOUSES.hers, 'pairing-widow-house-eve'), his: await housePanel(wp, PAIRING_WIDOW_HOUSES.his, 'pairing-widow-his-house-eve') };
  session.check(
    `at ${await at(wp)}, the evening before Merek's last dawn, his house reads "${widowCouple}, 2 children" and ${single}'s parents' house counts him among its children`,
    widowBefore.hers?.rows.Household === `${widowCouple}, 2 children` && widowBefore.his?.rows.Household === `${singleParents}, 1 child`,
    `${text(widowBefore.hers)} | ${text(widowBefore.his)}`,
  );
  await session.reach(wp, PAIRING_WIDOW_STOPS.single);
  const singleTitle = `${single}, son of ${singleParents}`;
  const singleFound = await selectTitled(wp, singleTitle, PAIRING_WIDOW_HOUSES.hers, 'pairing-widow-single-aim', PAIRING_WIDOW_SPOTS);
  await wp.mouse.move(CLIP.width - 5, CLIP.height - 5);
  session.check(
    `at ${await at(wp)}, while the rule has changed nothing yet, the page opens the panel of ${single}, which reads his parents' household`,
    singleFound.read?.title === singleTitle && singleFound.read.rows.Household === `${singleParents}, 1 child`,
    singleFound.read ? text(singleFound.read) : `tried ${singleFound.tried.join(', ')}`,
  );

  const widowStop = clockMinutes(widowDawn.stop);
  const widowFrom = clockAt(widowStop - 10);
  await session.reach(wp, widowFrom);
  const widowDawnStart = w.since();
  const widowHeard = await listen(wp, widowFrom, clockAt(widowStop + 3));
  const heardText = [...widowHeard.entries()].map(([words, when]) => `"${words}" by ${when}`).join('; ') || 'nothing';
  session.check(`at the dawn of day 6 the news says "${deathLine}"`, widowHeard.get(deathLine) === clockText(widowStop), heardText);
  session.check(
    `at the same dawn the news says "${widowLine}", and no line says a household formed`,
    widowHeard.get(widowLine) === clockText(widowStop) && ![...widowHeard.keys()].some((words) => words.includes('formed a household')),
    heardText,
  );
  await session.reach(wp, clockAt(widowStop + 20));
  const singleWatched = await reads(wp);
  session.check(
    `the panel of ${single}, open through the dawn, reads the widow's household as his at ${await at(wp)}`,
    singleWatched?.title === singleTitle && singleWatched.rows.Household === remarried,
    text(singleWatched),
  );
  const widowDawnEnd = w.since();

  await session.reach(wp, PAIRING_WIDOW_STOPS.panels);
  const singleMorning = await reads(wp);
  await session.screenshot(wp, 'pairing-widow-single-panel');
  session.check(
    `at ${await at(wp)} the panel of ${single} reads the widow's household as his and its house as his home`,
    singleMorning?.title === singleTitle && singleMorning.rows.Household === remarried && singleMorning.rows.Home === 'A house',
    text(singleMorning),
  );
  for (const size of READY_SIZES) {
    await wp.setViewportSize(size);
    await session.settle(wp);
    await session.still(wp);
    const { ok, detail } = apart(await uiBoxes(wp));
    session.check(`at ${size.width}x${size.height} the panel of a settler who joined a widow's household covers no other panel`, ok, detail);
  }
  await wp.setViewportSize(CLIP);
  await session.settle(wp);

  await session.reach(wp, PAIRING_WIDOW_DUSK.from);
  const widowDuskStart = w.since();
  const singleHome = await session.runUntil(
    wp,
    async () => {
      const read = await reads(wp);
      return read?.rows.Doing === 'At home' ? { read, at: await at(wp) } : null;
    },
    { every: 1, until: PAIRING_WIDOW_DUSK.until },
  );
  await session.reach(wp, PAIRING_WIDOW_DUSK.until);
  await session.screenshot(wp, 'pairing-widow-single-dusk');
  await wp.keyboard.press('Escape');
  const duskHouses = { hers: await housePanel(wp, PAIRING_WIDOW_HOUSES.hers, 'pairing-widow-dusk'), his: await housePanel(wp, PAIRING_WIDOW_HOUSES.his, 'pairing-widow-his-house-dusk') };
  const widowDuskEnd = w.since();
  session.check(
    `at the dusk of day 6 ${single} goes in to the widow's house, his household's own, and eats there, and at ${clockText(clockMinutes(PAIRING_WIDOW_DUSK.until))} her house reads "${remarried}" and his parents' "${singleParents}"`,
    singleFound.read !== null && singleHome !== null && singleHome.read.rows['Missed meals'] === 'None' && singleHome.read.rows.Household === remarried &&
      duskHouses.hers?.rows.Household === remarried && duskHouses.his?.rows.Household === singleParents,
    `${singleHome ? `${text(singleHome.read)} by ${singleHome.at}` : `never at home by ${clockText(clockMinutes(PAIRING_WIDOW_DUSK.until))}`} | ${text(duskHouses.hers)} | ${text(duskHouses.his)}`,
  );
  await session.finishClips(w.context, wp, [{ label: 'pairing-widow-dawn-to-dusk', spans: [[widowDawnStart, widowDawnEnd], [widowDuskStart, widowDuskEnd]], ...PAIRING_ROOF_CLIP }]);
  seen.push(...w.errors);

  const e = await session.open(CLIP, { search: `?seed=7&food=${PAIRING_FOOD}&settlers=${PAIRING_WIDOW}`, clock: 'paused' });
  const ep = e.page;
  await takeForageView(session, ep, HIDES_YEAR_VIEW);
  const wrongE = await giveYearOrders(session, ep, FIREWOOD_YEAR_START, said);
  if (wrongE.length > 0) fail(`the orders of the second widow page went wrong: ${wrongE.join(' | ')}`);
  await session.reach(ep, PAIRING_WIDOW_STOPS.widow);
  const widowFound = await selectTitled(ep, widowName, PAIRING_WIDOW_HOUSES.hers, 'pairing-widow-aim', PAIRING_WIDOW_SPOTS);
  await ep.mouse.move(CLIP.width - 5, CLIP.height - 5);
  session.check(`at ${await at(ep)} the second widow page opens the panel of ${widowName}`, widowFound.read?.title === widowName && widowFound.read.rows.Household === `${widowCouple}, 2 children`, widowFound.read ? text(widowFound.read) : `tried ${widowFound.tried.join(', ')}`);
  await session.reach(ep, PAIRING_WIDOW_STOPS.panels);
  const widowMorning = await reads(ep);
  await session.screenshot(ep, 'pairing-widow-panel');
  session.check(
    `at ${await at(ep)} the panel of ${widowName}, open since day 1, reads her household by its new couple, her two children and her dead husband, in her house`,
    widowMorning?.title === widowName && widowMorning.rows.Household === remarried && widowMorning.rows.Home === 'A house',
    text(widowMorning),
  );
  for (const size of READY_SIZES) {
    await ep.setViewportSize(size);
    await session.settle(ep);
    await session.still(ep);
    const { ok, detail } = apart(await uiBoxes(ep));
    session.check(`at ${size.width}x${size.height} the panel of a widow who paired again covers no other panel`, ok, detail);
  }
  await ep.setViewportSize(CLIP);
  await session.settle(ep);
  await ep.keyboard.press('Escape');
  const herHouse = await housePanel(ep, PAIRING_WIDOW_HOUSES.hers, 'pairing-widow-house-panel');
  const hisHouse = await housePanel(ep, PAIRING_WIDOW_HOUSES.his, 'pairing-widow-his-house-panel');
  session.check(
    `at ${await at(ep)} the widow's house reads "${remarried}", and ${single}'s parents' house no longer counts him`,
    herHouse?.rows.Household === remarried && hisHouse?.rows.Household === singleParents,
    `${text(herHouse)} | ${text(hisHouse)}`,
  );
  await e.context.close();
  seen.push(...e.errors);
  session.check('no page errors', seen.length === 0, seen.join(' | ') || 'none');
};

/**
 * Four households on seed 7 with the camp's own food. Household 3, a couple of 70 whose span is 72, gets the house in
 * slot 3 on day 4 and dies out at the dawn of day 6 with food in it. Household 1's house, slot 6, stands 4 tiles from
 * it and 5.7 from the camp, so the empty house is the nearest source of its food.
 */
const EMPTY_SETTLERS = 'm30,w28;m32,w30;m70:72,w70:72;m29,w27';
const EMPTY_HOUSES = { empty: 3, neighbor: 6 };
const EMPTY_STOPS = {
  night: { day: 5, time: '22:00' },
  dawn: { day: 6, time: '03:30' },
  dawnUntil: { day: 6, time: '04:10' },
  next: { day: 7, time: '05:00' },
  nextUntil: { day: 7, time: '05:20' },
};
/** Wheel pixels in over the empty house, so the carriers at its door and the neighbor's door read on the map. */
const EMPTY_CLOSER = -1100;
/** At `EMPTY_CLOSER` over the empty house: the clock panel, the two houses, the selection panel, and the news log. */
const EMPTY_CLIP = { crop: { x: 0, y: 0, width: 800, height: 540 }, width: 640, colors: 64, decimate: true };

SCENARIOS['empty-house'] = async (session) => {
  const { said } = siteDriver(session);
  const { lines } = hungerDriver(session);
  const { reads, text, click, house, closer } = birthsDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const ran = spawnSync('bun', [PAIRING_SCRIPT, EMPTY_SETTLERS, '-', '5'], { cwd: ROOT, encoding: 'utf8' });
  if (ran.status !== 0) fail(`pairing.ts failed: ${ran.stderr}`);
  const { dawns } = JSON.parse(ran.stdout);
  const [night, dawn] = [dawns[3], dawns[4]];
  const old = (entry) => entry?.households.find(({ household }) => household === 3);
  const neighbor = (entry) => entry?.households.find(({ household }) => household === 1);
  session.check(
    'in src/sim the setting gives the case: household 3 lives in the house in slot 3 on the night of day 5 and dies out at the dawn of day 6, while household 1 lives in slot 6',
    old(night)?.slot === EMPTY_HOUSES.empty && old(night).living === 2 && dawn?.news === 'Day 6, 03:36' && old(dawn)?.living === 0 && neighbor(dawn)?.slot === EMPTY_HOUSES.neighbor && neighbor(dawn).living === 2,
    JSON.stringify({ night: night?.households ?? null, dawn: dawn ?? null }),
  );

  const a = await session.open(CLIP, { record: true, search: `?seed=7&settlers=${EMPTY_SETTLERS}`, clock: 'paused' });
  const { page } = a;
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const wrong = await giveYearOrders(session, page, FIREWOOD_YEAR_START, said);
  session.check(`at ${await at(page)} the year's ${FIREWOOD_YEAR_START.length} orders are given, each as its status line says`, wrong.length === 0, wrong.join(' | ') || 'all said');

  await session.reach(page, EMPTY_STOPS.night);
  const lived = await house(page, EMPTY_HOUSES.empty);
  session.check(
    `at ${await at(page)} the house in slot 3 is household 3's, ${old(night)?.couple}, and holds food`,
    lived?.title === 'House' && lived.rows.Household === old(night)?.couple && Number.parseInt(lived.rows.Food, 10) > 0,
    text(lived),
  );

  const readings = [];
  const heard = new Map();
  const watch = (until) =>
    session.runUntil(
      page,
      async () => {
        const read = await reads(page);
        const when = await at(page);
        readings.push({ at: when, household: read?.rows.Household ?? null, food: read ? Number.parseInt(read.rows.Food, 10) : null });
        for (const line of await lines(page)) if (!heard.has(line)) heard.set(line, when);
        return null;
      },
      { every: 1, until },
    );
  await session.reach(page, EMPTY_STOPS.dawn);
  await click(page, BIRTH_HOUSES[EMPTY_HOUSES.empty]);
  await closer(page, EMPTY_HOUSES.empty, EMPTY_CLOSER);
  const dawnStart = a.since();
  await watch(EMPTY_STOPS.dawnUntil);
  await session.still(page);
  await session.screenshot(page, 'empty-house-day6-0410');
  const dawnEnd = a.since();
  const news = [...heard.keys()];
  const deaths = news.filter((line) => line.startsWith(`${dawn?.news}.`) && line.includes('died of old age'));
  const firstRead = (line) => `${line} by ${heard.get(line)}`;
  session.check(`the news names household 3's deaths of old age at ${dawn?.news}`, deaths.length > 0, deaths.map(firstRead).join(' | ') || news.map(firstRead).join(' | ') || 'no news');

  await session.reach(page, EMPTY_STOPS.next);
  const nextStart = a.since();
  await watch(EMPTY_STOPS.nextUntil);
  await session.still(page);
  await session.screenshot(page, 'empty-house-day7-0520');
  const nextEnd = a.since();

  const shown = readings.filter((read, i) => i === 0 || read.household !== readings[i - 1].household || read.food !== readings[i - 1].food).map(({ at: when, household, food }) => `${when} ${household}: ${food}`);
  const emptied = readings.findIndex(({ household }) => household === 'Nobody');
  const after = emptied < 0 ? [] : readings.slice(emptied);
  const left = after[0]?.food ?? null;
  const byDay6 = readings.find(({ at: when }) => when === clockText(clockMinutes(EMPTY_STOPS.dawnUntil)));
  session.check(
    "the house's panel, open through the dawn of day 6, reads Nobody from the stop after the deaths on",
    emptied >= 0 && after.every(({ household }) => household === 'Nobody'),
    shown.join('; '),
  );
  session.check(
    'nothing is carried into the empty house: its food never rises after the deaths',
    after.length > 0 && after.every(({ food }, i) => i === 0 || food <= after[i - 1].food),
    shown.join('; '),
  );
  session.check(
    `a neighbor takes food out of the empty house on the morning its household died: it holds ${left} at the deaths and less by ${clockText(clockMinutes(EMPTY_STOPS.dawnUntil))}`,
    left !== null && byDay6 !== undefined && byDay6.food < left,
    shown.join('; '),
  );
  session.check(
    `by ${clockText(clockMinutes(EMPTY_STOPS.nextUntil))} every unit has left the empty house, and its panel reads Food 0 of 16`,
    readings.at(-1)?.household === 'Nobody' && readings.at(-1)?.food === 0,
    shown.join('; '),
  );
  await page.keyboard.press('Escape');
  await closer(page, EMPTY_HOUSES.empty, -EMPTY_CLOSER);
  const home = await house(page, EMPTY_HOUSES.neighbor);
  session.check(`at ${await at(page)} the neighbor's house in slot 6 is household 1's, ${neighbor(dawn)?.couple}`, home?.rows.Household === neighbor(dawn)?.couple, text(home));

  await session.finishClips(a.context, page, [{ label: 'empty-house-dawns', spans: [[dawnStart, dawnEnd], [nextStart, nextEnd]], ...EMPTY_CLIP }]);
  session.check('no page errors', a.errors.length === 0, a.errors.join(' | ') || 'none');
};

const WOOD_YEAR_SAID = { ...FIREWOOD_YEAR_SAID };
const WOOD_YEAR_SHED = [{ x: 518, y: 236 }, { x: 522, y: 246 }, { x: 521, y: 262 }, { x: 512, y: 257 }];
const WOOD_YEAR_STOPS = { dusk: { day: 2, time: '19:00' }, duskUntil: { day: 2, time: '20:00' }, panel: { day: 3, time: '12:00' } };
const IDLE_DAY_LINE = /^Day 2, 19:\d\d\. Ulvar split no firewood: sites need the logs\.$/;

SCENARIOS['firewood-reason'] = async (session) => {
  const { said } = siteDriver(session);
  const { lines } = hungerDriver(session);
  const { click, text } = selectionDriver(session);
  const { page } = await session.open(CLIP, { search: '?seed=7', clock: 'paused' });
  const at = async () => clockText(await session.gameMinutes(page));
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const startAt = await at();
  const wrong = [];
  for (const [key, from, to] of WOOD_YEAR_ORDERS) {
    await page.keyboard.press(key);
    if (to) await session.drag(page, from, to);
    else {
      await page.mouse.move(from.x, from.y, { steps: 3 });
      await page.mouse.down();
      await page.mouse.up();
    }
    const line = await said(page, WOOD_YEAR_SAID[key]);
    if (!WOOD_YEAR_SAID[key].test(line)) wrong.push(`${key} at ${from.x},${from.y}: "${line}"`);
    await page.keyboard.press('Escape');
  }
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  session.check(
    `at ${startAt} the ${WOOD_YEAR_ORDERS.length} orders of the year "wood" are given, each as its status line says, with the clock paused`,
    wrong.length === 0 && (await at()) === startAt,
    wrong.length === 0 ? `${WOOD_YEAR_ORDERS.length} orders at ${await at()}` : wrong.join(' | '),
  );
  await session.reach(page, WOOD_YEAR_STOPS.dusk);
  const heard = await session.runUntil(
    page,
    async () => {
      const found = (await lines(page)).find((line) => IDLE_DAY_LINE.test(line));
      return found ? { line: found, at: await at() } : null;
    },
    { every: 1, until: WOOD_YEAR_STOPS.duskUntil },
  );
  await session.still(page);
  await session.screenshot(page, 'firewood-reason-news');
  session.check(
    'at the dusk of day 2 the news says that Ulvar split no firewood that day because the sites need the logs',
    heard !== null,
    heard ? `"${heard.line}" by ${heard.at}` : `no such line by ${await at()}; the news reads ${JSON.stringify(await lines(page))}`,
  );
  await session.reach(page, WOOD_YEAR_STOPS.panel);
  await session.still(page);
  let read = null;
  for (const spot of WOOD_YEAR_SHED) {
    read = await click(page, spot);
    if (read?.title === 'Woodshed') break;
  }
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  await session.screenshot(page, 'firewood-reason-woodshed-panel');
  session.check(
    `at ${await at()} the woodshed's panel says its woodcutter is idle because the building sites need the logs`,
    read?.title === 'Woodshed' && read.rows.Doing === 'Idle, the building sites need the logs' && read.rows.Firewood === '0 of 40',
    text(read),
  );
};

/**
 * The stops of the year "wood and hides" as the readiness scenario gives it, with its tailor's hut at 08:30 on day 4.
 * `bun scripts/workshop-reasons.ts hides-page --first` plays that year in `src/sim`: from 07:09 on day 9 hides lie off
 * every stockpile and the tailor takes none of its work until dusk, and at 12:00 on day 9 one hide lies out.
 */
const HIDES_REASON_STOPS = { panel: { day: 9, time: '12:00' }, dusk: { day: 9, time: '19:00' }, duskUntil: { day: 9, time: '20:00' } };
const HIDES_REASON_HUT = [HIDES_YEAR_TAILOR[1], ...WOOD_YEAR_SHED];
const HIDES_REASON_DOING = 'Idle, no hide carried to a stockpile yet';

SCENARIOS['clothing-reason'] = async (session) => {
  const { said } = siteDriver(session);
  const { lines } = hungerDriver(session);
  const { click, text } = selectionDriver(session);
  const { page, errors } = await session.open(CLIP, { search: '?seed=7', clock: 'paused' });
  const at = async () => clockText(await session.gameMinutes(page));
  const give = async (orders) => {
    const wrong = [];
    for (const [key, from, to] of orders) {
      await page.keyboard.press(key);
      if (to) await session.drag(page, from, to);
      else {
        await page.mouse.move(from.x, from.y, { steps: 3 });
        await page.mouse.down();
        await page.mouse.up();
      }
      const line = await said(page, HIDES_YEAR_SAID[key]);
      if (!HIDES_YEAR_SAID[key].test(line)) wrong.push(`${key} at ${from.x},${from.y}: "${line}"`);
      await page.keyboard.press('Escape');
    }
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    return wrong;
  };
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const startAt = await at();
  const wrong = await give(HIDES_YEAR_ORDERS);
  session.check(
    `at ${startAt} the ${HIDES_YEAR_ORDERS.length} orders of the year "wood and hides" are given, each as its status line says, with the clock paused`,
    wrong.length === 0 && (await at()) === startAt,
    wrong.length === 0 ? `${HIDES_YEAR_ORDERS.length} orders at ${await at()}` : wrong.join(' | '),
  );
  await session.reach(page, READY_STOPS.tailor);
  const tailorWrong = await give([HIDES_YEAR_TAILOR]);
  session.check(`at ${await at()} the tailor's hut is placed`, tailorWrong.length === 0, tailorWrong.join(' | ') || "Tailor's hut site placed");

  await session.reach(page, HIDES_REASON_STOPS.panel);
  await session.still(page);
  let read = null;
  for (const spot of HIDES_REASON_HUT) {
    read = await click(page, spot);
    if (read?.title === "Tailor's hut") break;
  }
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  await session.screenshot(page, 'clothing-reason-hut-panel');
  session.check(
    `at ${await at()} the tailor's hut's panel says its tailor is idle because no hide has been carried to a stockpile yet`,
    read?.title === "Tailor's hut" && read.rows.Doing === HIDES_REASON_DOING,
    text(read),
  );
  const tailor = read?.rows.Tailor ?? '';
  await page.keyboard.press('Escape');

  await session.reach(page, HIDES_REASON_STOPS.dusk);
  const line = new RegExp(`^Day 9, 19:\\d\\d\\. ${tailor} made no clothing: no hide carried yet\\.$`);
  const heard = await session.runUntil(
    page,
    async () => {
      const found = (await lines(page)).find((news) => line.test(news));
      return found ? { line: found, at: await at() } : null;
    },
    { every: 1, until: HIDES_REASON_STOPS.duskUntil },
  );
  await session.still(page);
  await session.screenshot(page, 'clothing-reason-news');
  session.check(
    `at the dusk of day 9 the news says that ${tailor || 'the tailor'} made no clothing that day because no hide has been carried yet`,
    tailor !== '' && heard !== null,
    heard ? `"${heard.line}" by ${heard.at}` : `no such line by ${await at()}; the news reads ${JSON.stringify(await lines(page))}`,
  );
  session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
};

/**
 * The `people` page is the `births` page with one household more at the camp, a man of 60 whose span ends at 60 and a
 * woman of 55, on seed 7 with 200 food, given `FIREWOOD_YEAR_START` at 08:00 on day 1. `births.ts` plays it in
 * `src/sim`: the man dies of old age at the first dawn, and a child is born to Merek and Elsi at the dawn of day 4.
 */
const PEOPLE_SETTLERS = `${BIRTHS_SETTLERS};m60:60,w55`;
/** What the setting states: 3 children younger than 10, 10 settlers of 10 or older, and the man of 60 and the woman of 55. */
const PEOPLE_OPENING = { Children: '3', Workers: '10', '50 or older': '2', 'This year': '0 born, 0 died' };
const PEOPLE_DAWNS = { death: 1, birth: 3 };
/** Points 0.6 m over the camp's tents at `HIDES_YEAR_VIEW`, by `aim.ts`, around the camp's center tile (127, 127). */
const PEOPLE_CAMP_AIMS = [{ x: 526, y: 288 }, { x: 490, y: 271 }, { x: 518, y: 268 }, { x: 528, y: 277 }, { x: 502, y: 264 }, { x: 487, y: 282 }];
/** The selection panel at the bottom left and the news log right of it. */
const PEOPLE_CLIP = { crop: { x: 0, y: 290, width: 800, height: 210 }, width: 800, colors: 64 };

/** The camp panel's people rows for the counts `births.ts` prints. */
const peopleReading = ({ children, workers, older, born, died }) => ({
  Children: String(children),
  Workers: String(workers),
  '50 or older': String(older),
  'This year': `${born} born, ${died} died`,
});
const peopleRows = (read) => Object.fromEntries(Object.keys(PEOPLE_OPENING).map((label) => [label, read?.rows[label]]));
const sameReading = (read, reading) => read?.title === 'Camp' && JSON.stringify(peopleRows(read)) === JSON.stringify(reading);

/**
 * The `strays` scenario plays seed 7 with `STRAYS_FOOD` at the camp, so the settlers live through the night of day 7,
 * the first of seed 7 that brings a stray, and gives `firewood-year`'s orders at 08:00 on day 1, so each of the four
 * households has a house before that dusk and nobody sleeps at the camp: the stray walks to the fire and attacks
 * nobody. `scripts/strays.ts` plays the same game in `src/sim` and gives the houses, the stray's tile, its alarm, its
 * turn, its fall, and at each stop its state, health, and place, and the settlers at the camp and their health.
 */
const STRAYS_FOOD = 1000;
const STRAYS_SEARCH = `?seed=7&food=${STRAYS_FOOD}`;
const STRAYS_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/strays.ts');
/** The view the orders are given from, which holds the camp and the stray's whole walk from the north west. */
const STRAYS_VIEW = HIDES_YEAR_VIEW;
const STRAY_STOPS = {
  dusk: { day: 7, time: '19:00' },
  out: { day: 7, time: '19:13' },
  walking: { day: 7, time: '21:00' },
  alarm: { day: 7, time: '21:12' },
  housed: { day: 8, time: '01:00' },
  camp: { day: 8, time: '01:30' },
  turned: { day: 8, time: '04:49' },
  weakened: { day: 8, time: '07:00' },
  fallen: { day: 8, time: '08:25' },
};
/** Half the side of the box around a shambler's middle that its pixels are counted in, in pixels of the opening view. */
const STRAY_HALF = 10;
/** The shambler's middle, 0.75 m over its tile, the height a click aims at. */
const STRAY_MIDDLE = 0.75;
/** A settler's middle, low enough for a child's smaller figure, the height a click aims at. */
const SETTLER_MIDDLE = 0.4;

/**
 * The camp close up at night: `HIDES_YEAR_VIEW`, where `strays` gives its orders, then `NIGHT_CLOSE.wheel` at the middle
 * of the page and a main-button drag to look at `NIGHT_CLOSE.target`, which keeps the camp and its far edge below the
 * readiness panel of autumn. `strays` and `attacks` both take it, so their nights compare from the same camera. The
 * wheel leaves the look-at point where it is, and a drag moves it by the same ground for each pixel wherever it is, so
 * the drag is the difference of the pans `aim.ts` gives to each point at the closer zoom.
 */
const NIGHT_CLOSE = { wheel: -700, target: [125.5, 125.5] };
function nightClose() {
  const aim = (view) => {
    const result = spawnSync('bun', [SOW_AIM, '7', JSON.stringify(view), '[]'], { cwd: ROOT, encoding: 'utf8' });
    const found = /^pan (\{[^}]*\}), looking at \(([\d.]+), ([\d.]+)\)/.exec(result.stdout);
    if (result.status !== 0 || !found) fail(`aim.ts gave no pan: ${result.stdout}${result.stderr}`);
    return { pan: JSON.parse(found[1]), at: [Number(found[2]), Number(found[3])] };
  };
  const wheel = HIDES_YEAR_VIEW.wheel + NIGHT_CLOSE.wheel;
  const turn = { x: 0, y: 0 };
  const from = aim({ wheel, turn, target: aim(HIDES_YEAR_VIEW).at }).pan;
  const to = aim({ wheel, turn, target: NIGHT_CLOSE.target }).pan;
  return { view: { wheel, turn, target: NIGHT_CLOSE.target }, drag: { x: to.x - from.x, y: to.y - from.y } };
}
async function takeNightClose(session, page, { drag }) {
  const middle = { x: CLIP.width / 2, y: CLIP.height / 2 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.wheel(0, NIGHT_CLOSE.wheel);
  await session.still(page);
  const from = { x: middle.x - drag.x / 2, y: middle.y - drag.y / 2 };
  await session.drag(page, from, { x: from.x + drag.x, y: from.y + drag.y });
  await session.still(page);
}
/** A shambler's deep red as the camp's fire lights it at night, too dark for `UNIT_COLORS.monsters`. */
const MONSTER_BY_FIRE = ([r, g, b]) => r >= 35 && r > 3 * g && r > 2 * b;
/** The pixel of a unit's middle at `view`, from its place in tiles. */
const unitAim = (view, x, y, rise) => aimSeven(view, [[x - 0.5, y - 0.5, rise]])[0];
/** A camp tile north of the fire, which no unit or house covers at the housed page's stop, for a click that selects the camp. The fire's own tile lies behind the south house's box from this camera. */
const CAMP_TILE = [127, 126];

SCENARIOS.strays = async (session) => {
  const errors = [];
  const { reads, text, click } = selectionDriver(session);
  const stops = Object.values(STRAY_STOPS);
  const run = spawnSync('bun', [STRAYS_SIM, String(STRAYS_FOOD), JSON.stringify(stops)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`strays.ts failed: ${run.stderr}`);
  const { houses, households, stray, stops: sim } = JSON.parse(run.stdout);
  const at = Object.fromEntries(Object.keys(STRAY_STOPS).map((name, index) => [name, sim[index]]));
  session.check(
    'src/sim puts the first stray of seed 7 out at the dusk of day 7, sounds the alarm, turns it at dawn, and fells it in daylight',
    stray?.out.minute === 'day 7 19:12' && Boolean(stray.alarm) && stray.turned?.minute === 'day 8 04:48' && stray.fell?.tick === stray.turned.tick + 450,
    JSON.stringify(stray),
  );
  session.check(
    "in src/sim, with the page's orders, each of the 4 households lives in a house finished before the dusk of day 7, and the stray attacks nobody",
    houses.length === households && households === 4 && new Set(houses.map(({ household }) => household)).size === 4 && houses.every(({ household }) => household >= 0) && !stray?.attacked,
    `${houses.map(({ slot, finished, household }) => `house ${slot} finished ${finished}, household ${household}`).join('; ')}; attacked: ${JSON.stringify(stray?.attacked ?? null)}`,
  );
  const { said } = siteDriver(session);
  const giveOrders = async (page) => {
    await takeForageView(session, page, HIDES_YEAR_VIEW);
    const wrong = await giveYearOrders(session, page, FIREWOOD_YEAR_START, said);
    session.check(`the ${FIREWOOD_YEAR_START.length} orders of firewood-year are given at 08:00 on day 1, each as its status line says`, wrong.length === 0, wrong.join(' | ') || 'all said');
  };
  const tileOf = (stop) => [Math.floor(stop.x), Math.floor(stop.y), STRAY_MIDDLE];
  const [home] = aimSeven(STRAYS_VIEW, [[...stray.tile, STRAY_MIDDLE]]);
  const aimed = Object.fromEntries(Object.entries(at).filter(([, stop]) => stop.x !== null).map(([name, stop]) => [name, aimSeven(STRAYS_VIEW, [tileOf(stop)])[0]]));
  const fell = aimSeven(STRAYS_VIEW, [[Math.floor(stray.fell.x), Math.floor(stray.fell.y), STRAY_MIDDLE]])[0];
  const box = ({ x, y }) => ({ x: x - STRAY_HALF, y: y - STRAY_HALF, width: 2 * STRAY_HALF, height: 2 * STRAY_HALF });
  const reddish = UNIT_COLORS.monsters;
  const shamblerRead = (stop) => ({ title: 'Shambler', doing: stop.state === 'TurningBack' ? 'Turning back' : 'Walking to the settlement', health: `${stop.health} of 15` });
  const matches = (read, stop) => {
    const wanted = shamblerRead(stop);
    return read?.title === wanted.title && read.rows.Doing === wanted.doing && read.rows.Health === wanted.health;
  };
  const newsLines = async (page) => ((await page.getByRole('log', { name: 'Settlement news' }).count()) > 0 ? page.getByRole('log', { name: 'Settlement news' }).locator('p').allTextContents() : []);
  const pressedSpeed = async (page) => {
    for (const name of ['Speed 1×', 'Speed 2×', 'Speed 4×', 'Speed 8×']) if (await page.getByRole('button', { name, exact: true, pressed: true }).isVisible()) return name;
    return 'none';
  };

  const play = await session.open(CLIP, { record: true, search: STRAYS_SEARCH, clock: 'paused' });
  const { page } = play;
  await giveOrders(page);
  await session.reach(page, STRAY_STOPS.dusk);
  await session.still(page);
  const clipFrom = play.since();
  await session.screenshot(page, 'strays-1-dusk');
  const sites = await page.getByRole('status', { name: 'House site' }).count();
  session.check('at the dusk of day 7 no house site is left: every house stands', sites === 0, `${sites} House site labels`);
  const before = await click(page, home);
  session.check('before dusk a click on the tile the stray comes out on selects nothing', before === null, text(before));

  await session.reach(page, STRAY_STOPS.out);
  await session.still(page);
  const out = await click(page, aimed.out);
  await session.screenshot(page, 'strays-2-out');
  session.check('at the dusk of day 7 a shambler stands on that tile, and its panel reads its health and that it walks to the settlement', matches(out, at.out), text(out));

  await session.reach(page, STRAY_STOPS.walking);
  await session.still(page);
  const walking = await reads(page);
  await session.screenshot(page, 'strays-3-walking');
  const walked = Math.hypot(at.walking.x - at.out.x, at.walking.y - at.out.y);
  session.check(
    'the selected shambler walks toward the camp at 0.5 tiles a second, and the panel follows it',
    matches(walking, at.walking) && walked > 0 && walked <= ((at.walking.tick - at.out.tick) * 0.5) / 10 + 0.01,
    `${text(walking)}; src/sim moved it ${walked.toFixed(2)} tiles in ${at.walking.tick - at.out.tick} ticks`,
  );

  const alarmLine = `Day 7, ${stray.alarm.minute.slice(-5)}. A shambler comes from the ${stray.alarm.side}.`;
  const quiet = await newsLines(page);
  session.check('no alarm sounds before the shambler comes within 20 tiles of a settler', !quiet.some((line) => line.includes('shambler')), quiet.join(' | ') || 'no lines');
  await session.reach(page, STRAY_STOPS.alarm, { speedAgain: false });
  await session.still(page);
  const lines = await newsLines(page);
  await session.screenshot(page, 'strays-4-alarm');
  session.check('the news says that a shambler comes and from which side', lines.includes(alarmLine), `${lines.join(' | ')}; wanted ${alarmLine}`);
  session.check('the alarm drops the clock from 8× to 1×', (await pressedSpeed(page)) === 'Speed 1×', `pressed: ${await pressedSpeed(page)}`);

  await session.reach(page, STRAY_STOPS.camp);
  await session.still(page);
  await session.screenshot(page, 'strays-5-at-the-camp');
  const night = await newsLines(page);
  session.check(
    'the clock stays at the speed the player sets after the alarm, and the alarm sounds once that night',
    (await pressedSpeed(page)) === 'Speed 8×' && night.filter((line) => line.includes('shambler')).length === 1,
    `pressed: ${await pressedSpeed(page)}; ${night.join(' | ')}`,
  );
  session.check(
    'the shambler reaches the camp and stands beside its fire at night, still walking to the settlement in its panel',
    matches(await reads(page), at.camp) && at.camp.besideCamp,
    `${text(await reads(page))}; src/sim puts it at (${at.camp.x}, ${at.camp.y}), on a tile whose next step is the camp's: ${at.camp.besideCamp}`,
  );

  await session.reach(page, STRAY_STOPS.turned);
  await session.still(page);
  const turned = await reads(page);
  await session.screenshot(page, 'strays-6-turned');
  session.check('at dawn the shambler turns back, its health still full', matches(turned, at.turned) && at.turned.state === 'TurningBack' && at.turned.health === 15, text(turned));

  await session.reach(page, STRAY_STOPS.weakened);
  await session.still(page);
  const weakened = await reads(page);
  const dayShot = await session.screenshot(page, 'strays-7-weakened');
  const homeX = stray.tile[0] + 0.5;
  const homeY = stray.tile[1] + 0.5;
  session.check(
    'in daylight it loses health on its way back toward the tile it came out on',
    matches(weakened, at.weakened) && at.weakened.health < 15 && Math.hypot(at.weakened.x - homeX, at.weakened.y - homeY) < Math.hypot(at.turned.x - homeX, at.turned.y - homeY),
    `${text(weakened)}; ${Math.hypot(at.turned.x - homeX, at.turned.y - homeY).toFixed(1)} tiles from its tile at dawn, ${Math.hypot(at.weakened.x - homeX, at.weakened.y - homeY).toFixed(1)} now`,
  );
  const red = pixelsIn(dayShot, CLIP.width, box(aimed.weakened), reddish).count;
  session.check('by day the shambler shows in its deep red where src/sim puts it', red >= 10, `${red} monster-red pixels in the ${2 * STRAY_HALF} px box around (${aimed.weakened.x}, ${aimed.weakened.y})`);

  await session.reach(page, STRAY_STOPS.fallen);
  await session.still(page);
  const fallen = await reads(page);
  const fallenShot = await session.screenshot(page, 'strays-8-fallen');
  const left = pixelsIn(fallenShot, CLIP.width, box(fell), reddish).count;
  session.check(
    'it falls 450 ticks after the dawn: its panel closes and no shambler is drawn where it fell',
    fallen === null && at.fallen.state === 'Gone' && left === 0,
    `${text(fallen)}; ${left} monster-red pixels around (${fell.x}, ${fell.y}), where src/sim put it at its fall`,
  );
  await session.finishClip(play.context, page, 'strays-night', { from: clipFrom, decimate: true, width: 640, frames: 100 });
  errors.push(...play.errors);

  const close = await session.open(CLIP, { search: STRAYS_SEARCH, clock: 'paused' });
  await giveOrders(close.page);
  const camera = nightClose();
  await takeNightClose(session, close.page, camera);
  const closeView = camera.view;
  await session.reach(close.page, STRAY_STOPS.housed);
  await session.still(close.page);
  await session.screenshot(close.page, 'strays-housed-night');
  const campRead = await click(close.page, aimSeven(closeView, [CAMP_TILE])[0]);
  const housedNews = await newsLines(close.page);
  const { atCamp, inside, settlerHealth } = at.housed;
  session.check(
    'at the camp at night no settler stands at the camp and every settler is unhurt: a house keeps its people safe',
    campRead?.title === 'Camp' && campRead.rows['Settlers here'] === '0' && !housedNews.some((line) => line.includes('killed')) && atCamp.length === 0 && inside === settlerHealth.length && settlerHealth.every((health) => health === 10),
    `${text(campRead)}; news: ${housedNews.join(' | ') || 'no lines'}; src/sim: ${atCamp.length} at the camp, ${inside} of ${settlerHealth.length} inside, health ${settlerHealth.join(', ')}`,
  );
  await session.reach(close.page, STRAY_STOPS.camp);
  await session.still(close.page);
  await session.screenshot(close.page, 'strays-night-close');
  const picked = await click(close.page, unitAim(closeView, at.camp.x, at.camp.y, STRAY_MIDDLE));
  await session.screenshot(close.page, 'strays-panel');
  session.check('at night at the camp, close up, a click on the shambler selects it', matches(picked, at.camp), text(picked));
  await close.context.close();
  errors.push(...close.errors);
  session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
};

/**
 * The `attacks` scenario plays seed 7 with `ATTACKS_SETTLERS` and no orders, so every household sleeps at the camp,
 * with a girl of 9 and a boy of 7 among them. `scripts/attacks.ts` plays the same game in `src/sim` and gives the
 * camp's waking, each blow, the deaths, the heals at dawn, and at each stop every settler and shambler.
 */
const ATTACKS_SETTLERS = 'm30,w28,w9,m7;m26,w25;m24,w23;m22,w21';
const ATTACKS_SEARCH = `?seed=7&food=1000&settlers=${ATTACKS_SETTLERS}`;
const ATTACKS_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/attacks.ts');
/** The settler the strays strike: the man of 24 when the game opens. */
const ATTACKED = 6;
/** The girl of 9, who keeps away from the shambler. */
const YOUNG = 2;
/** The clip keeps the clock, the camp, both panels at the bottom, and the news, and leaves out the toolbar. */
const ATTACKS_CLIP = { crop: { x: 0, y: 0, width: 800, height: 540 }, width: 640, decimate: true, frames: 40 };
/** The page reaches every stop but `end`, which only runs `attacks.ts` past the fall of the second stray at 01:03. */
const ATTACK_STOPS = {
  before: { day: 8, time: '00:40' },
  resting: { day: 8, time: '00:51' },
  woke: { day: 8, time: '00:52' },
  unhoused: { day: 8, time: '01:00' },
  young: { day: 8, time: '01:10' },
  wounded: { day: 8, time: '01:15' },
  fallen: { day: 8, time: '01:20' },
  spot: { day: 8, time: '01:30' },
  healed: { day: 8, time: '04:49' },
  died: { day: 9, time: '01:01' },
  end: { day: 9, time: '01:10' },
};

SCENARIOS.attacks = async (session) => {
  const { reads, text, click } = selectionDriver(session);
  const run = spawnSync('bun', [ATTACKS_SIM, ATTACKS_SETTLERS, '1000', JSON.stringify(Object.values(ATTACK_STOPS))], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`attacks.ts failed: ${run.stderr}`);
  const { camp, strays, woke, blows, deaths, heals, stops: sim } = JSON.parse(run.stdout);
  const at = Object.fromEntries(Object.keys(ATTACK_STOPS).map((name, index) => [name, sim[index]]));
  const struck = blows.filter(({ id }) => id === ATTACKED);
  const [first, second] = strays;
  session.check(
    'in src/sim the stray of day 7 wakes the camp, strikes the man of 24 three times, and falls at the camp at night; he heals 2 at dawn; the stray of day 8 kills him',
    first?.fell?.atNight && first.fell.killed && woke[0]?.awake && struck.map(({ health }) => health).join() === '8,6,4,4,2,0' &&
      heals.some(({ id, to }) => id === ATTACKED && to === 6) && deaths.length === 1 && deaths[0].id === ATTACKED && deaths[0].cause === 'Shambler' && second?.fell?.atNight && second.fell.killed,
    `woke ${woke.map(({ minute, awake }) => `${minute} ${awake ? 'awake' : 'asleep'}`).join(', ')}; blows ${struck.map(({ minute, health }) => `${minute} to ${health}`).join(', ')}; heals ${JSON.stringify(heals)}; deaths ${JSON.stringify(deaths)}; strays fell ${strays.map(({ fell }) => fell?.minute).join(', ')}`,
  );
  const night = nightClose();
  const { view } = night;
  const settlerAt = (stop, id) => stop.settlers[id];
  const aimSettler = (stop, id) => unitAim(view, settlerAt(stop, id).x, settlerAt(stop, id).y, SETTLER_MIDDLE);
  const aimShambler = (stop) => unitAim(view, stop.shamblers[0].x, stop.shamblers[0].y, STRAY_MIDDLE);
  const jorrin = settlerAt(at.resting, ATTACKED);
  const isJorrin = (read) => read?.title === jorrin.name;
  const health = (read) => read?.rows.Health ?? 'no Health row';
  const box = ({ x, y }) => ({ x: x - STRAY_HALF, y: y - STRAY_HALF, width: 2 * STRAY_HALF, height: 2 * STRAY_HALF });
  const newsLines = async (page) => ((await page.getByRole('log', { name: 'Settlement news' }).count()) > 0 ? page.getByRole('log', { name: 'Settlement news' }).locator('p').allTextContents() : []);

  const play = await session.open(CLIP, { record: true, search: ATTACKS_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  await takeNightClose(session, page, night);
  await session.reach(page, ATTACK_STOPS.before);
  await session.still(page);
  const clipFrom = play.since();
  const slow = { speed: '1' };

  await session.reach(page, ATTACK_STOPS.resting, slow);
  await session.still(page);
  const resting = await click(page, aimSettler(at.resting, ATTACKED));
  session.check(
    `before the camp wakes a click on the man of 24 at his spot selects ${jorrin.name}, resting at the camp`,
    isJorrin(resting) && resting.rows.Doing === 'Resting at the camp' && !('Health' in resting.rows),
    text(resting),
  );

  await session.reach(page, ATTACK_STOPS.woke, slow);
  await session.still(page);
  const fighter = await reads(page);
  const shambler = await click(page, aimShambler(at.woke));
  await session.screenshot(page, 'attacks-1-woke');
  const young = await click(page, aimSettler(at.woke, YOUNG));
  session.check(
    'the camp wakes when the shambler attacks on its ground: a fighter reads Fighting a shambler, and the shambler Attacking a settler',
    at.woke.awake && isJorrin(fighter) && fighter.rows.Doing === 'Fighting a shambler' && shambler?.title === 'Shambler' && shambler.rows.Doing === 'Attacking a settler',
    `${text(fighter)} | ${text(shambler)}; src/sim: awake ${at.woke.awake}, ${at.woke.settlers.map(({ name, state }) => `${name} ${state}`).join(', ')}`,
  );
  const away = (stop, id) => {
    const settler = settlerAt(stop, id);
    const foe = stop.shamblers[0];
    const toward = Math.atan2(foe.y - camp.y, foe.x - camp.x);
    const from = Math.atan2(settler.y - camp.y, settler.x - camp.x);
    const across = Math.PI - Math.abs(((from - toward + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
    return { edge: Math.abs(settler.fromCamp - camp.radius) < 0.05, across };
  };
  const children = at.young.settlers.filter(({ age }) => age < 16);
  session.check(
    "the young walk away: a child's panel reads Keeping away from a shambler, and in src/sim the young stand at the far edge of the camp's disc from the shambler",
    young?.title.split(',')[0] === settlerAt(at.woke, YOUNG).name && young.rows.Doing === 'Keeping away from a shambler' && children.length === 2 &&
      children.every(({ id, state }) => state === 'Fleeing' && away(at.young, id).edge && away(at.young, id).across < Math.PI / 4),
    `${text(young)}; src/sim at ${at.young.minute}: ${children.map(({ id, name, state, fromCamp }) => `${name} ${state} ${fromCamp.toFixed(2)} tiles from the center, ${((away(at.young, id).across * 180) / Math.PI).toFixed(0)} degrees from straight across`).join('; ')}`,
  );
  const again = await click(page, aimSettler(at.woke, ATTACKED));

  await session.reach(page, ATTACK_STOPS.unhoused, slow);
  await session.still(page);
  await session.screenshot(page, 'attacks-unhoused-night');
  await session.reach(page, ATTACK_STOPS.young, slow);
  await session.still(page);
  await session.screenshot(page, 'attacks-2-young');

  await session.reach(page, ATTACK_STOPS.wounded, slow);
  await session.still(page);
  const wounded = await reads(page);
  await session.screenshot(page, 'attacks-wounded-panel');
  session.check(
    "the wounded settler's panel reads Health 4 of 10, wounded",
    isJorrin(again) && isJorrin(wounded) && health(wounded) === '4 of 10, wounded' && settlerAt(at.wounded, ATTACKED).health === 4,
    `${text(wounded)}; src/sim health ${settlerAt(at.wounded, ATTACKED).health}`,
  );
  const fightAim = aimShambler(at.wounded);
  await click(page, fightAim);
  const fightShot = await session.screenshot(page, 'attacks-3-fight');
  const fallAim = unitAim(view, first.fell.x, first.fell.y, STRAY_MIDDLE);
  const redBefore = pixelsIn(fightShot, CLIP.width, box(fallAim), MONSTER_BY_FIRE).count;

  await session.reach(page, ATTACK_STOPS.fallen, slow);
  await session.still(page);
  const fallen = await reads(page);
  const fallenShot = await session.screenshot(page, 'attacks-4-fallen');
  const redAfter = pixelsIn(fallenShot, CLIP.width, box(fallAim), MONSTER_BY_FIRE).count;
  const clipTo = play.since() + 1;
  session.check(
    'the stray falls at the camp: its panel closes, and the monster red by the fire where it fought is gone',
    fallen === null && at.fallen.shamblers.length === 0 && redBefore >= 10 && redAfter === 0,
    `${text(fallen)}; ${redBefore} monster-red pixels around (${fallAim.x}, ${fallAim.y}) at ${at.wounded.minute}, ${redAfter} at ${at.fallen.minute}; src/sim: it fell at ${first.fell.minute}`,
  );

  await session.reach(page, ATTACK_STOPS.spot);
  await session.still(page);
  const back = await click(page, aimSettler(at.spot, ATTACKED));
  await session.reach(page, ATTACK_STOPS.healed);
  await session.still(page);
  const healed = await reads(page);
  await session.screenshot(page, 'attacks-5-healed');
  session.check(
    "after the dawn the wounded settler's panel reads Health 6 of 10, wounded",
    isJorrin(back) && health(back) === '4 of 10, wounded' && isJorrin(healed) && health(healed) === '6 of 10, wounded',
    `at ${at.spot.minute}: ${text(back)} | at ${at.healed.minute}: ${text(healed)}`,
  );

  await session.reach(page, ATTACK_STOPS.died);
  await session.still(page);
  const dead = await reads(page);
  const lines = await newsLines(page);
  await session.screenshot(page, 'attacks-news-death');
  const [death] = deaths;
  const deathLine = `Day ${death.minute.split(' ')[1]}, ${death.minute.slice(-5)}. ${death.name} was killed by a shambler.`;
  session.check(
    `the news says "${deathLine}", and the dead settler's panel reads Killed by a shambler at ${death.age} and no health`,
    lines.includes(deathLine) && isJorrin(dead) && dead.rows.Doing === `Killed by a shambler at ${death.age}` && !('Health' in dead.rows),
    `${lines.join(' | ') || 'no lines'}; ${text(dead)}`,
  );
  await session.finishClips(play.context, page, [{ label: 'attacks-night', from: clipFrom, to: clipTo, ...ATTACKS_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The `levy` scenario plays seed 7 with 1000 food at the camp and no house, so every household sleeps at the camp and
 * lives to the night of day 7, the first with a stray. At 08:00 on day 1 it gives, from `LEVY_VIEW`, the orders that
 * `LEVY_ORDERS` in `scripts/levy.ts` names: `spears`' five Chop clicks, its stockpile, and its spearmaker's hut on
 * (136, 127), its Chop drag of six trees more, and `sowing`'s field with a farm on (133, 127). The 22 logs build the hut
 * and the farm and make 8 spears. The farm takes Merek and Ysa, and the player exempts it at once. At the alarm of 22:26
 * on day 7 the bell calls the other three men, Ulvar the spearmaker, Jorrin, and Dorran. They fetch spears, gather at
 * the camp, and kill the stray 11.6 tiles south of the camp at 00:14 on day 8, off the camp's ground, so the camp never
 * wakes and the fists never strike. The player dismisses the levy at 05:30, while Merek cuts the field, and the men go
 * back to their places with their spears. `levy.ts` plays the same game in `src/sim` and gives every stop.
 */
const LEVY_FOOD = 1000;
const LEVY_SEARCH = `?seed=7&food=${LEVY_FOOD}`;
const LEVY_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/levy.ts');
/** 36 m from the ground, looking east over the camp at (129, 131), so the hut, the farm, the field, and the stray's last walk from the south stand in one view. */
const LEVY_VIEW = { wheel: -800, turn: { x: 424, y: 20 }, pan: { x: -54, y: 13 } };
/**
 * The tiles of the orders in the order `LEVY_ORDERS` gives them, and points over the roofs of the hut and the farm. The
 * farm stands in front of the hut from this view, and a click low on the hut's roof hits the farm's box first, so the
 * hut's points lie near the top of its box, 3 m over its tiles.
 */
const LEVY_TILES = {
  trees: [[137, 129], [138, 130], [134, 131], [135, 134], [139, 130]],
  stockpile: [[131, 131], [132, 132]],
  spearmaker: [136, 127],
  more: [[138, 129], [142, 133]],
  field: [[129, 122], [134, 125]],
  farm: [133, 127],
  hutRoofs: [[136.5, 127.5, 2.8], [136.5, 127.5, 2.4], [137, 127.5, 2.0]],
  farmRoofs: [[133.5, 127.5, 1.0], [133.5, 127.5, 0.5]],
};
/** The stops in the order the page reaches them. `act` is what the page does there, which `levy.ts` does at the same tick. */
const LEVY_STOPS = {
  exempt: { day: 1, time: '12:30', act: 'exempt' },
  dusk: { day: 7, time: '19:00' },
  bell: { day: 7, time: '22:27', act: 'bell' },
  fetching: { day: 7, time: '22:51' },
  armed: { day: 7, time: '23:03' },
  gathered: { day: 7, time: '23:33' },
  fighting: { day: 7, time: '23:45' },
  wounded: { day: 8, time: '00:10' },
  killed: { day: 8, time: '00:15' },
  dawn: { day: 8, time: '04:49' },
  dismissed: { day: 8, time: '05:30', act: 'bell' },
  back: { day: 8, time: '06:00' },
  carrying: { day: 8, time: '06:45' },
};
/** The farmer the exemption keeps at work, the levied man whose panel the scenario follows, and the spearmaker. */
const LEVY_MEN = { exempt: 'Merek', followed: 'Dorran', spearmaker: 'Ulvar' };
/** The squad the bell forms of the levied men, which a click on one of them selects before his own panel. */
const LEVY_SQUAD = 'Levy, first squad';
const LEVY_WORDS = {
  arming: 'Levied, walking to fetch a spear',
  marching: 'Levied, walking to the camp',
  standing: 'Levied, standing at the camp',
  fighting: 'Levied, fighting a shambler',
};
const BELL = { ring: { face: 'Bell', name: 'Ring the bell' }, dismiss: { face: 'Dismiss', name: 'Dismiss the levy' } };
/** The clip keeps the whole clock panel with the bell, the camp, the hut, and the ground south of the camp where the levy kills the stray. */
const LEVY_CLIP = { crop: { x: 160, y: 0, width: 640, height: 400 }, width: 560, colors: 48, decimate: true, frames: 80 };

SCENARIOS.levy = async (session) => {
  const { said } = siteDriver(session);
  const { panel, reads, text, click, uiBoxes } = selectionDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  const describe = (box) => (box ? `${box.x.toFixed(0)},${box.y.toFixed(0)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}` : 'missing');

  const stops = Object.values(LEVY_STOPS);
  const run = spawnSync('bun', [LEVY_SIM, String(LEVY_FOOD), JSON.stringify(stops)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`levy.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout);
  const simAt = Object.fromEntries(Object.keys(LEVY_STOPS).map((name, index) => [name, sim.stops[index]]));
  const person = (stop, name) => simAt[stop].settlers.find((settler) => settler.name === name);
  const leviedAt = (stop) => simAt[stop].settlers.filter((settler) => settler.levied);
  const [stray] = sim.strays;
  const men = Object.values(sim.levied).map(({ name }) => name);
  session.check(
    `in src/sim the hut takes ${LEVY_MEN.spearmaker} and the farm takes a man, ${LEVY_MEN.exempt}, beside a woman, both before ${LEVY_STOPS.exempt.time} on day 1, and the hut holds 8 spears at the dusk of day 7`,
    sim.built.spearmaker?.workers.join() === `${LEVY_MEN.spearmaker} (man)` &&
      sim.built.farm?.workers.includes(`${LEVY_MEN.exempt} (man)`) && sim.built.farm.workers.some((worker) => worker.endsWith('(woman)')) &&
      sim.built.farm.tick < simAt.exempt.tick && simAt.dusk.spears === 8,
    `${JSON.stringify(sim.built)}; spears at the dusk ${simAt.dusk.spears}`,
  );
  session.check(
    `in src/sim the first stray comes from the ${sim.alarm?.side} at the dusk of day 7, the bell calls every man but the exempt farmer, the levy kills the stray at night on its ground and off the camp's, and nobody dies`,
    stray?.out.minute === 'day 7 19:12' && sim.alarm?.minute === 'day 7 22:26' &&
      men.length === 3 && !men.includes(LEVY_MEN.exempt) && men.includes(LEVY_MEN.followed) && men.includes(LEVY_MEN.spearmaker) &&
      stray.fell?.atNight && stray.fell.struck && stray.fell.health > 0 && stray.fell.fromCamp <= sim.levyGround && stray.fell.fromCamp > sim.campGround &&
      stray.fell.tick < simAt.killed.tick && sim.killed === 0 && sim.living === 8,
    `alarm ${JSON.stringify(sim.alarm)}; levied ${men.join(', ')}; fell ${JSON.stringify(stray?.fell)}; killed ${sim.killed}, living ${sim.living}`,
  );

  const tiles = aimSeven(LEVY_VIEW, [...LEVY_TILES.trees, ...LEVY_TILES.stockpile, LEVY_TILES.spearmaker, ...LEVY_TILES.more, ...LEVY_TILES.field, LEVY_TILES.farm], true);
  const spots = {
    trees: tiles.slice(0, 5),
    stockpile: tiles.slice(5, 7),
    spearmaker: tiles[7],
    more: tiles.slice(8, 10),
    field: tiles.slice(10, 12),
    farm: tiles[12],
    hutRoofs: aimSeven(LEVY_VIEW, LEVY_TILES.hutRoofs),
    farmRoofs: aimSeven(LEVY_VIEW, LEVY_TILES.farmRoofs),
  };
  const settlerAt = (stop, name) => {
    const { x, y } = person(stop, name);
    return unitAim(LEVY_VIEW, x, y, SETTLER_MIDDLE);
  };

  const play = await session.open(CLIP, { record: true, search: LEVY_SEARCH, clock: 'paused' });
  const { page } = play;
  const bell = (words) => page.getByRole('button', { name: words.name, exact: true });
  const bellReads = async () =>
    page.locator('button.bell').evaluate((button) => ({ name: button.getAttribute('aria-label'), face: button.querySelector('span')?.textContent.trim() ?? '', key: button.querySelector('kbd')?.textContent.trim() ?? '', pressed: button.getAttribute('aria-pressed') }));
  const stockpiles = async () =>
    page.getByRole('status', { name: 'Stockpiles' }).evaluate((node) => {
      const rows = {};
      for (const name of node.querySelectorAll('dt')) {
        const value = name.nextElementSibling;
        rows[name.textContent.trim()] = { value: value?.textContent.trim() ?? '', shown: name.getClientRects().length > 0 && Boolean(value) && value.getClientRects().length > 0 };
      }
      return rows;
    });
  const leviedRow = (rows) => (rows['Levied men'] ? `Levied men ${rows['Levied men'].value}, ${rows['Levied men'].shown ? 'shown' : 'hidden'}` : 'no Levied men row');
  const newsLines = async () => ((await page.getByRole('log', { name: 'Settlement news' }).count()) > 0 ? page.getByRole('log', { name: 'Settlement news' }).locator('p').allTextContents() : []);
  const away = async () => {
    const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
    await page.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + 2);
  };
  const press = async (at) => {
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.up();
  };
  const unselect = async () => {
    const close = panel(page).getByRole('button', { name: 'Close selection' });
    if ((await close.count()) > 0 && (await close.isVisible())) await close.click();
    await session.still(page);
  };
  const clickTitled = async (roofs, title) => {
    let read = null;
    for (const roof of roofs) {
      read = await click(page, roof);
      if (read?.title === title) break;
    }
    return read;
  };
  const levyButton = async () => {
    const button = panel(page).locator('dd button').filter({ hasText: /^(Exempt|Call)$/ });
    return (await button.count()) === 1 ? button.evaluate((node) => ({ face: node.textContent.trim(), name: node.getAttribute('aria-label') })) : null;
  };
  /** The bell's box against every other box at each size, with a tool picked so the status line shows. */
  const bellLayout = async (words) => {
    const layouts = [];
    for (const size of READY_SIZES) {
      await page.setViewportSize(size);
      await session.settle(page);
      await away();
      await page.keyboard.press('KeyP');
      await said(page, /Drag over open ground/);
      const box = await bell(words).boundingBox();
      const { selection, ...others } = await uiBoxes(page);
      const { clock } = others;
      const inside = box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
      const clashes = Object.entries(others).filter(([, other]) => other && box && !disjoint(box, other)).map(([name]) => name);
      layouts.push({ size, box, ok: Boolean(inside) && Boolean(clock) && (await bell(words).isVisible()) && clashes.length === 0 && Boolean(others.stockpiles && others.toolbar && others.status && others.hints), detail: [`${size.width}x${size.height} bell ${describe(box)}${clashes.length ? `, covers ${clashes.join(', ')}` : ''}`, `clock ${describe(clock)}`, ...Object.entries(others).map(([name, other]) => `${name} ${describe(other)}`)].join('; ') });
      if (size === CLIP) await session.screenshot(page, `levy-bell-${words === BELL.ring ? 'ring' : 'dismiss'}-960x540`);
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize(CLIP);
    await session.settle(page);
    await session.still(page);
    return layouts;
  };

  await takeForageView(session, page, LEVY_VIEW);
  const given = [];
  const chop = async (spot) => {
    await press(spot);
    const line = await said(page, /trees? marked for felling/);
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await said(page, /Drag over trees/);
    return line;
  };
  await away();
  await page.keyboard.press('KeyC');
  for (const [index, spot] of spots.trees.entries()) given.push({ label: `tree${index + 1}`, line: await chop(spot) });
  await page.keyboard.press('Escape');
  const drag = async (key, [from, to], pattern) => {
    await away();
    await page.keyboard.press(key);
    await session.drag(page, from, to);
    const line = await said(page, pattern);
    await page.keyboard.press('Escape');
    return line;
  };
  const place = async (key, spot, pattern) => {
    await away();
    await page.keyboard.press(key);
    await press(spot);
    const line = await said(page, pattern);
    await page.keyboard.press('Escape');
    return line;
  };
  given.push({ label: 'stockpile', line: await drag('KeyP', spots.stockpile, /joins? the stockpile zone/) });
  given.push({ label: 'spearmaker', line: await place('KeyJ', spots.spearmaker, /^Spearmaker's hut site placed/) });
  given.push({ label: 'more', line: await drag('KeyC', spots.more, /trees? marked for felling/) });
  given.push({ label: 'field', line: await drag('KeyI', spots.field, /join the field/) });
  given.push({ label: 'farm', line: await place('KeyO', spots.farm, /^Farm site placed/) });
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const wanted = (label) => {
    const outcome = sim.outcomes[label];
    if (label === 'spearmaker') return "Spearmaker's hut site placed.";
    if (label === 'farm') return 'Farm site placed.';
    const unit = outcome.tiles === 1 ? 'tree' : 'trees';
    if (label === 'stockpile') return `${outcome.tiles} tiles join the stockpile zone.`;
    if (label === 'field') return `${outcome.tiles} tiles join the field.`;
    return `${outcome.tiles} ${unit} marked for felling.`;
  };
  const wrong = given.filter(({ label, line }) => !sim.outcomes[label]?.ok || !line.startsWith(wanted(label)));
  session.check(
    `the ${given.length} orders of levy.ts are given through the toolbar at 08:00 on day 1, each as src/sim takes it and as its status line says`,
    given.length === Object.keys(sim.outcomes).length && wrong.length === 0,
    given.map(({ label, line }) => `${label}: "${line}"${wrong.some((entry) => entry.label === label) ? `, wanted "${wanted(label)}"` : ''}`).join('; '),
  );

  await session.reach(page, LEVY_STOPS.exempt);
  await session.still(page);
  const siteLabels = (await page.getByRole('status', { name: "Spearmaker's hut site" }).count()) + (await page.getByRole('status', { name: 'Farm site' }).count());
  const hutBefore = await clickTitled(spots.hutRoofs, "Spearmaker's hut");
  session.check(
    `at ${await at(page)} the spearmaker's hut and the farm stand, and the hut's panel names ${LEVY_MEN.spearmaker} as its spearmaker and reads that the bell calls its men`,
    siteLabels === 0 && hutBefore?.rows?.Spearmaker === LEVY_MEN.spearmaker && hutBefore.rows.Levy === 'Called by the bell',
    `${siteLabels} site labels; the panel reads "${text(hutBefore)}"`,
  );
  const farmBefore = await clickTitled(spots.farmRoofs, 'Farm');
  const exemptButton = await levyButton();
  session.check(
    `at ${await at(page)} the farm's panel names its farmers, ${LEVY_MEN.exempt} among them, and its Levy row reads Called by the bell beside a button Exempt, named Exempt from the levy`,
    farmBefore?.title === 'Farm' && (farmBefore.rows.Farmers ?? '').includes(LEVY_MEN.exempt) && farmBefore.rows.Levy === 'Called by the bell' && exemptButton?.face === 'Exempt' && exemptButton.name === 'Exempt from the levy',
    `the panel reads "${text(farmBefore)}"; its button reads ${JSON.stringify(exemptButton)}`,
  );
  await panel(page).getByRole('button', { name: 'Exempt from the levy', exact: true }).click();
  await session.still(page);
  const farmExempt = await reads(page);
  const callButton = await levyButton();
  session.check(
    'a click on Exempt exempts the farm: its Levy row reads Exempt, and the button turns to Call, named Call to the levy',
    farmExempt?.rows?.Levy === 'Exempt' && callButton?.face === 'Call' && callButton.name === 'Call to the levy',
    `the panel reads "${text(farmExempt)}"; its button reads ${JSON.stringify(callButton)}`,
  );
  await unselect();

  await session.reach(page, LEVY_STOPS.dusk);
  await session.still(page);
  const duskBell = await bellReads();
  const duskRows = await stockpiles();
  session.check(
    `at ${await at(page)} the bell, Bell on its face and V its key, named Ring the bell, not pressed, and the Stockpiles panel shows no Levied men row while no levy stands`,
    duskBell.name === BELL.ring.name && duskBell.face === BELL.ring.face && duskBell.key === 'V' && duskBell.pressed === 'false' && !duskRows['Levied men']?.shown,
    `${JSON.stringify(duskBell)}; ${leviedRow(duskRows)}`,
  );
  session.check(
    `at ${await at(page)} the Stockpiles panel counts the ${simAt.dusk.spears} spears src/sim puts in the hut`,
    duskRows['Spears in huts']?.value === String(simAt.dusk.spears),
    `Spears in huts ${duskRows['Spears in huts']?.value}`,
  );
  for (const layout of await bellLayout(BELL.ring)) {
    session.check(`at ${layout.size.width}x${layout.size.height} the bell, named Ring the bell, shows inside the page, clear of the clock, the Stockpiles panel, the toolbar, the status line, the camera hint, the news, and the readiness reading`, layout.ok, layout.detail);
  }

  await session.reach(page, LEVY_STOPS.bell);
  await session.still(page);
  const alarmLine = `Day 7, ${sim.alarm.minute.slice(-5)}. A shambler comes from the ${sim.alarm.side}.`;
  const alarmNews = await newsLines();
  session.check('the alarm of the first stray sounds in the news before the bell', alarmNews.includes(alarmLine), `${alarmNews.join(' | ') || 'no lines'}; wanted ${alarmLine}`);
  const exemptBefore = await click(page, settlerAt('bell', LEVY_MEN.exempt));
  const clipFrom = play.since();
  await page.keyboard.press('KeyV');
  await bell(BELL.dismiss).waitFor({ timeout: 15_000 }).catch(() => {});
  await session.still(page);
  const bellNews = await newsLines();
  const rungBell = await bellReads();
  const calledWords = `The bell rang, ${leviedAt('fetching').length} men called to the camp.`;
  const calledLine = bellNews.find((line) => line.endsWith(` ${calledWords}`));
  session.check(`at ${await at(page)} V rings the bell: the news reads "${calledWords}"`, Boolean(calledLine), `${bellNews.join(' | ') || 'no lines'}`);
  session.check(
    `the news dates the bell's line ${LEVY_STOPS.bell.time}, the minute the clock reads when V is pressed`,
    calledLine?.startsWith(`Day 7, ${LEVY_STOPS.bell.time}. `),
    `the line reads "${calledLine ?? 'nothing'}"`,
  );
  session.check(
    'while the levy stands the bell reads Dismiss, is named Dismiss the levy, and is pressed',
    rungBell.name === BELL.dismiss.name && rungBell.face === BELL.dismiss.face && rungBell.pressed === 'true',
    JSON.stringify(rungBell),
  );
  const exemptAfter = await reads(page);
  session.check(
    `the bell leaves the exempt farm's man ${LEVY_MEN.exempt} at the camp, not levied, a farmer still`,
    exemptBefore?.title === LEVY_MEN.exempt && exemptAfter?.title === LEVY_MEN.exempt && exemptAfter.rows.Job === 'Farmer' && !/^Levied/.test(exemptAfter.rows.Doing ?? '') && exemptAfter.rows.Doing === exemptBefore.rows.Doing && !person('fetching', LEVY_MEN.exempt).levied,
    `before "${text(exemptBefore)}"; after "${text(exemptAfter)}"; src/sim levied: ${leviedAt('fetching').map(({ name }) => name).join(', ')}`,
  );
  const bellRows = await stockpiles();
  session.check(
    `while the levy stands the Stockpiles panel shows its Levied men row with the ${leviedAt('fetching').length} men src/sim calls`,
    bellRows['Levied men']?.shown && bellRows['Levied men'].value === String(leviedAt('fetching').length),
    leviedRow(bellRows),
  );
  const farmLevy = await clickTitled(spots.farmRoofs, 'Farm');
  const farmButton = await levyButton();
  await session.screenshot(page, 'levy-exempt-farm');
  session.check(
    "with the levy standing the exempt farm's panel reads Exempt and still names its farmers, with the button Call",
    farmLevy?.title === 'Farm' && farmLevy.rows.Levy === 'Exempt' && (farmLevy.rows.Farmers ?? '').includes(LEVY_MEN.exempt) && farmButton?.face === 'Call',
    `the panel reads "${text(farmLevy)}"; its button reads ${JSON.stringify(farmButton)}`,
  );
  const hutLevy = await clickTitled(spots.hutRoofs, "Spearmaker's hut");
  session.check(
    `with the levy standing the hut's panel counts its levied spearmaker, ${LEVY_MEN.spearmaker}, who keeps his place`,
    hutLevy?.rows?.Levy === '1 levied' && hutLevy.rows.Spearmaker === LEVY_MEN.spearmaker && hutLevy.rows.Places === '1 of 1',
    `the panel reads "${text(hutLevy)}"`,
  );
  await unselect();
  for (const layout of await bellLayout(BELL.dismiss)) {
    session.check(`at ${layout.size.width}x${layout.size.height} the bell, named Dismiss the levy, shows inside the page, clear of the clock, the Stockpiles panel with its Levied men row, the toolbar, the status line, the camera hint, the news, and the readiness reading`, layout.ok, layout.detail);
  }

  const follow = async (stop, words, carries, also = () => true) => {
    await session.reach(page, LEVY_STOPS[stop]);
    await session.still(page);
    const read = await reads(page);
    const man = person(stop, LEVY_MEN.followed);
    return { read, ok: read?.title === LEVY_MEN.followed && read.rows.Doing === words && read.rows.Carries === carries && man.levied && also(man), man };
  };
  await session.reach(page, LEVY_STOPS.fetching);
  await session.still(page);
  const squad = await click(page, settlerAt('fetching', LEVY_MEN.followed));
  const fetching = await click(page, settlerAt('fetching', LEVY_MEN.followed));
  const followedJob = fetching?.rows?.Job;
  session.check(
    `at ${await at(page)} a click on ${LEVY_MEN.followed} on his way to the hut selects his squad, \`${LEVY_SQUAD}\`, and a second opens his own panel: ${LEVY_WORDS.arming}, carrying nothing`,
    squad?.title === LEVY_SQUAD && fetching?.title === LEVY_MEN.followed && fetching.rows.Doing === LEVY_WORDS.arming && fetching.rows.Carries === 'Nothing' && person('fetching', LEVY_MEN.followed).arming,
    `the first click's panel reads "${text(squad)}"; the second's "${text(fetching)}"`,
  );
  const armed = await follow('armed', LEVY_WORDS.marching, 'A spear', (man) => man.spear && man.state === 'Marching');
  const armedRows = await stockpiles();
  session.check(
    `at ${await at(page)} ${LEVY_MEN.followed} has taken a spear and walks to the camp: ${LEVY_WORDS.marching}, Carries A spear`,
    armed.ok,
    `the panel reads "${text(armed.read)}"`,
  );
  session.check(
    `by ${await at(page)} every levied man holds a spear from the hut, and the Stockpiles panel counts the ${simAt.armed.spears} left`,
    leviedAt('armed').every((man) => man.spear) && armedRows['Spears in huts']?.value === String(simAt.armed.spears) && simAt.dusk.spears - simAt.armed.spears === leviedAt('armed').length,
    `src/sim: ${leviedAt('armed').map((man) => `${man.name} ${man.spear ? 'with' : 'without'} a spear`).join(', ')}; Spears in huts ${armedRows['Spears in huts']?.value}, ${simAt.dusk.spears} at the dusk`,
  );
  const gathered = await follow('gathered', LEVY_WORDS.standing, 'A spear', (man) => man.state === 'Standing');
  await session.screenshot(page, 'levy-gathered');
  session.check(
    `at ${await at(page)} the levy has gathered at the camp: ${LEVY_MEN.followed}'s panel reads ${LEVY_WORDS.standing}, and in src/sim every levied man stands on the camp's ground`,
    gathered.ok && leviedAt('gathered').every((man) => man.state === 'Standing' && man.fromCamp <= sim.campGround),
    `the panel reads "${text(gathered.read)}"; src/sim: ${leviedAt('gathered').map((man) => `${man.name} ${man.state} ${man.fromCamp.toFixed(1)} tiles from the center`).join(', ')}`,
  );
  const fighting = await follow('fighting', LEVY_WORDS.fighting, 'A spear', (man) => man.state === 'Fighting');
  const [shamblerFighting] = simAt.fighting.shamblers;
  session.check(
    `at ${await at(page)} the levy walks out to fight the stray within ${sim.levyGround} tiles of the camp: ${LEVY_WORDS.fighting}`,
    fighting.ok && leviedAt('fighting').every((man) => man.state === 'Fighting') && shamblerFighting?.fromCamp <= sim.levyGround,
    `the panel reads "${text(fighting.read)}"; src/sim puts the stray ${shamblerFighting?.fromCamp.toFixed(1)} tiles from the center`,
  );
  const wounded = await follow('wounded', LEVY_WORDS.fighting, 'A spear', (man) => man.health < 10);
  await session.screenshot(page, 'levy-levied-panel');
  session.check(
    `at ${await at(page)} the levied man's panel reads him fighting, wounded, with his spear`,
    wounded.ok && wounded.read.rows.Health === `${wounded.man.health} of 10, wounded`,
    `the panel reads "${text(wounded.read)}"`,
  );
  for (const size of READY_SIZES) {
    await page.setViewportSize(size);
    await session.settle(page);
    const [longest] = await measurePanels(page, ['villager']);
    const rows = await stockpiles();
    const stockpilesBox = (await uiBoxes(page)).stockpiles;
    session.check(
      `at ${size.width}x${size.height}, with the levy standing and its Levied men row shown, the settler panel with every row at its longest reading stays clear of the Stockpiles panel and shows every row`,
      Boolean(stockpilesBox) && rows['Levied men']?.shown && longest.box.y >= stockpilesBox.y + stockpilesBox.height && showsEveryRow(longest),
      `the panel of ${longest.rows} rows would be ${longest.box.width.toFixed(0)}x${longest.box.height.toFixed(0)} from y ${longest.box.y.toFixed(0)}, its rows taking ${longest.holds} of ${longest.shown} px; the Stockpiles panel ${describe(stockpilesBox)} ends at y ${stockpilesBox ? (stockpilesBox.y + stockpilesBox.height).toFixed(0) : 'missing'}; ${leviedRow(rows)}; Doing "${longest.chosen.Doing}", Carries "${longest.chosen.Carries}"`,
    );
  }
  await page.setViewportSize(CLIP);
  await session.settle(page);
  await session.still(page);
  const [shambler] = simAt.wounded.shamblers;
  const struck = await click(page, unitAim(LEVY_VIEW, shambler.x, shambler.y, STRAY_MIDDLE));
  session.check(
    `at ${await at(page)} a click on the stray among the spears reads it attacking, its health down to ${shambler.health} of 15`,
    struck?.title === 'Shambler' && struck.rows.Doing === 'Attacking a settler' && struck.rows.Health === `${shambler.health} of 15`,
    `the panel reads "${text(struck)}"`,
  );

  await session.reach(page, LEVY_STOPS.killed);
  await session.still(page);
  const killed = await reads(page);
  const killedNews = await newsLines();
  const killedRows = await stockpiles();
  await session.screenshot(page, 'levy-stockpiles');
  const clipTo = play.since();
  session.check(
    `at ${await at(page)}, before the dawn, the levy has killed the stray: its panel closes, nobody is killed, and in src/sim it fell at ${stray.fell.minute.slice(-5)} at night with ${stray.fell.health} health left before the last blow, ${stray.fell.fromCamp.toFixed(1)} tiles from the camp`,
    killed === null && simAt.killed.shamblers.length === 0 && !killedNews.some((line) => line.includes('killed')) && stray.fell.atNight && stray.fell.struck,
    `the panel reads "${text(killed)}"; news: ${killedNews.join(' | ') || 'no lines'}`,
  );
  session.check(
    'the Stockpiles panel still counts the levied men while the levy stands through the night',
    killedRows['Levied men']?.shown && killedRows['Levied men'].value === String(leviedAt('killed').length),
    leviedRow(killedRows),
  );

  await session.reach(page, LEVY_STOPS.dawn);
  await session.still(page);
  const toWork = await click(page, settlerAt('dawn', LEVY_MEN.exempt));
  session.check(
    `at the dawn, ${await at(page)}, the exempt farm's man ${LEVY_MEN.exempt} sets out for the field while the levy stands`,
    toWork?.title === LEVY_MEN.exempt && toWork.rows.Job === 'Farmer' && !/^(Levied|Idle|Resting)/.test(toWork.rows.Doing ?? '') && person('dawn', LEVY_MEN.exempt).task !== null && !person('dawn', LEVY_MEN.exempt).levied,
    `the panel reads "${text(toWork)}"`,
  );
  const dawnBell = await bellReads();
  session.check(
    `at the dawn, ${await at(page)}, the levy still stands at the camp: the bell reads Dismiss, and in src/sim every levied man stands on the camp's ground`,
    dawnBell.name === BELL.dismiss.name && leviedAt('dawn').length === men.length && leviedAt('dawn').every((man) => man.state === 'Standing' && man.fromCamp <= sim.campGround),
    `${JSON.stringify(dawnBell)}; src/sim: ${leviedAt('dawn').map((man) => `${man.name} ${man.state} ${man.fromCamp.toFixed(1)}`).join(', ')}`,
  );

  await session.reach(page, LEVY_STOPS.dismissed);
  await session.still(page);
  const working = await reads(page);
  const workingRows = await stockpiles();
  session.check(
    `at ${await at(page)}, with the levy standing, the exempt farm's man ${LEVY_MEN.exempt}, still selected, is at work in the field, not levied`,
    working?.title === LEVY_MEN.exempt && working.rows.Job === 'Farmer' && !/^(Levied|Idle)/.test(working.rows.Doing ?? '') && person('dismissed', LEVY_MEN.exempt).state === 'Working' && workingRows['Levied men']?.shown,
    `the panel reads "${text(working)}"; ${leviedRow(workingRows)}`,
  );
  await bell(BELL.dismiss).click();
  await bell(BELL.ring).waitFor({ timeout: 15_000 }).catch(() => {});
  await session.still(page);
  const dismissNews = await newsLines();
  const dismissedBell = await bellReads();
  const dismissedRows = await stockpiles();
  const dismissLine = dismissNews.find((line) => line.endsWith(' The levy is dismissed.'));
  session.check(
    `at ${await at(page)} a click on the bell dismisses the levy: the news reads "The levy is dismissed.", the bell reads Bell again, named Ring the bell, not pressed, and the Levied men row is hidden`,
    Boolean(dismissLine) && dismissedBell.name === BELL.ring.name && dismissedBell.face === BELL.ring.face && dismissedBell.pressed === 'false' && !dismissedRows['Levied men']?.shown,
    `${dismissNews.join(' | ') || 'no lines'}; ${JSON.stringify(dismissedBell)}; ${leviedRow(dismissedRows)}`,
  );
  session.check(
    `the news dates the dismissal's line ${LEVY_STOPS.dismissed.time}, the minute the clock reads when the bell is clicked`,
    dismissLine?.startsWith(`Day 8, ${LEVY_STOPS.dismissed.time}. `),
    `the line reads "${dismissLine ?? 'nothing'}"`,
  );

  await session.reach(page, LEVY_STOPS.back);
  await session.still(page);
  await unselect();
  const spearmaker = await click(page, settlerAt('back', LEVY_MEN.spearmaker));
  session.check(
    `at ${await at(page)} ${LEVY_MEN.spearmaker} is back at his place, Job Spearmaker, no longer levied, with his spear`,
    spearmaker?.title === LEVY_MEN.spearmaker && spearmaker.rows.Job === 'Spearmaker' && SPEARMAKER_DOING.test(spearmaker.rows.Doing ?? '') && spearmaker.rows.Carries === 'A spear' && simAt.back.settlers.every((settler) => !settler.levied),
    `the panel reads "${text(spearmaker)}"`,
  );
  await session.reach(page, LEVY_STOPS.carrying);
  await session.still(page);
  await unselect();
  const carrying = await click(page, settlerAt('carrying', LEVY_MEN.followed));
  const carried = person('carrying', LEVY_MEN.followed);
  session.check(
    `at ${await at(page)} ${LEVY_MEN.followed} works as he did before the bell, Job ${followedJob}, and carries food with his spear`,
    carrying?.title === LEVY_MEN.followed && carrying.rows.Job === followedJob && !/^Levied/.test(carrying.rows.Doing ?? '') && carrying.rows.Carries === '1 food, spear' && carried.spear && carried.carried === 3,
    `the panel reads "${text(carrying)}"`,
  );
  await session.finishClips(play.context, page, [{ label: 'levy-night', from: clipFrom, to: clipTo, ...LEVY_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

SCENARIOS.people = async (session) => {
  const { said } = siteDriver(session);
  const { panel, reads, text, click, uiBoxes, apart } = selectionDriver(session);
  const { lines } = hungerDriver(session);
  const at = async (page) => clockText(await session.gameMinutes(page));
  const run = spawnSync('bun', [BIRTHS_SCRIPT, PEOPLE_SETTLERS, BIRTHS_FED, String(PEOPLE_DAWNS.birth)], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) fail(`births.ts failed: ${run.stderr}`);
  const dawns = JSON.parse(run.stdout);
  const death = dawns.find((entry) => entry.dawn === PEOPLE_DAWNS.death);
  const birth = dawns.find((entry) => entry.dawn === PEOPLE_DAWNS.birth);
  const child = birth.born.find((born) => born.household === 1);
  session.check(
    'in src/sim the man of 60 dies of old age at the first dawn, nobody is born before the dawn of day 4, and a child is born to Merek and Elsi there, after which every count is above 0',
    death.people.died === 1 && dawns.every((entry) => entry === birth || entry.born.length === 0) && birth.born.length === 1 && Boolean(child) && Object.values(birth.people).every((count) => count > 0),
    JSON.stringify(dawns.map(({ news, born, people }) => ({ news, born: born.map(({ name }) => name), people }))),
  );

  const a = await session.open(CLIP, { record: true, search: `?seed=7&food=${BIRTHS_FED}&settlers=${PEOPLE_SETTLERS}`, clock: 'paused' });
  const { page } = a;
  await takeForageView(session, page, HIDES_YEAR_VIEW);
  const wrong = await giveYearOrders(session, page, FIREWOOD_YEAR_START, said);
  session.check(`at ${await at(page)} the year's ${FIREWOOD_YEAR_START.length} orders are given, each as its status line says`, wrong.length === 0, wrong.join(' | ') || 'all said');
  const tried = [];
  for (const aim of PEOPLE_CAMP_AIMS) {
    const read = await click(page, aim);
    tried.push(`${aim.x},${aim.y}: ${read?.title ?? 'nothing'}`);
    if (read?.title === 'Camp') break;
  }
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  const opening = await reads(page);
  session.check(
    `at ${await at(page)} a click on the camp selects it, and its panel reads the children, the workers, and the settlers of 50 or older that the settlers setting states, and no birth or death`,
    sameReading(opening, PEOPLE_OPENING),
    `${tried.join('; ')}; the panel reads "${text(opening)}"`,
  );
  const buttons = await panel(page).getByRole('button').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? node.textContent));
  session.check("the camp's panel holds no button but its close button", JSON.stringify(buttons) === JSON.stringify(['Close selection']), JSON.stringify(buttons));

  await session.reach(page, death.stop);
  const afterDeath = await reads(page);
  session.check(`at ${await at(page)}, after the first dawn, the panel counts the death of old age and one settler of 50 or older fewer`, sameReading(afterDeath, peopleReading(death.people)), text(afterDeath));

  const birthStop = clockMinutes(birth.stop);
  await session.reach(page, clockAt(birthStop - 5));
  const from = a.since();
  const stops = [];
  const heard = new Map();
  await session.runUntil(
    page,
    async () => {
      const minute = await session.gameMinutes(page);
      stops.push({ minute, read: await reads(page) });
      for (const line of await lines(page)) if (!heard.has(line)) heard.set(line, clockText(minute));
      return null;
    },
    { every: 1, until: clockAt(birthStop + 3) },
  );
  await session.still(page);
  await session.screenshot(page, 'people-dawn');
  const to = a.since() + 1;
  const before = peopleReading({ ...birth.people, children: birth.people.children - 1, born: birth.people.born - 1 });
  const after = peopleReading(birth.people);
  const turned = stops.findIndex(({ read }) => sameReading(read, after));
  session.check(
    `stepping a minute at a time across the dawn of day 4, the panel reads ${before.Children} children and "${before['This year']}" until the stop of ${clockText(birthStop)}, and from there ${after.Children} and "${after['This year']}"`,
    turned > 0 && stops[turned].minute === birthStop && stops.slice(0, turned).every(({ read }) => sameReading(read, before)) && stops.slice(turned).every(({ read }) => sameReading(read, after)),
    stops.map(({ minute, read }) => `${clockText(minute)}: ${read?.rows.Children} children / ${read?.rows['This year']}`).join('; '),
  );
  const bornLine = `${birth.news}. ${child.name} was born to Merek and Elsi.`;
  session.check(`the news says "${bornLine}" at the same stop`, heard.get(bornLine) === clockText(birthStop), [...heard.entries()].map(([line, when]) => `"${line}" by ${when}`).join('; ') || 'nothing');

  for (const size of READY_SIZES) {
    const where = `${size.width}x${size.height}`;
    await page.setViewportSize(size);
    await session.settle(page);
    await session.still(page);
    const read = await reads(page);
    const boxes = await uiBoxes(page);
    const { ok, detail } = apart(boxes);
    session.check(`at ${where} every reading of the camp's panel is above 0 and as src/sim gives it, and the panel covers no other panel`, ok && sameReading(read, after), `${text(read)}; ${detail}`);
    await session.screenshot(page, `people-camp-panel-${where}`);
    const settler = (await measurePanels(page, ['villager'])).find(({ kind }) => kind === 'villager');
    const [longest] = await measurePanels(page, ['camp'], true);
    const wrapped = await page.evaluate(() =>
      [...document.querySelectorAll('[data-panel-copy] dd > span')].map((value) => ({ label: value.parentElement.previousElementSibling.textContent, text: value.textContent, lines: value.getClientRects().length })),
    );
    await session.screenshot(page, `people-camp-longest-${where}`);
    await dropPanelCopies(page);
    const end = boxes.stockpiles ? boxes.stockpiles.y + boxes.stockpiles.height : null;
    session.check(
      `at ${where} the camp's panel, with every row at its longest reading, stays clear of the Stockpiles panel and shows every row`,
      end !== null && longest.box.y >= end && showsEveryRow(longest),
      `the panel of ${longest.rows} rows would be ${longest.box.width.toFixed(0)}x${longest.box.height.toFixed(0)} from y ${longest.box.y.toFixed(0)}, its rows taking ${longest.holds} of ${longest.shown} px; the Stockpiles panel ends at y ${end?.toFixed(0) ?? 'missing'}`,
    );
    session.check(
      `at ${where} the camp's panel at its longest readings is no taller than the settler's panel at its longest`,
      longest.box.height <= settler.box.height,
      `camp ${longest.box.height.toFixed(0)} px of ${longest.rows} rows, settler ${settler.box.height.toFixed(0)} px of ${settler.rows} rows`,
    );
    session.check(
      `at ${where} each row of the camp's panel reads on one line at its longest reading`,
      wrapped.length === longest.rows && wrapped.every(({ lines }) => lines === 1),
      wrapped.map(({ label, text, lines }) => `${label}: "${text}" on ${lines} line${lines === 1 ? '' : 's'}`).join('; '),
    );
  }
  await page.setViewportSize(CLIP);
  await session.settle(page);
  await session.finishClips(a.context, page, [{ label: 'people-dawn', from, to, ...PEOPLE_CLIP }]);
  session.check('no page errors', a.errors.length === 0, a.errors.join(' | ') || 'none');
};

/** The scenarios a sweep drives: every scenario but those that need a GPU, which run only by name. */
/**
 * The `palisade` scenario plays seed 7 with `PALISADE_FOOD` at the camp and no house, so all 8 settlers sleep at the
 * camp and live to the stray of day 7, and gives at 08:00 on day 1 a Chop drag and three drags of the Palisade tool:
 * a row south of the camp across the stray's way, in two drags with a gap between them, the first of which crosses a
 * tree, and a diagonal north of the camp. Every segment lies within 10 tiles of the camp's center, so the rule that
 * keeps a stray 20 tiles from every building leaves the stray's tile where it is without them. `scripts/palisade.ts`
 * plays the same game in `src/sim` and gives each line's tiles and refusals, each segment's finish, the stray's walk,
 * and at each stop the segments, a site's logs, work, and builders, the stray's place, and a preview's line.
 */
const PALISADE_FOOD = 1000;
const PALISADE_SEARCH = `?seed=7&food=${PALISADE_FOOD}`;
const PALISADE_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/palisade.ts');
const PALISADE_VIEW = HIDES_YEAR_VIEW;
const PALISADE_ORDERS = [{ chop: [90, 104, 102, 124] }, { palisade: [139, 135, 132, 135] }, { palisade: [130, 135, 115, 135] }, { palisade: [123, 122, 127, 118] }];
/** The tile the two drags of the row leave open, the gap of the palisade. */
const PALISADE_GAP = [131, 135];
const PALISADE_STOPS = {
  waiting: { day: 1, time: '12:00', site: [120, 135] },
  rising: { day: 2, time: '10:50', site: [120, 135] },
  built: { day: 4, time: '12:00', site: [120, 135] },
  midnight: { day: 5, time: '00:00', preview: [118, 138, 124, 132] },
  alarm: { day: 7, time: '19:55' },
  approach: { day: 7, time: '21:00' },
  turned: { day: 7, time: '22:20' },
  gap: { day: 7, time: '23:50' },
  through: { day: 8, time: '00:10' },
  removed: { day: 8, time: '08:00', site: [120, 135], remove: [120, 135] },
  after: { day: 8, time: '08:05', site: [120, 135] },
};
/** A segment's middle, 0.75 m over its tile, which a click aims at. */
const SEGMENT_MIDDLE = 0.75;
/** The box around a tile's pixel whose picture a check compares. */
const SEGMENT_HALF = 14;

/** The mean difference, in channel steps, of the box `box` of one screenshot `width` pixels wide and the box `other` of another, the same box unless given. */
function boxChange(pngA, pngB, width, box, other = box) {
  const a = ffmpeg(['-i', pngA, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const b = pngB === pngA ? a : ffmpeg(['-i', pngB, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  let total = 0;
  for (let dy = 0; dy < box.height; dy++) {
    for (let dx = 0; dx < box.width; dx++) {
      const i = ((box.y + dy) * width + box.x + dx) * 3;
      const j = ((other.y + dy) * width + other.x + dx) * 3;
      for (let channel = 0; channel < 3; channel++) total += Math.abs(a[i + channel] - b[j + channel]);
    }
  }
  return total / (box.width * box.height * 3);
}
/** A box that changes by more than this many channel steps has changed in a way the eye sees. */
const SEGMENT_CHANGE = 8;

/** The accessible name of the label over a palisade site, or over a line of them that touch. */
const PALISADE_LABEL = /^Palisade (site|line of \d+ sites)$/;
/** How many groups the tiles make, each tile with every tile beside it or at its corner. */
function touchingGroups(tiles) {
  const left = new Set(tiles.map(([x, y]) => `${x},${y}`));
  let groups = 0;
  for (const start of left) {
    groups++;
    const queue = [start];
    left.delete(start);
    while (queue.length > 0) {
      const [x, y] = queue.pop().split(',').map(Number);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const next = `${x + dx},${y + dy}`;
          if (left.delete(next)) queue.push(next);
        }
      }
    }
  }
  return groups;
}
const segmentWords = (count) => `${count} palisade ${count === 1 ? 'segment' : 'segments'}`;
const tookNoneWords = (count, done) => (count === 0 ? '' : ` ${count} ${count === 1 ? 'tile' : 'tiles'} of the line ${done ? 'took' : count === 1 ? 'takes' : 'take'} none.`);

SCENARIOS.palisade = async (session) => {
  const errors = [];
  const { reads, text, click } = selectionDriver(session);
  const { said } = siteDriver(session);
  const run = spawnSync('bun', [PALISADE_SIM, String(PALISADE_FOOD), JSON.stringify(PALISADE_ORDERS), JSON.stringify(Object.values(PALISADE_STOPS))], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (run.status !== 0) fail(`palisade.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout);
  const at = Object.fromEntries(Object.keys(PALISADE_STOPS).map((name, index) => [name, sim.stops[index]]));
  const [chop, ...lines] = sim.given;
  const placed = lines.reduce((sum, { outcome }) => sum + outcome.tiles, 0);
  const walk = sim.stray.walk.map(([x, y]) => `${x},${y}`);
  const gapAt = walk.indexOf(PALISADE_GAP.join(','));
  session.check(
    'in src/sim the first stray of day 7 walks to the palisade and through its gap, and never stands on a segment',
    gapAt > 0 && !sim.stray.onSegment && sim.stray.walk.slice(0, gapAt).every(([, y]) => y > PALISADE_GAP[1]) && sim.stray.walk.slice(gapAt + 1).some(([, y]) => y < PALISADE_GAP[1]),
    `out on (${sim.stray.tile}) at ${sim.stray.out.minute}; its walk ${walk.join(' ')}; on a segment: ${sim.stray.onSegment}`,
  );
  session.check(
    `in src/sim every one of the ${placed} segments stands before the dusk of day 7`,
    sim.finished.length === placed && at.built.standing === placed,
    `${sim.finished.length} finished, the last on (${sim.finished.at(-1)?.tile}) at ${sim.finished.at(-1)?.minute}`,
  );

  const aim = (tiles) => aimSeven(PALISADE_VIEW, tiles, true);
  const segmentAt = (tile) => aimSeven(PALISADE_VIEW, [[tile[0], tile[1], SEGMENT_MIDDLE]])[0];
  const strayAt = (stop) => aimSeven(PALISADE_VIEW, [[stop.stray.x - 0.5, stop.stray.y - 0.5, STRAY_MIDDLE]])[0];
  const box = ({ x, y }) => ({ x: x - SEGMENT_HALF, y: y - SEGMENT_HALF, width: 2 * SEGMENT_HALF, height: 2 * SEGMENT_HALF });
  const segmentsRow = async (page) => {
    const found = /Palisade segments(\d+)/.exec((await page.getByRole('status', { name: 'Stockpiles' }).textContent()) ?? '');
    return found ? Number(found[1]) : null;
  };
  const sitePanel = (stop) => ({
    title: 'Palisade site',
    Logs: `${stop.site.logs}/2`,
    Work: stop.site.logs < 2 ? 'Waiting for materials' : `${Math.floor((stop.site.work * 100) / stop.site.workTicks)}%`,
    Builders: String(stop.site.builders),
  });
  const readsSite = (read, wanted) => read?.title === wanted.title && read.rows.Logs === wanted.Logs && read.rows.Work === wanted.Work && read.rows.Builders === wanted.Builders;
  const heard = new Map();
  const keepNews = async (page) => {
    const lines = (await page.getByRole('log', { name: 'Settlement news' }).count()) > 0 ? await page.getByRole('log', { name: 'Settlement news' }).locator('p').allTextContents() : [];
    for (const line of lines) if (!heard.has(line)) heard.set(line, clockText(await session.gameMinutes(page)));
  };
  const reachStop = async (page, name) => {
    await session.reach(page, PALISADE_STOPS[name]);
    await session.still(page);
    await keepNews(page);
  };

  const play = await session.open(CLIP, { record: true, search: PALISADE_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page, PALISADE_VIEW);
  const [c0, c1] = aim([chop.order.chop.slice(0, 2), chop.order.chop.slice(2)]);
  await page.keyboard.press('KeyC');
  await session.drag(page, c0, c1);
  const chopped = await said(page, /trees? marked for felling/);
  session.check('a Chop drag at 08:00 on day 1 marks the trees src/sim marks', chopped === `${chop.outcome.tiles} trees marked for felling.`, `"${chopped}"`);
  await page.keyboard.press('Escape');

  await page.keyboard.press('KeyN');
  const tool = page.getByRole('button', { name: 'Palisade', exact: true });
  const hover = await said(page, /^Click to place a palisade segment here/);
  session.check(
    'the N key picks the Palisade tool, whose button is pressed, shows its key, and says what a drag does, and over the map the status line says what a click or a drag does there',
    (await tool.getAttribute('aria-pressed')) === 'true' && (await tool.getAttribute('aria-keyshortcuts')) === 'KeyN' && /N$/.test((await tool.innerText()).trim()) &&
      (await tool.getAttribute('title')) === 'Palisade (N)' && hover === 'Click to place a palisade segment here, or drag to draw a line of them.',
    `pressed ${await tool.getAttribute('aria-pressed')}, keys ${await tool.getAttribute('aria-keyshortcuts')}, title "${await tool.getAttribute('title')}", face "${(await tool.innerText()).replace(/\s+/g, ' ')}"; "${hover}"`,
  );
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  await session.screenshot(page, 'palisade-1-toolbar');
  const toolbar = await page.getByRole('toolbar', { name: 'Orders' }).boundingBox();
  const buttons = page.getByRole('toolbar', { name: 'Orders' }).getByRole('button');
  const names = await buttons.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  const boxes = [];
  for (let index = 0; index < (await buttons.count()); index++) boxes.push(await buttons.nth(index).boundingBox());
  const inside = boxes.every((b) => b && b.y >= 0 && b.y + b.height <= CLIP.height && b.x >= 0 && b.x + b.width <= CLIP.width);
  const apart = boxes.every((b, index) => index === 0 || b.y >= boxes[index - 1].y + boxes[index - 1].height);
  session.check(
    `at ${CLIP.width} by ${CLIP.height} the toolbar holds its ${TOOLBAR_TOOLS.length} tools in one column, Palisade above Cancel, each whole on the page and none over another`,
    JSON.stringify(names) === JSON.stringify(TOOLBAR_TOOLS) && inside && apart,
    `${names.join(', ')}; the column runs from ${toolbar.y.toFixed(1)} to ${(toolbar.y + toolbar.height).toFixed(1)} px of ${CLIP.height}, ${toolbar.y.toFixed(1)} px free above it and ${(CLIP.height - toolbar.y - toolbar.height).toFixed(1)} below; tools ${boxes.map((b) => `${b.y.toFixed(0)}+${b.height.toFixed(0)}`).join(' ')}`,
  );

  const ordered = await session.screenshot(page, 'palisade-2-before');
  const clipFrom = play.since();
  for (const [index, { order, line, outcome }] of lines.entries()) {
    const [x0, y0, x1, y1] = order.palisade;
    const [from, to] = aim([[x0, y0], [x1, y1]]);
    const fits = line.filter(([, , refusal]) => refusal === null).length;
    const pending = `Release to place ${segmentWords(fits)}.${tookNoneWords(line.length - fits, false)}`;
    await page.mouse.move(from.x, from.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    const before = await said(page, pending);
    await session.still(page);
    if (index === 0) {
      const shot = await session.screenshot(page, 'palisade-3-preview');
      const pixels = orderPixels(shot, CLIP.width, toolbar);
      session.check(
        `before the release, by day, the preview marks the ${fits} tiles of the first line that take a segment and the ${line.length - fits} that refuse one`,
        pixels.fits > 0 && pixels.blocks > 0 && line.length - fits > 0,
        `${pixels.fits} fits and ${pixels.blocks} blocks pixels; src/sim refuses ${line.filter(([, , refusal]) => refusal).map(([x, y, refusal]) => `(${x}, ${y}) for ${refusal}`).join(', ')}`,
      );
    }
    session.check(`drag ${index + 1} from (${x0}, ${y0}) toward (${x1}, ${y1}): before the release the status line counts the tiles that take a segment and those that refuse one`, before === pending, `"${before}"`);
    await page.mouse.up();
    const done = `${segmentWords(outcome.tiles)} placed.${tookNoneWords(outcome.refused, true)}`;
    const after = await said(page, done);
    session.check(`drag ${index + 1}: on the release the status line says how many segments it placed`, after === done, `"${after}"`);
  }
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const labels = await page.getByRole('status', { name: PALISADE_LABEL }).count();
  const groups = touchingGroups(lines.flatMap(({ line }) => line.filter(([, , refusal]) => refusal === null).map(([x, y]) => [x, y])));
  session.check(
    `each line of segment sites that touch, by side or corner, has one label: ${groups} labels over the ${placed} sites`,
    labels === groups,
    `${labels} labels: ${(await page.getByRole('status', { name: PALISADE_LABEL }).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))).join(', ')}`,
  );

  await reachStop(page, 'waiting');
  const waiting = await click(page, segmentAt(PALISADE_STOPS.waiting.site));
  session.check(`at ${at.waiting.minute} a click on the segment (${PALISADE_STOPS.waiting.site}) reads it as a site with no log yet`, readsSite(waiting, sitePanel(at.waiting)), `${text(waiting)}; src/sim: ${JSON.stringify(at.waiting.site)}`);
  await page.keyboard.press('Escape');
  await reachStop(page, 'rising');
  const rising = await click(page, segmentAt(PALISADE_STOPS.rising.site));
  await session.screenshot(page, 'palisade-4-site-panel');
  session.check(
    `at ${at.rising.minute} the segment's site panel reads its 2 logs, its work, and its one builder`,
    readsSite(rising, sitePanel(at.rising)) && at.rising.site.builders === 1,
    `${text(rising)}; src/sim: ${JSON.stringify(at.rising.site)}`,
  );
  await page.keyboard.press('Escape');

  await reachStop(page, 'built');
  const built = await click(page, segmentAt(PALISADE_STOPS.built.site));
  await session.screenshot(page, 'palisade-5-built-panel');
  session.check(
    'a finished segment\'s panel names it, reads it as built, and holds the button that removes it',
    built?.title === 'Palisade' && built.rows.Segment === 'Built' && (await page.getByRole('button', { name: 'Remove the segment' }).isVisible()),
    text(built),
  );
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const day = await session.screenshot(page, 'palisade-6-day');
  const row = PALISADE_STOPS.built.site;
  const wallBox = box(segmentAt(row));
  {
    const change = boxChange(ordered, day, CLIP.width, wallBox);
    session.check(`by day the segment (${row}) stands where there was bare ground`, change > SEGMENT_CHANGE, `mean difference ${change.toFixed(1)} over the ${2 * SEGMENT_HALF} px box around it, needs more than ${SEGMENT_CHANGE}`);
  }
  const standing = await segmentsRow(page);
  session.check(`the Stockpiles panel counts the ${at.built.standing} finished segments`, standing === at.built.standing && (await page.getByRole('status', { name: PALISADE_LABEL }).count()) === 0, `Palisade segments ${standing}`);
  const cut = play.since();

  await reachStop(page, 'midnight');
  const night = await session.screenshot(page, 'palisade-7-midnight');
  {
    const land = box(segmentAt([row[0], row[1] + 3]));
    const change = boxChange(night, night, CLIP.width, wallBox, land);
    session.check(
      `at midnight the segment (${row}) shows against the land 3 tiles south of it`,
      change > SEGMENT_CHANGE,
      `mean difference ${change.toFixed(1)} between the ${2 * SEGMENT_HALF} px boxes around the two, needs more than ${SEGMENT_CHANGE}`,
    );
  }
  const [p0, p1] = aim([PALISADE_STOPS.midnight.preview.slice(0, 2), PALISADE_STOPS.midnight.preview.slice(2)]);
  const preview = at.midnight.preview;
  const previewFits = preview.filter(([, , refusal]) => refusal === null).length;
  const pending = `Release to place ${segmentWords(previewFits)}.${tookNoneWords(preview.length - previewFits, false)}`;
  await page.keyboard.press('KeyN');
  await page.mouse.move(p0.x, p0.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(p1.x, p1.y, { steps: 8 });
  const nightLine = await said(page, pending);
  await session.still(page);
  const nightShot = await session.screenshot(page, 'palisade-8-preview-midnight');
  const nightPixels = orderPixels(nightShot, CLIP.width, toolbar);
  session.check(
    'at midnight a drag across the palisade previews the tiles that take a segment and the segments that refuse one, and counts them',
    nightLine === pending && nightPixels.fits > 0 && nightPixels.blocks > 0 && preview.some(([, , refusal]) => refusal === 'site'),
    `"${nightLine}"; ${nightPixels.fits} fits and ${nightPixels.blocks} blocks pixels; src/sim: ${preview.map(([x, y, refusal]) => `(${x}, ${y}) ${refusal ?? 'fits'}`).join(', ')}`,
  );
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  session.check('Escape before the release orders nothing', (await page.getByRole('status', { name: PALISADE_LABEL }).count()) === 0 && (await segmentsRow(page)) === at.built.standing, `Palisade segments ${await segmentsRow(page)}`);

  await reachStop(page, 'alarm');
  const alarmLine = `Day 7, ${sim.stray.alarm.minute.slice(-5)}. A shambler comes from the ${sim.stray.alarm.side}.`;
  session.check('the news says that a shambler comes from the south', heard.has(alarmLine), `${[...heard.keys()].join(' | ') || 'no lines'}; wanted ${alarmLine}`);
  await reachStop(page, 'approach');
  const strayFrom = play.since();
  const shambler = (read, doing) => read?.title === 'Shambler' && read.rows.Doing === doing;
  await reachStop(page, 'turned');
  const turned = await click(page, strayAt(at.turned));
  session.check(
    `at ${at.turned.minute} the stray, south of the palisade, has turned toward its gap`,
    shambler(turned, 'Walking to the settlement') && Math.floor(at.turned.stray.x) === PALISADE_GAP[0] && at.turned.stray.y > PALISADE_GAP[1] + 1,
    `${text(turned)}; src/sim puts it at (${at.turned.stray.x.toFixed(2)}, ${at.turned.stray.y.toFixed(2)})`,
  );
  await page.keyboard.press('Escape');
  await reachStop(page, 'gap');
  const inGap = await click(page, strayAt(at.gap));
  await session.screenshot(page, 'palisade-9-gap');
  session.check(
    `at ${at.gap.minute} a click on the gap (${PALISADE_GAP}) selects the stray that walks through it`,
    inGap?.title === 'Shambler' && Math.floor(at.gap.stray.x) === PALISADE_GAP[0] && Math.floor(at.gap.stray.y) === PALISADE_GAP[1],
    `${text(inGap)}; src/sim puts it at (${at.gap.stray.x.toFixed(2)}, ${at.gap.stray.y.toFixed(2)})`,
  );
  await page.keyboard.press('Escape');
  await reachStop(page, 'through');
  const through = await click(page, strayAt(at.through));
  session.check(`at ${at.through.minute} the stray stands north of the palisade, on the camp's side`, through?.title === 'Shambler' && at.through.stray.y < PALISADE_GAP[1], `${text(through)}; src/sim puts it at (${at.through.stray.x.toFixed(2)}, ${at.through.stray.y.toFixed(2)})`);
  await page.keyboard.press('Escape');
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const strayTo = play.since();

  await reachStop(page, 'removed');
  const removeAt = segmentAt(PALISADE_STOPS.removed.remove);
  const kept = await session.screenshot(page, 'palisade-10-before-removal');
  const segment = await click(page, removeAt);
  const removeButton = page.getByRole('button', { name: 'Remove the segment' });
  const offered = segment?.title === 'Palisade' && (await removeButton.isVisible());
  if (offered) await removeButton.click();
  await session.settle(page);
  const left = await reads(page);
  await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
  await session.still(page);
  const removed = await session.screenshot(page, 'palisade-11-removed');
  const counted = await segmentsRow(page);
  session.check(
    `at ${at.removed.minute} the Remove button of a finished segment's panel takes it down: the panel closes and the Stockpiles panel counts one segment fewer`,
    offered && left === null && counted === at.removed.standing - 1,
    `${text(segment)}; after the press ${text(left)}; Palisade segments ${counted}, ${at.removed.standing} before`,
  );
  {
    const change = boxChange(kept, removed, CLIP.width, box(removeAt));
    session.check(`the removed segment (${PALISADE_STOPS.removed.remove}) is gone from the picture`, change > SEGMENT_CHANGE, `mean difference ${change.toFixed(1)} over the ${2 * SEGMENT_HALF} px box around it, needs more than ${SEGMENT_CHANGE}`);
  }
  await reachStop(page, 'after');
  const gone = await click(page, removeAt);
  session.check(
    'its tile is open ground again, which a click selects nothing on, and src/sim frees its slot and gives no log back',
    gone === null && at.after.site.state === 'Free',
    `${text(gone)}; src/sim: ${JSON.stringify(at.after.site)}`,
  );

  await session.finishClips(play.context, page, [
    { label: 'palisade-built', from: clipFrom, to: cut, decimate: true, width: 560, frames: 48 },
    { label: 'palisade-gap', from: strayFrom, to: strayTo, decimate: true, width: 560, frames: 40 },
  ]);
  errors.push(...play.errors);
  session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
};

/**
 * The `breaking` scenario plays `palisade`'s page, `?seed=7&food=1000` with no house, and gives at 08:00 on day 1 a
 * Chop drag and one drag of the Palisade tool: a column of 30 segments 13 tiles west of the camp, from the tile below
 * the rock north of the camp to the rock south of it. The first stray of day 7 comes out west of it, and the way round
 * the column, by the land north of that rock, is so long that it breaks the segment in its way and walks in. A second
 * page gives the same orders and, at midnight, takes down the segment beside the one the stray strikes, so the stray
 * walks round through that opening and leaves the struck segment standing, damaged, into the day. `scripts/palisade.ts`
 * plays both pages in `src/sim`.
 */
const BREAKING_ORDERS = [{ chop: [90, 104, 102, 124] }, { palisade: [114, 113, 114, 142] }];
/** Closer than `palisade`'s view, from which the four corners of the two drags still pick their own tiles. */
const BREAKING_VIEW = { wheel: -650, turn: { x: 0, y: 0 }, pan: { x: 213, y: 93 } };
/** The wheel that takes `BREAKING_VIEW` closer for the night, about the same look-at point, (110.02, 126.98). */
const CLOSER_WHEEL = -400;
/** `BREAKING_VIEW` with `CLOSER_WHEEL` after it, as `aim.ts` reaches it: the wheel first, then the pan that brings the look-at point back. */
const NIGHT_VIEW = { wheel: -1050, turn: { x: 0, y: 0 }, pan: { x: 388, y: 169 } };
/** A segment of the column 5 tiles north of the one the stray breaks, which no blow reaches, for the pixel checks. */
const WHOLE_SEGMENT = [114, 122];
const BREAKING_STOPS = {
  built: { day: 4, time: '12:00' },
  dusk: { day: 7, time: '19:00' },
  approach: { day: 7, time: '22:30' },
  breaking: { day: 7, time: '22:45' },
  struck: { day: 7, time: '23:30', site: [114, 127] },
  midnight: { day: 8, time: '00:00', site: [114, 127] },
  standing: { day: 8, time: '01:42', site: [114, 127] },
  fallen: { day: 8, time: '01:43', site: [114, 127] },
  opening: { day: 8, time: '01:50' },
  inside: { day: 8, time: '02:00' },
};
/** The second page's stops: at midnight it takes down the segment south of the struck one. */
const HELD_STOPS = {
  midnight: { day: 8, time: '00:00', site: [114, 127], remove: [114, 128] },
  day: { day: 8, time: '08:00', site: [114, 127] },
};
/** The damage mark's pure color, `#ff2b1c`, unlit and drawn past the fog, so it reads the same by day and at night. */
const DAMAGE_RED = ([r, g, b]) => r >= 225 && g <= 90 && b <= 80;
/** The box around a segment's rail whose damage-red pixels a check counts, and the fewest a damaged segment shows. */
const DAMAGE_HALF = 16;
const DAMAGE_LEAST = 10;
/** The rail's height, where the mark's band is centered, in meters over the tile. */
const RAIL_RISE = 0.95;
/**
 * From `NIGHT_VIEW` a segment's picking box, 3 m tall, hides the lower part of the one north of it and the shambler
 * that stands west of it or in the opening. A click on a segment aims this many pixels right of its middle, on its
 * east face, a click on the shambler that breaks one aims up and to the left of its middle, and one on the shambler in
 * the opening to the left of its middle, each off every segment's box and within reach of the shambler. The game's picker,
 * played on the stop's units in `src/sim`, takes the segment or the shambler there and 2 px round it.
 */
const SEGMENT_FACE = 14;
const BREAKER_ASIDE = { x: -18, y: -22 };
const OPENING_ASIDE = { x: -12, y: 0 };
/** The clip keeps the clock and the column round the struck segment. */
const BREAKING_CLIP = { crop: { x: 224, y: 0, width: 528, height: 400 }, decimate: true, width: 480, colors: 48, frames: 60 };

function markPixels(png, width, { x, y }) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  let count = 0;
  for (let dy = -DAMAGE_HALF; dy < DAMAGE_HALF; dy++) {
    for (let dx = -DAMAGE_HALF; dx < DAMAGE_HALF; dx++) {
      const i = ((y + dy) * width + x + dx) * 3;
      if (DAMAGE_RED([pixels[i], pixels[i + 1], pixels[i + 2]])) count++;
    }
  }
  return count;
}

SCENARIOS.breaking = async (session) => {
  const errors = [];
  const { text, click } = selectionDriver(session);
  const { said } = siteDriver(session);
  const play = (stops) => {
    const run = spawnSync('bun', [PALISADE_SIM, String(PALISADE_FOOD), JSON.stringify(BREAKING_ORDERS), JSON.stringify(Object.values(stops))], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (run.status !== 0) fail(`palisade.ts failed: ${run.stderr}`);
    const sim = JSON.parse(run.stdout);
    return { sim, at: Object.fromEntries(Object.keys(stops).map((name, index) => [name, sim.stops[index]])) };
  };
  const { sim, at } = play(BREAKING_STOPS);
  const held = play(HELD_STOPS);
  const [chop, line] = sim.given;
  const { stray } = sim;
  const segment = stray.breaking?.segment ?? [];
  const tile = (stop) => [Math.floor(stop.stray.x), Math.floor(stop.stray.y)];
  session.check(
    `in src/sim every one of the ${line.outcome.tiles} segments stands before the first stray comes out at the dusk of day 7`,
    line.outcome.tiles === 30 && line.outcome.refused === 0 && sim.finished.length === 30 && at.dusk.standing === 30 && stray.out.minute === 'day 7 19:12',
    `${sim.finished.length} finished, the last on (${sim.finished.at(-1)?.tile}) at ${sim.finished.at(-1)?.minute}; the stray out on (${stray.tile}) at ${stray.out.minute}`,
  );
  session.check(
    'in src/sim the stray stands at the column and breaks the segment in its way, which falls 380 ticks after its first blow, and walks in through the opening',
    segment.join() === '114,127' && stray.fell?.tick === stray.breaking.tick + 380 && at.breaking.stray.state === 'Breaking' && tile(at.opening).join() === segment.join() && at.inside.stray.x > segment[0] + 1 && !stray.onSegment,
    `breaking (${segment}) from ${stray.breaking?.minute}, fell at ${stray.fell?.minute}; at ${at.opening.minute} on (${tile(at.opening)}), at ${at.inside.minute} at (${at.inside.stray.x.toFixed(2)}, ${at.inside.stray.y.toFixed(2)})`,
  );
  session.check(
    'in src/sim, on the second page, the stray leaves the struck segment for the opening beside it, and the segment stands damaged into the day',
    held.at.midnight.stray.state === 'Breaking' && held.at.day.site.state === 'Built' && held.at.day.site.health === held.at.midnight.site.health && held.at.day.site.health < 40 && !held.sim.stray.fell && held.at.day.stray === null,
    `${JSON.stringify(held.at.midnight.site)} at midnight, ${JSON.stringify(held.at.day.site)} at ${held.at.day.minute}; damaged ${JSON.stringify(held.at.day.damaged)}`,
  );

  const rail = (tile) => aimSeven(NIGHT_VIEW, [[tile[0], tile[1], RAIL_RISE]])[0];
  const segmentAt = (tile) => {
    const { x, y } = aimSeven(NIGHT_VIEW, [[tile[0], tile[1], SEGMENT_MIDDLE]])[0];
    return { x: x + SEGMENT_FACE, y };
  };
  const strayAt = (stop, aside = { x: 0, y: 0 }) => {
    const { x, y } = aimSeven(NIGHT_VIEW, [[stop.stray.x - 0.5, stop.stray.y - 0.5, STRAY_MIDDLE]])[0];
    return { x: x + aside.x, y: y + aside.y };
  };
  const segmentsRow = async (page) => {
    const found = /Palisade segments(\d+)/.exec((await page.getByRole('status', { name: 'Stockpiles' }).textContent()) ?? '');
    return found ? Number(found[1]) : null;
  };
  const heard = new Map();
  const keepNews = async (page) => {
    const lines = (await page.getByRole('log', { name: 'Settlement news' }).count()) > 0 ? await page.getByRole('log', { name: 'Settlement news' }).locator('p').allTextContents() : [];
    for (const news of lines) if (!heard.has(news)) heard.set(news, clockText(await session.gameMinutes(page)));
  };
  const reachStop = async (page, stop) => {
    await session.reach(page, stop);
    await session.still(page);
    await keepNews(page);
  };
  const away = async (page) => {
    await page.keyboard.press('Escape');
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
  };
  const giveOrders = async (page) => {
    await takeForageView(session, page, BREAKING_VIEW);
    const [c0, c1, p0, p1] = aimSeven(BREAKING_VIEW, [chop.order.chop.slice(0, 2), chop.order.chop.slice(2), line.order.palisade.slice(0, 2), line.order.palisade.slice(2)], true);
    await page.keyboard.press('KeyC');
    await session.drag(page, c0, c1);
    const chopped = await said(page, /trees? marked for felling/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('KeyN');
    const pending = `Release to place ${segmentWords(line.outcome.tiles)}.`;
    await page.mouse.move(p0.x, p0.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.move(p1.x, p1.y, { steps: 8 });
    const before = await said(page, pending);
    await page.mouse.up();
    const placed = await said(page, `${segmentWords(line.outcome.tiles)} placed.`);
    await away(page);
    await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
    await page.mouse.wheel(0, CLOSER_WHEEL);
    await away(page);
    return { chopped, before, placed, pending };
  };
  const shamblerReads = (read, stop, doing) => read?.title === 'Shambler' && read.rows.Doing === doing && read.rows.Health === `${stop.stray.health} of 15`;
  const healthReads = (read, health) => read?.title === 'Palisade' && read.rows.Segment === 'Built' && read.rows.Health === `${health} of 40`;
  const marks = (png, label) => {
    const damaged = markPixels(png, CLIP.width, rail(segment));
    const whole = markPixels(png, CLIP.width, rail(WHOLE_SEGMENT));
    return { ok: damaged >= DAMAGE_LEAST && whole === 0, detail: `${damaged} damage-red pixels in the ${2 * DAMAGE_HALF} px box round the rail of (${segment}) ${label}, ${whole} round the whole segment (${WHOLE_SEGMENT}); needs at least ${DAMAGE_LEAST} and none` };
  };

  const first = await session.open(CLIP, { record: true, search: PALISADE_SEARCH, clock: 'paused' });
  const { page } = first;
  const given = await giveOrders(page);
  session.check(
    'at 08:00 on day 1 a Chop drag marks the trees and one drag of the Palisade tool down the column orders its 30 segments, as their status lines say',
    given.chopped === `${chop.outcome.tiles} trees marked for felling.` && given.before === given.pending && given.placed === `${segmentWords(line.outcome.tiles)} placed.`,
    `"${given.chopped}"; "${given.before}"; "${given.placed}"`,
  );
  await reachStop(page, BREAKING_STOPS.built);
  await reachStop(page, BREAKING_STOPS.dusk);
  session.check(`at ${at.dusk.minute} the Stockpiles panel counts the 30 segments, none of them damaged`, (await segmentsRow(page)) === 30 && at.dusk.damaged.length === 0, `Palisade segments ${await segmentsRow(page)}`);
  await reachStop(page, BREAKING_STOPS.approach);
  const alarmLine = `Day 7, ${stray.alarm.minute.slice(-5)}. A shambler comes from the ${stray.alarm.side}.`;
  session.check(`the news says that a shambler comes from the ${stray.alarm.side}`, heard.has(alarmLine), `${[...heard.keys()].join(' | ') || 'no lines'}; wanted ${alarmLine}`);
  const clipFrom = first.since();

  await reachStop(page, BREAKING_STOPS.breaking);
  const breaking = await click(page, strayAt(at.breaking, BREAKER_ASIDE));
  await session.screenshot(page, 'breaking-1-shambler-panel');
  session.check(
    `at ${at.breaking.minute} the stray stands at the segment (${segment}), and its panel says it is breaking the palisade`,
    shamblerReads(breaking, at.breaking, 'Breaking the palisade'),
    `${text(breaking)}; src/sim: ${JSON.stringify(at.breaking.stray)}`,
  );
  await away(page);

  await reachStop(page, BREAKING_STOPS.struck);
  const struck = await click(page, segmentAt(segment));
  await session.screenshot(page, 'breaking-2-segment-panel');
  session.check(
    `at ${at.struck.minute} the struck segment's panel reads its health below 40`,
    healthReads(struck, at.struck.site.health) && at.struck.site.health < 40,
    `${text(struck)}; src/sim: ${JSON.stringify(at.struck.site)}`,
  );
  await away(page);

  await reachStop(page, BREAKING_STOPS.midnight);
  const night = marks(await session.screenshot(page, 'breaking-3-mark-midnight'), `at ${at.midnight.minute}, health ${at.midnight.site.health}`);
  session.check('at midnight the damaged segment wears its red mark and a whole segment wears none', night.ok, night.detail);

  await reachStop(page, BREAKING_STOPS.standing);
  const standingShot = await session.screenshot(page, 'breaking-4-last-blow');
  const lastBlow = markPixels(standingShot, CLIP.width, rail(segment));
  await reachStop(page, BREAKING_STOPS.fallen);
  const fallenShot = await session.screenshot(page, 'breaking-5-fallen');
  const fellLine = `Day 8, ${stray.fell.minute.slice(-5)}. A palisade segment fell.`;
  session.check(`the news says that a palisade segment fell, at ${stray.fell.minute}`, heard.has(fellLine), `${[...heard.keys()].join(' | ') || 'no lines'}; wanted ${fellLine}`);
  {
    const counted = await segmentsRow(page);
    const change = boxChange(standingShot, fallenShot, CLIP.width, { x: rail(segment).x - SEGMENT_HALF, y: rail(segment).y - SEGMENT_HALF, width: 2 * SEGMENT_HALF, height: 2 * SEGMENT_HALF });
    const left = markPixels(fallenShot, CLIP.width, rail(segment));
    session.check(
      `at ${at.fallen.minute} the segment (${segment}) is gone from the picture with its mark, the Stockpiles panel counts one segment fewer, and its slot is a site again`,
      at.standing.site.health === 2 && at.fallen.site.state === 'Site' && counted === 29 && change > SEGMENT_CHANGE && lastBlow >= DAMAGE_LEAST && left === 0,
      `health ${at.standing.site.health} at ${at.standing.minute}, its slot ${at.fallen.site.state} at ${at.fallen.minute}; mean difference ${change.toFixed(1)} over the ${2 * SEGMENT_HALF} px box, needs more than ${SEGMENT_CHANGE}; damage-red ${lastBlow} before and ${left} after; Palisade segments ${counted}`,
    );
  }

  await reachStop(page, BREAKING_STOPS.opening);
  const inOpening = await click(page, strayAt(at.opening, OPENING_ASIDE));
  await session.screenshot(page, 'breaking-6-opening');
  session.check(
    `at ${at.opening.minute} a click on the opening (${segment}) selects the stray that walks in through it`,
    shamblerReads(inOpening, at.opening, 'Walking to the settlement') && tile(at.opening).join() === segment.join(),
    `${text(inOpening)}; src/sim puts it at (${at.opening.stray.x.toFixed(2)}, ${at.opening.stray.y.toFixed(2)})`,
  );
  await away(page);
  await reachStop(page, BREAKING_STOPS.inside);
  const inside = await click(page, strayAt(at.inside));
  session.check(
    `at ${at.inside.minute} the stray stands inside the palisade, east of the column, on the camp's side`,
    inside?.title === 'Shambler' && at.inside.stray.x > segment[0] + 1,
    `${text(inside)}; src/sim puts it at (${at.inside.stray.x.toFixed(2)}, ${at.inside.stray.y.toFixed(2)})`,
  );
  await away(page);
  const clipTo = first.since();
  await session.finishClips(first.context, page, [{ label: 'breaking', from: clipFrom, to: clipTo, ...BREAKING_CLIP }]);
  errors.push(...first.errors);

  heard.clear();
  const second = await session.open(CLIP, { search: PALISADE_SEARCH, clock: 'paused' });
  const again = await giveOrders(second.page);
  session.check('the second page gets the same orders', again.chopped === given.chopped && again.placed === given.placed, `"${again.chopped}"; "${again.placed}"`);
  await reachStop(second.page, HELD_STOPS.midnight);
  const beside = await click(second.page, segmentAt(HELD_STOPS.midnight.remove));
  const removeButton = second.page.getByRole('button', { name: 'Remove the segment' });
  const offered = beside?.title === 'Palisade' && (await removeButton.isVisible());
  if (offered) await removeButton.click();
  await session.settle(second.page);
  await away(second.page);
  session.check(
    `at ${held.at.midnight.minute} the Remove button of the segment (${HELD_STOPS.midnight.remove}) beside the struck one takes it down`,
    offered && (await segmentsRow(second.page)) === 29,
    `${text(beside)}; Palisade segments ${await segmentsRow(second.page)}`,
  );
  await reachStop(second.page, HELD_STOPS.day);
  const day = marks(await session.screenshot(second.page, 'breaking-7-mark-day'), `at ${held.at.day.minute}, health ${held.at.day.site.health}`);
  session.check(`by day, at ${held.at.day.minute}, the damaged segment still wears its red mark and a whole segment wears none`, day.ok, day.detail);
  const byDay = await click(second.page, segmentAt(segment));
  await session.screenshot(second.page, 'breaking-8-segment-panel-day');
  session.check(
    `by day the damaged segment's panel reads the health the night left it`,
    healthReads(byDay, held.at.day.site.health) && held.at.day.site.health < 40,
    `${text(byDay)}; src/sim: ${JSON.stringify(held.at.day.site)}`,
  );
  await second.context.close();
  errors.push(...second.errors);
  session.check('no page errors', errors.length === 0, errors.join(' | ') || 'none');
};

/**
 * The `gates` scenario plays `palisade`'s page, `?seed=7&food=1000` with no house, so the settlers sleep at the camp,
 * and gives at 08:00 on day 1 two Chop drags west of the camp, a stockpile inside the ring, and four drags of the
 * Palisade tool round the camp, 4 tiles out: a closed square whose last tile would cut the camp off and so takes none.
 * On day 4 the player makes a segment of its south side a gate, and a drag across the last tile closes the ring. The
 * settlers carry logs in through the gate by day, the player closes it at each dusk once the last of them is in and
 * opens it in the morning. The first stray of day 7 breaks a segment of the closed ring, which falls, and the settlers
 * build it again at dawn. At 02:00 on day 9 the player takes down the segment beside the one the night's stray
 * strikes, so it walks in there, and at dawn a settler repairs the struck segment with a log. `scripts/gates.ts` plays
 * the same game in `src/sim` and gives every reading the scenario checks, and the pixel where the game's picker takes
 * each unit it clicks.
 */
const GATES_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/gates.ts');
const GATES_ORDERS = [
  { chop: [90, 104, 102, 124] },
  { chop: [90, 125, 106, 133] },
  { stockpile: [125, 124, 126, 124] },
  { palisade: [123, 123, 131, 123] },
  { palisade: [131, 124, 131, 131] },
  { palisade: [130, 131, 123, 131] },
  { palisade: [123, 130, 123, 124] },
];
/** The segment of the ring's south side that the player makes a gate, the tile whose segment closes the ring, and the segment taken down beside the second night's struck one. */
const GATE = [125, 131];
const LAST_TILE = [123, 124];
const BESIDE_STRUCK = [128, 131];
/** A segment of the south side that no blow reaches and no gate is made of, for the pixel checks. */
const PLAIN_SEGMENT = [129, 131];
/** The wheel at the page's middle that takes `PALISADE_VIEW` close to the ring, and the view it reaches, about the same look-at point. */
const RING_WHEEL = -500;
const RING_VIEW = { wheel: PALISADE_VIEW.wheel + RING_WHEEL, turn: { x: 0, y: 0 }, target: [124.99, 127.92] };
const GATES_STOPS = {
  built: { day: 4, time: '16:00', site: GATE, preview: [...LAST_TILE, ...LAST_TILE], gate: GATE, palisade: [...LAST_TILE, ...LAST_TILE], pick: [GATE] },
  ringed: { day: 4, time: '18:00', site: LAST_TILE },
  morning: { day: 7, time: '09:40' },
  through: { day: 7, time: '09:52', pick: ['Merek', 'Ysa'] },
  passed: { day: 7, time: '09:57' },
  dusk: { day: 7, time: '20:14', close: GATE, pick: [GATE] },
  waits: { day: 7, time: '20:15', site: GATE },
  closed: { day: 7, time: '20:16', site: GATE },
  night: { day: 7, time: '23:30' },
  breaking: { day: 8, time: '01:00', pick: ['stray'] },
  struck: { day: 8, time: '02:00', site: [127, 131], pick: [[127, 131]] },
  fallen: { day: 8, time: '03:44', site: [127, 131] },
  rebuilding: { day: 8, time: '05:45', site: [127, 131], pick: [[127, 131]] },
  rebuilt: { day: 8, time: '06:20', site: [127, 131] },
  opening: { day: 8, time: '07:00', open: GATE, pick: [GATE] },
  evening: { day: 8, time: '19:30' },
  shut: { day: 8, time: '20:30', close: GATE, pick: [GATE] },
  removal: { day: 9, time: '02:00', site: [127, 131], remove: BESIDE_STRUCK, pick: [BESIDE_STRUCK] },
  fetching: { day: 9, time: '04:55', site: [127, 131], pick: ['Merek'] },
  carrying: { day: 9, time: '05:10', site: [127, 131] },
  repairing: { day: 9, time: '05:30', site: [127, 131], pick: [[127, 131]] },
  repaired: { day: 9, time: '05:50', site: [127, 131] },
};
/** The gates' marks' pale color, `#f4efe0`, unlit and drawn past the fog, so it reads the same by day and at night. */
const GATE_PALE = ([r, g, b]) => Math.abs(r - 244) <= 10 && Math.abs(g - 239) <= 10 && Math.abs(b - 224) <= 12;
/** The box round a segment, from its foot to over its stakes' points, whose pale pixels a check counts. */
const GATE_BOX = { half: 16, rise: 1, reach: 26 };
/** The clip keeps the clock and the ring with the land south of it. */
const GATES_CLIP = { crop: { x: 224, y: 0, width: 528, height: 480 }, decimate: true, width: 480, colors: 48, frames: 70 };

function palePixels(png, width, { x, y }) {
  const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  let count = 0;
  for (let dy = -GATE_BOX.reach; dy < GATE_BOX.reach; dy++) {
    for (let dx = -GATE_BOX.half; dx < GATE_BOX.half; dx++) {
      const i = ((y + dy) * width + x + dx) * 3;
      if (GATE_PALE([pixels[i], pixels[i + 1], pixels[i + 2]])) count++;
    }
  }
  return count;
}

SCENARIOS.gates = async (session) => {
  const { text, click, reads } = selectionDriver(session);
  const { said } = siteDriver(session);
  const run = spawnSync('bun', [GATES_SIM, String(PALISADE_FOOD), JSON.stringify(GATES_ORDERS), JSON.stringify(Object.values(GATES_STOPS)), JSON.stringify(RING_VIEW)], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) fail(`gates.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout);
  const at = Object.fromEntries(Object.keys(GATES_STOPS).map((name, index) => [name, sim.stops[index]]));
  const [chopNear, chopFar, pile, ...lines] = sim.given;
  const ring = lines.flatMap(({ line }) => line.filter(([, , refusal]) => refusal === null).map(([x, y]) => [x, y]));
  const [first, second] = sim.strays;
  const struck = first?.breaking?.[0]?.segment ?? [];
  const repair = sim.repairs[0] ?? {};
  const aimOf = (stop, target) => stop.aims[String(target)];
  const after = (stop, event) => event !== undefined && stop.tick > event.tick;
  const lastTile = sim.given.at(-1).line.at(-1);

  session.check(
    'in src/sim the four drags order the ring of 32 tiles 4 tiles round the camp but its last tile, which would cut the camp off, and the 31 segments stand by 16:00 on day 4',
    lines.length === 4 && ring.length === 31 && lastTile.join() === `${LAST_TILE},divides` && sim.finished.filter((done) => !done.again).slice(0, 31).every(({ tick }) => tick < at.built.tick) && at.built.standing === 31,
    `${ring.length} sites, the last tile (${lastTile[0]}, ${lastTile[1]}) refused for ${lastTile[2]}; the 31st finished at ${sim.finished[30]?.minute}`,
  );
  const lastDrag = at.built.acts.palisade;
  session.check(
    `in src/sim, once the segment (${GATE}) is a gate, the drag across (${LAST_TILE}) places the segment that closes the ring, and it stands by ${at.ringed.minute}`,
    at.built.preview?.[0]?.[2] === 'divides' && at.built.acts.gate.gate === 'Open' && lastDrag.outcome.tiles === 1 && at.ringed.site.state === 'Built' && at.ringed.standing === 32 && at.ringed.gateCount === 1,
    `before the gate the preview refuses it for ${at.built.preview?.[0]?.[2]}; the gate ${at.built.acts.gate.gate}; the drag places ${lastDrag.outcome.tiles}; ${JSON.stringify(at.ringed.site)}`,
  );
  const byDay = sim.crossings.filter(({ minute }) => /^day [567] (0[5-9]|1[0-8]):/.test(minute));
  const onGate = (stop) => stop.gates[0]?.on ?? [];
  session.check(
    `in src/sim settlers step onto the open gate on days 5 to 7 by day, and Merek and Ysa stand on it at ${at.through.minute}`,
    byDay.length >= 10 && onGate(at.through).join() === 'Merek,Ysa' && aimOf(at.through, 'Merek') && aimOf(at.through, 'Ysa'),
    `${byDay.length} steps onto it, ${byDay.slice(0, 6).map(({ minute, name }) => `${name} at ${minute}`).join(', ')}, ...; on it at ${at.through.minute}: ${onGate(at.through).join(', ')}`,
  );
  session.check(
    `in src/sim the player closes the gate at ${at.dusk.minute} while Ysa, the last settler in, stands on it, it is closing at ${at.waits.minute} and closed at ${at.closed.minute}, and nobody is left outside`,
    onGate(at.dusk).join() === 'Ysa' && at.dusk.acts.close.gate === 'Closing' && onGate(at.waits).join() === 'Ysa' && at.waits.site.gate === 'Closing' && at.closed.site.gate === 'Closed' &&
      at.closed.settlers.every(({ x, y, state }) => x > 124 && x < 131 && y > 124 && y < 131 && state !== 'ShutOut'),
    `on it at ${at.dusk.minute}: ${onGate(at.dusk).join(', ')}; ${at.waits.site.gate} at ${at.waits.minute}, ${at.closed.site.gate} at ${at.closed.minute}; ${at.closed.settlers.length} settlers inside`,
  );
  session.check(
    'in src/sim the first stray of day 7 comes to the closed ring from the south, breaks the segment in its way, which falls 380 ticks after its first blow, and the settlers build it again at dawn',
    first.out.minute === 'day 7 19:12' && struck.join() === '127,131' && first.fell?.tick === first.breaking[0].tick + 380 && at.fallen.site.state === 'Site' && at.rebuilt.site.state === 'Built' &&
      sim.finished.some(({ tile, again, tick }) => again && tile.join() === struck.join() && tick < at.rebuilt.tick),
    `out on (${first.tile}) at ${first.out.minute}, alarm ${first.alarm?.minute} from the ${first.alarm?.side}; breaks (${struck}) from ${first.breaking?.[0]?.minute}, falls at ${first.fell?.minute}; built again at ${sim.finished.find(({ again }) => again)?.minute}`,
  );
  session.check(
    `in src/sim the stray of day 8 strikes (${struck}) again, and with (${BESIDE_STRUCK}) taken down at ${at.removal.minute} it walks in there, and at dawn Merek repairs (${struck}) with a log`,
    second?.breaking?.[0]?.segment.join() === struck.join() && !second.fell && at.removal.site.health < 40 && repair.name === 'Merek' && repair.segment.join() === struck.join() && repair.health === at.removal.site.health &&
      after(at.fetching, repair.took) && !after(at.fetching, repair.carrying) && after(at.carrying, repair.carrying) && !after(at.carrying, repair.working) && after(at.repairing, repair.working) && !after(at.repairing, repair.repaired) &&
      after(at.repaired, repair.repaired) && at.repaired.site.health === 40,
    `breaks from ${second?.breaking?.[0]?.minute}, ${at.removal.site.health} of 40 at ${at.removal.minute}; ${repair.name} takes it at ${repair.took?.minute}, picks up the log at ${repair.carrying?.minute}, works from ${repair.working?.minute}, done at ${repair.repaired?.minute}; deaths ${sim.deaths.map(({ name, minute }) => `${name} at ${minute}`).join(', ') || 'none'}`,
  );

  const box = (tile, rise = GATE_BOX.rise) => aimSeven(RING_VIEW, [[tile[0], tile[1], rise]])[0];
  const pale = (png, label) => {
    const gate = palePixels(png, CLIP.width, box(GATE));
    const plain = palePixels(png, CLIP.width, box(PLAIN_SEGMENT));
    return { gate, plain, detail: `${gate} pale pixels round the gate (${GATE}) ${label}, ${plain} round the plain segment (${PLAIN_SEGMENT})` };
  };
  const counted = async (page) => {
    const text = (await page.getByRole('status', { name: 'Stockpiles' }).textContent()) ?? '';
    return { segments: Number(/Palisade segments(\d+)/.exec(text)?.[1] ?? NaN), gates: Number(/Gates(\d+)/.exec(text)?.[1] ?? 0) };
  };
  const heard = new Map();
  const keepNews = async (page) => {
    const log = page.getByRole('log', { name: 'Settlement news' });
    const news = (await log.count()) > 0 ? await log.locator('p').allTextContents() : [];
    for (const line of news) if (!heard.has(line)) heard.set(line, clockText(await session.gameMinutes(page)));
  };
  const reachStop = async (page, name, options) => {
    await session.reach(page, GATES_STOPS[name], options);
    await session.still(page);
    await keepNews(page);
  };
  const away = async (page) => {
    await page.keyboard.press('Escape');
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
  };
  const press = async (page, name) => {
    const button = page.getByRole('button', { name });
    const shown = await button.isVisible();
    if (shown) await button.click();
    await session.settle(page);
    return shown;
  };
  /** Reads the panel until it shows `wanted` in its row, or 10 s pass: a press answers with the worker's next frame. */
  const panelAfter = async (page, row, wanted) => {
    const deadline = Date.now() + 10_000;
    let read = await reads(page);
    while (read?.rows[row] !== wanted && Date.now() < deadline) {
      await page.waitForTimeout(100);
      read = await reads(page);
    }
    return read;
  };
  const gateReads = (read, { gate, doors }) =>
    read?.title === 'Palisade' && read.rows.Segment === 'Built' && read.rows.Gate === gate && (doors === null ? !('Doors' in read.rows) : read.rows.Doors === doors) && read.rows.Health === '40 of 40';
  const buttons = async (page) => (await page.getByRole('region', { name: 'Selection' }).getByRole('button').evaluateAll((nodes) => nodes.filter((node) => !node.closest('[hidden]')).map((node) => node.getAttribute('aria-label') ?? node.textContent.trim())));
  const settlerReads = (read, name, doing) => read?.title === name && (doing === undefined || read.rows.Doing === doing);

  const play = await session.open(CLIP, { record: true, search: PALISADE_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page, PALISADE_VIEW);
  const aim = (tiles) => aimSeven(PALISADE_VIEW, tiles, true);
  const given = [];
  for (const [index, { order }] of [chopNear, chopFar].entries()) {
    const [from, to] = aim([order.chop.slice(0, 2), order.chop.slice(2)]);
    if (index === 0) await page.keyboard.press('KeyC');
    await session.drag(page, from, to);
    given.push(await said(page, `${sim.given[index].outcome.tiles} trees marked for felling.`));
  }
  await page.keyboard.press('Escape');
  {
    const [from, to] = aim([pile.order.stockpile.slice(0, 2), pile.order.stockpile.slice(2)]);
    await page.keyboard.press('KeyP');
    await session.drag(page, from, to);
    given.push(await said(page, `${pile.outcome.tiles} tiles join the stockpile zone.`));
    await page.keyboard.press('Escape');
  }
  session.check(
    'at 08:00 on day 1 two Chop drags mark the trees and a Stockpile drag lays the stockpile inside the ring, as their status lines say',
    given[0] === `${chopNear.outcome.tiles} trees marked for felling.` && given[1] === `${chopFar.outcome.tiles} trees marked for felling.` && given[2] === `${pile.outcome.tiles} tiles join the stockpile zone.`,
    given.map((line) => `"${line}"`).join('; '),
  );
  await page.keyboard.press('KeyN');
  const drags = [];
  for (const { order, line, outcome } of lines) {
    const [x0, y0, x1, y1] = order.palisade;
    const [from, to] = aim([[x0, y0], [x1, y1]]);
    const fits = line.filter(([, , refusal]) => refusal === null).length;
    const pending = `Release to place ${segmentWords(fits)}.${tookNoneWords(line.length - fits, false)}`;
    const done = `${segmentWords(outcome.tiles)} placed.${tookNoneWords(outcome.refused, true)}`;
    await page.mouse.move(from.x, from.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    const before = await said(page, pending);
    await page.mouse.up();
    drags.push({ before, pending, after: await said(page, done), done });
  }
  session.check(
    'four drags of the Palisade tool order the ring, and the status line of the last says that its last tile takes none',
    drags.every(({ before, pending, after, done }) => before === pending && after === done) && drags.at(-1).done.endsWith('1 tile of the line took none.'),
    drags.map(({ before, after }) => `"${before}" then "${after}"`).join('; '),
  );
  await away(page);
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, RING_WHEEL);
  await away(page);
  const labels = await page.getByRole('status', { name: PALISADE_LABEL }).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  await session.screenshot(page, 'gates-1-line-label');
  session.check(
    `the ${ring.length} sites of the ring, which touch by side or corner, wear one label, \`Palisade line of ${ring.length} sites\``,
    touchingGroups(ring) === 1 && labels.length === 1 && labels[0] === `Palisade line of ${ring.length} sites`,
    `${labels.length} labels: ${labels.join(', ')}`,
  );

  await reachStop(page, 'built');
  const [l0] = aimSeven(RING_VIEW, [LAST_TILE], true);
  await page.keyboard.press('KeyN');
  const refusedLine = 'Cannot build here. The palisade would cut land off from the camp.';
  await page.mouse.move(l0.x, l0.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(l0.x + 1, l0.y, { steps: 2 });
  const refused = await said(page, refusedLine);
  await session.screenshot(page, 'gates-2-refused-before-the-gate');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await away(page);
  session.check(
    `at ${at.built.minute}, before any gate, a drag across the ring's last tile (${LAST_TILE}) is refused, because the segment would cut the camp off`,
    refused === refusedLine && (await counted(page)).segments === 31,
    `"${refused}"; Palisade segments ${(await counted(page)).segments}`,
  );
  const plainShot = await session.screenshot(page, 'gates-3-before-the-gate');
  const segment = await click(page, aimOf(at.built, GATE));
  const segmentButtons = await buttons(page);
  session.check(
    `a click on the finished segment (${GATE}) reads it as no gate, with the Make button and no Doors row`,
    gateReads(segment, { gate: 'No', doors: null }) && segmentButtons.includes('Make a gate') && segmentButtons.includes('Remove the segment'),
    `${text(segment)}; buttons ${segmentButtons.join(', ')}`,
  );
  const made = (await press(page, 'Make a gate')) && (await panelAfter(page, 'Gate', 'Yes'));
  const madeButtons = await buttons(page);
  await session.screenshot(page, 'gates-4-gate-panel-open');
  session.check(
    'its Make button makes it a gate: the panel reads Gate Yes with Wall up, and Doors Open with Close, and the Stockpiles panel counts 1 gate',
    gateReads(made, { gate: 'Yes', doors: 'Open' }) && madeButtons.includes('Wall up the gate') && madeButtons.includes('Close the gate') && (await counted(page)).gates === 1,
    `${text(made)}; buttons ${madeButtons.join(', ')}; Gates ${(await counted(page)).gates}`,
  );
  await away(page);
  {
    const shot = await session.screenshot(page, 'gates-5-open-by-day');
    const before = pale(plainShot, 'before');
    const now = pale(shot, 'once it is a gate');
    const change = boxChange(plainShot, shot, CLIP.width, { x: box(GATE).x - GATE_BOX.half, y: box(GATE).y - GATE_BOX.reach, width: 2 * GATE_BOX.half, height: 2 * GATE_BOX.reach });
    session.check(
      'by day the open gate wears its pale lintel, its middle stakes gone, where the segment wore none, and a plain segment wears none',
      before.gate === 0 && now.gate > 0 && now.plain === 0 && change > SEGMENT_CHANGE,
      `${before.detail}; ${now.detail}; mean difference ${change.toFixed(1)} over the box, needs more than ${SEGMENT_CHANGE}`,
    );
  }
  await page.keyboard.press('KeyN');
  const pendingLast = 'Release to place 1 palisade segment.';
  await page.mouse.move(l0.x, l0.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(l0.x + 1, l0.y, { steps: 2 });
  const lastBefore = await said(page, pendingLast);
  await session.still(page);
  await session.screenshot(page, 'gates-6-closing-drag');
  await page.mouse.up();
  const lastAfter = await said(page, '1 palisade segment placed.');
  await away(page);
  session.check(
    `with the gate made, the same drag across (${LAST_TILE}) places the segment that closes the ring`,
    lastBefore === pendingLast && lastAfter === '1 palisade segment placed.' && (await page.getByRole('status', { name: 'Palisade site' }).count()) === 1,
    `"${lastBefore}" then "${lastAfter}"`,
  );
  await reachStop(page, 'ringed');
  {
    const now = await counted(page);
    session.check(
      `at ${at.ringed.minute} the ring stands closed: the Stockpiles panel counts ${at.ringed.standing} segments and 1 gate, and no site is left`,
      now.segments === at.ringed.standing && now.gates === 1 && (await page.getByRole('status', { name: PALISADE_LABEL }).count()) === 0,
      `Palisade segments ${now.segments}, Gates ${now.gates}`,
    );
  }

  await reachStop(page, 'morning');
  const dayFrom = play.since();
  await reachStop(page, 'through', { speed: '1' });
  await session.screenshot(page, 'gates-7-through-by-day');
  const merek = await click(page, aimOf(at.through, 'Merek'));
  await session.screenshot(page, 'gates-8-settler-on-the-gate');
  await page.keyboard.press('Escape');
  const ysa = await click(page, aimOf(at.through, 'Ysa'));
  session.check(
    `by day, at ${at.through.minute}, Merek and Ysa stand on the open gate (${GATE}), and a click on each there selects him and her`,
    settlerReads(merek, 'Merek') && settlerReads(ysa, 'Ysa'),
    `${text(merek)} | ${text(ysa)}; src/sim: ${at.through.settlers.filter(({ name }) => onGate(at.through).includes(name)).map(({ name, x, y }) => `${name} at (${x.toFixed(2)}, ${y.toFixed(2)})`).join(', ')}`,
  );
  await away(page);
  await reachStop(page, 'passed', { speed: '1' });
  const dayTo = play.since();

  await reachStop(page, 'dusk');
  const atDusk = await click(page, aimOf(at.dusk, GATE));
  const closing = (await press(page, 'Close the gate')) && (await panelAfter(page, 'Doors', 'Closing'));
  const closingButtons = await buttons(page);
  await session.screenshot(page, 'gates-9-panel-closing');
  session.check(
    `at ${at.dusk.minute}, while Ysa, the last settler in, stands on it, the gate's Close button leaves it closing: Doors Closing with Open`,
    gateReads(atDusk, { gate: 'Yes', doors: 'Open' }) && gateReads(closing, { gate: 'Yes', doors: 'Closing' }) && closingButtons.includes('Open the gate'),
    `before ${text(atDusk)}; after the press ${text(closing)}; buttons ${closingButtons.join(', ')}`,
  );
  await reachStop(page, 'waits');
  const waiting = await reads(page);
  await reachStop(page, 'closed');
  const shut = await reads(page);
  await session.screenshot(page, 'gates-10-panel-closed');
  session.check(
    `the gate waits for its tile to be empty: still closing at ${at.waits.minute}, with Ysa on it, and closed at ${at.closed.minute}, once she stepped off`,
    gateReads(waiting, { gate: 'Yes', doors: 'Closing' }) && gateReads(shut, { gate: 'Yes', doors: 'Closed' }),
    `${text(waiting)} | ${text(shut)}`,
  );
  await away(page);

  await reachStop(page, 'night');
  const alarm = `Day 7, ${first.alarm.minute.slice(-5)}. A shambler comes from the ${first.alarm.side}.`;
  session.check(`the news says that a shambler comes from the ${first.alarm.side}`, heard.has(alarm), `${[...heard.keys()].join(' | ') || 'no lines'}; wanted ${alarm}`);
  const closedNight = pale(await session.screenshot(page, 'gates-11-closed-at-night'), `closed at ${at.night.minute}`);
  const nightFrom = play.since();
  await reachStop(page, 'breaking', { speed: '2' });
  const breaker = await click(page, aimOf(at.breaking, 'stray'));
  await session.screenshot(page, 'gates-12-breaking');
  session.check(
    `at ${at.breaking.minute} the stray stands at the closed ring, before (${struck}), and its panel says it is breaking the palisade`,
    breaker?.title === 'Shambler' && breaker.rows.Doing === 'Breaking the palisade' && at.breaking.strays[0]?.state === 'Breaking',
    `${text(breaker)}; src/sim: ${JSON.stringify(at.breaking.strays)}`,
  );
  await away(page);
  const nightTo = play.since();
  await reachStop(page, 'struck');
  const hit = await click(page, aimOf(at.struck, struck));
  await session.screenshot(page, 'gates-13-struck');
  session.check(
    `at ${at.struck.minute} the struck segment's panel reads its health, ${at.struck.site.health} of 40`,
    hit?.title === 'Palisade' && hit.rows.Gate === 'No' && hit.rows.Health === `${at.struck.site.health} of 40` && at.struck.site.health < 40,
    `${text(hit)}; src/sim: ${JSON.stringify(at.struck.site)}`,
  );
  await away(page);
  await reachStop(page, 'fallen');
  {
    const fell = `Day 8, ${first.fell.minute.slice(-5)}. A palisade segment fell.`;
    const now = await counted(page);
    const sites = await page.getByRole('status', { name: PALISADE_LABEL }).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
    await session.screenshot(page, 'gates-14-fallen');
    session.check(
      `at ${first.fell.minute} the segment falls: the news says so, the Stockpiles panel counts one segment fewer, and it is a \`Palisade site\` again`,
      heard.has(fell) && now.segments === at.fallen.standing && at.fallen.standing === 31 && sites.join() === 'Palisade site',
      `${[...heard.keys()].join(' | ')}; Palisade segments ${now.segments}; labels ${sites.join(', ') || 'none'}`,
    );
  }
  await reachStop(page, 'rebuilding');
  const rebuilding = await click(page, aimOf(at.rebuilding, struck));
  await session.screenshot(page, 'gates-15-rebuilding');
  {
    const { logs, work, workTicks, builders } = at.rebuilding.site;
    session.check(
      `at ${at.rebuilding.minute}, by day, settlers build the fallen segment again: its site panel reads its 2 logs, its work and its builder`,
      rebuilding?.title === 'Palisade site' && rebuilding.rows.Logs === `${logs}/2` && rebuilding.rows.Work === `${Math.floor((work * 100) / workTicks)}%` && rebuilding.rows.Builders === String(builders) && builders === 1,
      `${text(rebuilding)}; src/sim: ${JSON.stringify(at.rebuilding.site)}`,
    );
  }
  await away(page);
  await reachStop(page, 'rebuilt');
  {
    const now = await counted(page);
    session.check(
      `at ${at.rebuilt.minute} it stands again: the Stockpiles panel counts ${at.rebuilt.standing} segments and no site is left`,
      now.segments === at.rebuilt.standing && at.rebuilt.standing === 32 && (await page.getByRole('status', { name: PALISADE_LABEL }).count()) === 0,
      `Palisade segments ${now.segments}`,
    );
  }

  await reachStop(page, 'opening');
  const closedDay = pale(await session.screenshot(page, 'gates-16-closed-by-day'), `closed at ${at.opening.minute}`);
  const morning = await click(page, aimOf(at.opening, GATE));
  const opened = (await press(page, 'Open the gate')) && (await panelAfter(page, 'Doors', 'Open'));
  await away(page);
  const openDay = pale(await session.screenshot(page, 'gates-17-open-by-day'), `open at ${at.opening.minute}`);
  session.check(
    `at ${at.opening.minute} the Open button opens the closed gate`,
    gateReads(morning, { gate: 'Yes', doors: 'Closed' }) && gateReads(opened, { gate: 'Yes', doors: 'Open' }),
    `${text(morning)} | ${text(opened)}`,
  );
  session.check(
    'by day a closed gate wears its pale bar across its stakes beside the lintel, and once open only the lintel, and a plain segment wears neither',
    closedDay.gate > openDay.gate && openDay.gate > 0 && closedDay.plain === 0 && openDay.plain === 0,
    `${closedDay.detail}; ${openDay.detail}`,
  );
  await reachStop(page, 'evening');
  const openNight = pale(await session.screenshot(page, 'gates-18-open-at-night'), `open at ${at.evening.minute}`);
  session.check(
    'at night the gate\'s marks read as by day: the closed gate of day 7 shows its bar and lintel, the open gate of day 8 its lintel alone, and a plain segment neither',
    closedNight.gate > openNight.gate && openNight.gate > 0 && closedNight.plain === 0 && openNight.plain === 0,
    `${closedNight.detail}; ${openNight.detail}`,
  );
  await reachStop(page, 'shut');
  await click(page, aimOf(at.shut, GATE));
  const shutAgain = (await press(page, 'Close the gate')) && (await panelAfter(page, 'Doors', 'Closing'));
  session.check(`at ${at.shut.minute}, with every settler in, the player closes the gate for the night`, gateReads(shutAgain, { gate: 'Yes', doors: 'Closing' }), text(shutAgain));
  await away(page);

  await reachStop(page, 'removal');
  const beside = await click(page, aimOf(at.removal, BESIDE_STRUCK));
  const removed = beside?.title === 'Palisade' && (await press(page, 'Remove the segment'));
  await away(page);
  session.check(
    `at ${at.removal.minute}, while the stray of day 8 strikes (${struck}), the Remove button of the segment (${BESIDE_STRUCK}) beside it takes that one down`,
    removed && (await counted(page)).segments === 31 && second.breaking[0].segment.join() === struck.join(),
    `${text(beside)}; Palisade segments ${(await counted(page)).segments}; src/sim: (${struck}) at ${at.removal.site.health} of 40`,
  );
  await reachStop(page, 'fetching');
  const fetching = await click(page, aimOf(at.fetching, 'Merek'));
  await reachStop(page, 'carrying');
  const carrying = await reads(page);
  await reachStop(page, 'repairing');
  const working = await reads(page);
  await session.screenshot(page, 'gates-19-repairing');
  session.check(
    `at dawn Merek, who has no job, repairs the damaged segment: at ${at.fetching.minute} his panel reads \`Walking to fetch a log to repair the palisade\`, at ${at.carrying.minute} \`Carrying a log to repair the palisade\`, and at ${at.repairing.minute} \`Repairing the palisade\``,
    settlerReads(fetching, 'Merek', 'Walking to fetch a log to repair the palisade') && settlerReads(carrying, 'Merek', 'Carrying a log to repair the palisade') && settlerReads(working, 'Merek', 'Repairing the palisade'),
    `${text(fetching)} | ${text(carrying)} | ${text(working)}`,
  );
  await away(page);
  const during = await click(page, aimOf(at.repairing, struck));
  await reachStop(page, 'repaired');
  const done = await reads(page);
  await session.screenshot(page, 'gates-20-repaired');
  session.check(
    `the repair takes its 50 ticks: the segment reads ${at.repairing.site.health} of 40 at ${at.repairing.minute}, and 40 of 40 at ${at.repaired.minute}`,
    during?.title === 'Palisade' && during.rows.Health === `${at.repairing.site.health} of 40` && at.repairing.site.health < 40 && done?.title === 'Palisade' && done.rows.Health === '40 of 40',
    `${text(during)} | ${text(done)}; src/sim: done at ${repair.repaired?.minute}`,
  );
  await away(page);

  await session.finishClips(play.context, page, [{ label: 'gates', spans: [[dayFrom, dayTo], [nightFrom, nightTo]], ...GATES_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

/**
 * The `squads` scenario plays `gates`' page, `?seed=7&food=1000` with no house, with `gates`' orders at 08:00 on day 1
 * and a spearmaker's hut east of the ring, and makes the gate of the segment the first stray strikes, (127, 131). It
 * turns the camera to look south over the camp. The player rings the bell at the alarm of day 7, closes the gate once
 * the levy stands at the camp, selects the levy's squad by one of its men, and right-clicks the tile just inside the
 * gate. The squad walks there and stands in a line, and the man behind the gate kills the stray with his spear across
 * it before it falls. On day 8 the player posts the squad at a section of
 * the palisade, at a corner of the ring, at a gap the Remove button opens, and on open ground beyond it.
 * `scripts/squads.ts` plays the same game in `src/sim` and gives every reading the scenario checks, the squads as the
 * worker's frame carries them, and the pixel where the game's picker takes each unit or segment a stop clicks.
 */
const SQUADS_SIM = join(ROOT, '.claude/skills/verify-survive-n-conquest/scripts/squads.ts');
/** The segment the first stray strikes on `gates`' page, made the gate here, and the tile just inside it. */
const SQUAD_GATE = [127, 131];
const INSIDE_GATE = [127, 130];
/**
 * The spearmaker's hut east of the ring, where it hides no line from `SQUAD_VIEW`. Inside the ring a hut beside the
 * palisade takes the segments next to it, and one clear of it stands before the gate's line from this camera.
 */
const SQUAD_HUT = [136, 127];
const SQUADS_ORDERS = [...GATES_ORDERS.slice(0, 3), { spearmaker: SQUAD_HUT }, ...GATES_ORDERS.slice(3)];
/** The squad's men in the order they join it. The first holds the tile behind the gate. */
const SQUAD_MEN = ['Merek', 'Ulvar', 'Jorrin', 'Dorran'];
const [GATE_MAN] = SQUAD_MEN;
/** The man the scenario clicks at night: at the camp, on his walk, and on his tile, where the camp's box hides the two men behind the gate from the picker. */
const SQUAD_MAN = 'Ulvar';
/**
 * The view that looks south over the camp at the gate, with the ring below the readiness reading and right of the
 * selection panel. From the south the gate's stakes and its box, which reaches 3 m over it, hide the tiles just inside
 * it, so the squares of the line and the men on it. The page reaches it from `PALISADE_VIEW` with a wheel, a right drag,
 * and the pan from `RING_VIEW`'s look-at point to this one's, which `squadPan` finds with `aim.ts`.
 */
const SQUAD_VIEW = { wheel: -1000, turn: { x: 660, y: 0 }, pan: { x: 17, y: 54 } };
/**
 * The segment of the south side the player takes down to open a gap. `SQUAD_VIEW` looks south, so the stakes of the
 * north side hide the tiles just inside it, and those of the west and east sides hide each other from the picker.
 */
const GAP_SEGMENT = [125, 131];
const SQUAD_LINES = {
  section: { tile: [124, 127], status: 'Posted at a section of the palisade.', post: 'A section of the palisade' },
  corner: { tile: [130, 130], status: 'Posted at a section of the palisade.', post: 'A section of the palisade' },
  gap: { tile: [125, 130], status: 'Posted at the gap.', post: 'A gap' },
  ground: { tile: [120, 128], status: 'Posted on open ground.', post: 'Open ground' },
};
const SQUADS_STOPS = {
  built: { day: 4, time: '16:00', gate: SQUAD_GATE, palisade: [...LAST_TILE, ...LAST_TILE], pick: [SQUAD_GATE] },
  ringed: { day: 4, time: '20:30' },
  alarm: { day: 7, time: '20:56', bell: true },
  armed: { day: 7, time: '22:50', close: SQUAD_GATE, pick: [SQUAD_GATE, ...SQUAD_MEN] },
  posting: { day: 7, time: '22:55', post: INSIDE_GATE, pick: SQUAD_MEN },
  walking: { day: 7, time: '23:04', pick: SQUAD_MEN },
  holding: { day: 7, time: '23:20', pick: SQUAD_MEN },
  night: { day: 8, time: '00:55' },
  struck: { day: 8, time: '01:20', pick: ['stray'] },
  killed: { day: 8, time: '01:45', pick: [SQUAD_GATE] },
  toSection: { day: 8, time: '06:00', post: SQUAD_LINES.section.tile, pick: SQUAD_MEN },
  atSection: { day: 8, time: '06:30', post: SQUAD_LINES.corner.tile, pick: SQUAD_MEN },
  atCorner: { day: 8, time: '07:00', remove: GAP_SEGMENT, post: SQUAD_LINES.gap.tile, pick: [GAP_SEGMENT, ...SQUAD_MEN] },
  atGap: { day: 8, time: '07:30', post: SQUAD_LINES.ground.tile, pick: SQUAD_MEN },
  atGround: { day: 8, time: '08:30' },
};
/** The squad's panel before and after a post, and its words while its men walk to their line and once they stand on it. */
const SQUAD_PANEL = { title: 'Levy, first squad', note: 'Right-click a tile to post it.', takeOff: 'Take the squad off its post', walking: 'Walking to its post', holding: 'Holding its post' };
/** Half the side of the box round a line tile's center whose pixels in the selection's accent a check counts: the tile's square lies about 9 pixels out at `SQUAD_VIEW`. */
const LINE_BOX = 14;
/** The clip keeps the clock, the selection panel, and the ring with the land south of it. */
const SQUADS_CLIP = { crop: { x: 0, y: 0, width: 800, height: 500 }, decimate: true, width: 560, colors: 48, frames: 70 };

/** The pixels of the left drag that moves the look-at point from `RING_VIEW`'s to `SQUAD_VIEW`'s, at `SQUAD_VIEW`'s wheel and turn: the difference of the pans `aim.ts` finds for the two. */
function squadPan() {
  const panTo = (target) => {
    const result = spawnSync('bun', [SOW_AIM, '7', JSON.stringify({ wheel: SQUAD_VIEW.wheel, turn: SQUAD_VIEW.turn, target }), '[]'], { cwd: ROOT, encoding: 'utf8' });
    const pan = /^pan (\{[^}]*\})/m.exec(result.stdout ?? '');
    if (result.status !== 0 || !pan) fail(`aim.ts failed: ${result.stderr}`);
    return JSON.parse(pan[1]);
  };
  const ring = panTo(RING_VIEW.target);
  return { x: SQUAD_VIEW.pan.x - ring.x, y: SQUAD_VIEW.pan.y - ring.y };
}

SCENARIOS.squads = async (session) => {
  const { text, click, reads } = selectionDriver(session);
  const { said } = siteDriver(session);
  const run = spawnSync('bun', [SQUADS_SIM, String(PALISADE_FOOD), JSON.stringify(SQUADS_ORDERS), JSON.stringify(Object.values(SQUADS_STOPS)), JSON.stringify(SQUAD_VIEW)], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) fail(`squads.ts failed: ${run.stderr}`);
  const sim = JSON.parse(run.stdout.split('\n')[0]);
  const at = Object.fromEntries(Object.keys(SQUADS_STOPS).map((name, index) => [name, sim.stops[index]]));
  const [chopNear, chopFar, pile, hut, ...lines] = sim.given;
  const [stray] = sim.strays;
  const squadOf = (stop) => stop.squads[0];
  const placesOf = (stop) => squadOf(stop)?.places ?? [];
  const lineOf = (stop) => placesOf(stop).filter(({ tile }) => tile).map(({ tile }) => tile);
  const holds = (stop) => placesOf(stop).length > 0 && placesOf(stop).every(({ tile, on }) => tile && on);
  const describeLine = (stop) => placesOf(stop).map(({ man, tile, on }) => `${man} ${tile ? `(${tile})` : 'no tile'}${on ? ' on it' : ''}`).join(', ');
  const person = (stop, name) => stop.settlers.find((settler) => settler.name === name);
  const aimOf = (stop, target) => stop.aims[String(target)];
  const merekBlows = stray?.blows?.[GATE_MAN] ?? [];
  const gateTile = () => at.posting.acts.post.squads[0].places.find(({ man }) => man === GATE_MAN)?.tile;

  session.check(
    `in src/sim the orders lay ${GATES_ORDERS.length - 3} lines of the ring, the hut on (${SQUAD_HUT}) stands with ${sim.hut?.workers?.join(', ')} its spearmaker, and holds ${at.alarm.spears} spears at the alarm`,
    lines.length === 4 && hut.outcome.ok && sim.hut?.workers?.length === 1 && at.alarm.spears >= 4,
    `the hut stands at ${sim.hut?.minute}, its spearmaker ${sim.hut?.workers?.join(', ')}; ${sim.spearsMade.length} spears made by ${sim.spearsMade.at(-1)?.minute}`,
  );
  session.check(
    `in src/sim the segment (${SQUAD_GATE}) is a gate at ${at.built.minute}, the drag across (${LAST_TILE}) closes the ring, ${at.ringed.standing} segments stand at ${at.ringed.minute}, and the gate the player closes at ${at.armed.minute} is closed at ${at.posting.minute}`,
    at.built.acts.gate?.state === 'Open' && at.built.acts.palisade?.tiles === 1 && at.ringed.standing === 32 && at.armed.acts.close?.state === 'Closing' && at.posting.gate?.state === 'Closed',
    `gate ${JSON.stringify(at.built.acts.gate)}; drag ${JSON.stringify(at.built.acts.palisade)}; ${at.ringed.standing} segments; at ${at.armed.minute} the close leaves it ${at.armed.acts.close?.state}, at ${at.posting.minute} ${at.posting.gate?.state}`,
  );
  const bell = sim.bells[0];
  session.check(
    `in src/sim the stray of day 7 is out at 19:12, the alarm sounds from the south west at ${stray?.alarm?.minute}, and the bell at ${at.alarm.minute} calls ${bell?.men} men into one squad, the levy's first`,
    stray?.out.minute === 'day 7 19:12' && stray.alarm?.side === 'south west' && bell?.men === 4 && bell.squads.length === 1 && bell.squads[0].number === 1 && bell.squads[0].places.length === 4,
    `out on (${stray?.tile}) at ${stray?.out.minute}, alarm ${JSON.stringify(stray?.alarm)}; ${JSON.stringify(bell?.squads)}`,
  );
  session.check(
    `in src/sim every man of the squad holds a spear and stands at the camp at ${at.armed.minute}, and the post at (${INSIDE_GATE}) lays a line of ${lineOf(at.walking).length} tiles inside the gate, ${GATE_MAN}'s just behind it`,
    placesOf(at.armed).map(({ man }) => man).join() === SQUAD_MEN.join() && placesOf(at.armed).every(({ man }) => person(at.armed, man)?.spear && person(at.armed, man)?.state === 'Standing') && at.posting.acts.post?.post === 1 && lineOf(at.walking).length === 4 && lineOf(at.walking).every(([, y]) => y === INSIDE_GATE[1]) && gateTile()?.join() === INSIDE_GATE.join(),
    `${describeLine(at.walking)}; spears ${placesOf(at.armed).map(({ man }) => `${man} ${person(at.armed, man)?.spear}`).join(', ')}`,
  );
  session.check(
    `in src/sim the stray strikes the gate from ${stray?.breaking?.minute}, ${GATE_MAN}'s spear reaches it across the gate from his tile, and it dies at night ${stray?.gone ? stray.gone.tick - stray.breaking.tick : '?'} ticks after its first blow, with the gate standing at ${at.killed.gate?.health} of 40`,
    stray?.breaking?.segment.join() === SQUAD_GATE.join() && !stray.fell && stray.gone?.atNight && stray.gone.health === 0 && merekBlows.length > 0 && merekBlows.every(({ x, y }) => Math.floor(x) === INSIDE_GATE[0] && Math.floor(y) === INSIDE_GATE[1]) &&
      at.killed.gate?.state === 'Closed' && at.killed.gate.health < 40 && sim.deaths.length === 0 && sim.fallen === 0,
    `breaks (${stray?.breaking?.segment}) from ${stray?.breaking?.minute}; ${GATE_MAN} strikes ${merekBlows.length} times, ${merekBlows.map(({ minute }) => minute.slice(-5)).join(', ')}; gone ${JSON.stringify(stray?.gone)}; strikers ${Object.keys(stray?.blows ?? {}).join(', ')}; deaths ${sim.deaths.length}, segments fallen ${sim.fallen}`,
  );

  const counted = async (page) => {
    const text = (await page.getByRole('status', { name: 'Stockpiles' }).textContent()) ?? '';
    return { segments: Number(/Palisade segments(\d+)/.exec(text)?.[1] ?? NaN), gates: Number(/Gates(\d+)/.exec(text)?.[1] ?? 0), spears: Number(/Spears in huts(\d+)/.exec(text)?.[1] ?? NaN) };
  };
  const heard = new Map();
  const keepNews = async (page) => {
    const log = page.getByRole('log', { name: 'Settlement news' });
    const news = (await log.count()) > 0 ? await log.locator('p').allTextContents() : [];
    for (const line of news) if (!heard.has(line)) heard.set(line, clockText(await session.gameMinutes(page)));
  };
  const reachStop = async (page, name, options) => {
    await session.reach(page, SQUADS_STOPS[name], options);
    await session.still(page);
    await keepNews(page);
  };
  const away = async (page) => {
    await page.keyboard.press('Escape');
    await page.mouse.move(CLIP.width - 5, CLIP.height - 5);
    await session.still(page);
  };
  const press = async (page, name) => {
    const button = page.getByRole('button', { name });
    const shown = await button.isVisible();
    if (shown) await button.click();
    await session.settle(page);
    return shown;
  };
  /** Reads the panel until it shows `wanted` in its row, or 10 s pass: a press answers with the worker's next frame. */
  const panelAfter = async (page, row, wanted) => {
    const deadline = Date.now() + 10_000;
    let read = await reads(page);
    while (read?.rows[row] !== wanted && Date.now() < deadline) {
      await page.waitForTimeout(100);
      read = await reads(page);
    }
    return read;
  };
  const buttons = async (page) => (await page.getByRole('region', { name: 'Selection' }).getByRole('button').evaluateAll((nodes) => nodes.filter((node) => !node.closest('[hidden]')).map((node) => node.getAttribute('aria-label') ?? node.textContent.trim())));
  const squadReads = (read, rows) => read?.title === SQUAD_PANEL.title && read.note === SQUAD_PANEL.note && Object.entries(rows).every(([row, value]) => read.rows[row] === value);
  const postAt = async (page, tile) => {
    const [spot] = aimSeven(SQUAD_VIEW, [tile], true);
    await page.mouse.click(spot.x, spot.y, { button: 'right' });
    await session.still(page);
  };
  /** Counts the pixels in the selection's accent round the center of each tile, from one paused screenshot. */
  const accentOn = (png, tiles) => {
    const pixels = ffmpeg(['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    return aimSeven(SQUAD_VIEW, tiles).map(({ x, y }) => {
      let count = 0;
      for (let dy = -LINE_BOX; dy <= LINE_BOX; dy++) {
        for (let dx = -LINE_BOX; dx <= LINE_BOX; dx++) {
          const i = ((y + dy) * CLIP.width + x + dx) * 3;
          if (MARK_ACCENT([pixels[i], pixels[i + 1], pixels[i + 2]])) count++;
        }
      }
      return count;
    });
  };
  /** A click on the first of the squad's men the picker takes at the stop, and the man, or nothing when it takes none. */
  const clickMan = async (stop, man = SQUAD_MEN.find((name) => aimOf(stop, name))) => (man && aimOf(stop, man) ? { man, read: await click(page, aimOf(stop, man)) } : { man, read: null });
  /** Selects the squad by a click on one of its men, and a second when the first opened his own panel, as it does once the squad was picked by him. */
  const selectSquad = async (stop) => {
    let { man, read } = await clickMan(stop);
    if (man && read?.title === man) read = (await clickMan(stop, man)).read;
    return { man, read };
  };
  /** Screenshots the line with its squad selected and again with nothing selected, and checks the gold square on each of its tiles. */
  const lineMarks = async (page, stop, label, where) => {
    const tiles = lineOf(stop);
    const marked = accentOn(await session.screenshot(page, label), tiles);
    await away(page);
    const bare = accentOn(await session.screenshot(page, `${label}-unselected`), tiles);
    session.check(
      `${where} a gold square marks each of the ${tiles.length} tiles of the line while the squad is selected, and none once it is not`,
      tiles.length === 4 && marked.every((count) => count > 0) && bare.every((count) => count === 0),
      tiles.map((tile, index) => `(${tile}) ${marked[index]} then ${bare[index]}`).join('; '),
    );
  };
  /** Reads the squad's panel at a stop where its men stand on their line, against the line src/sim lays and the frame carries. */
  const lineHeld = async (page, stop, post, where) => {
    const read = await reads(page);
    session.check(
      `${where} the squad's panel reads Post \`${post}\` and Doing \`${SQUAD_PANEL.holding}\`, and in src/sim each man stands on his tile of the frame's \`squadTiles\``,
      squadReads(read, { Men: '4', Post: post, Doing: SQUAD_PANEL.holding }) && holds(stop) && (await buttons(page)).includes(SQUAD_PANEL.takeOff),
      `${text(read)}; src/sim: ${describeLine(stop)}`,
    );
  };

  const play = await session.open(CLIP, { record: true, search: PALISADE_SEARCH, clock: 'paused' });
  const { page } = play;
  await takeForageView(session, page, PALISADE_VIEW);
  const aim = (tiles) => aimSeven(PALISADE_VIEW, tiles, true);
  const given = [];
  for (const [index, { order }] of [chopNear, chopFar].entries()) {
    const [from, to] = aim([order.chop.slice(0, 2), order.chop.slice(2)]);
    if (index === 0) await page.keyboard.press('KeyC');
    await session.drag(page, from, to);
    given.push([await said(page, `${sim.given[index].outcome.tiles} trees marked for felling.`), `${sim.given[index].outcome.tiles} trees marked for felling.`]);
  }
  await page.keyboard.press('Escape');
  {
    const [from, to] = aim([pile.order.stockpile.slice(0, 2), pile.order.stockpile.slice(2)]);
    await page.keyboard.press('KeyP');
    await session.drag(page, from, to);
    given.push([await said(page, `${pile.outcome.tiles} tiles join the stockpile zone.`), `${pile.outcome.tiles} tiles join the stockpile zone.`]);
    await page.keyboard.press('Escape');
  }
  {
    const [spot] = aim([SQUAD_HUT]);
    await page.keyboard.press('KeyJ');
    await page.mouse.move(spot.x, spot.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.up();
    given.push([await said(page, "Spearmaker's hut site placed."), "Spearmaker's hut site placed."]);
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('KeyN');
  for (const { order, outcome } of lines) {
    const [x0, y0, x1, y1] = order.palisade;
    const [from, to] = aim([[x0, y0], [x1, y1]]);
    await session.drag(page, from, to);
    const done = `${segmentWords(outcome.tiles)} placed.${tookNoneWords(outcome.refused, true)}`;
    given.push([await said(page, done), done]);
  }
  session.check(
    "at 08:00 on day 1 two Chop drags, a Stockpile drag, the spearmaker's hut and four Palisade drags round the camp give the orders src/sim gives, as their status lines say",
    given.length === 8 && given.every(([line, wanted]) => line === wanted),
    given.map(([line, wanted]) => `"${line}"${line === wanted ? '' : `, wanted "${wanted}"`}`).join('; '),
  );
  await away(page);
  await page.mouse.move(CLIP.width / 2, CLIP.height / 2);
  await page.mouse.wheel(0, SQUAD_VIEW.wheel - PALISADE_VIEW.wheel);
  await away(page);
  for (const [move, button] of [[SQUAD_VIEW.turn, 'right'], [squadPan(), 'left']]) {
    const from = { x: (CLIP.width - move.x) / 2, y: (CLIP.height - move.y) / 2 };
    await session.drag(page, from, { x: from.x + move.x, y: from.y + move.y }, button);
    await away(page);
  }

  await reachStop(page, 'built');
  const segment = await click(page, aimOf(at.built, SQUAD_GATE));
  const made = segment?.title === 'Palisade' && (await press(page, 'Make a gate')) && (await panelAfter(page, 'Gate', 'Yes'));
  await away(page);
  const [l0] = aimSeven(SQUAD_VIEW, [LAST_TILE], true);
  await page.keyboard.press('KeyN');
  await page.mouse.move(l0.x, l0.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(l0.x + 1, l0.y, { steps: 2 });
  await page.mouse.up();
  const closedRing = await said(page, '1 palisade segment placed.');
  await away(page);
  session.check(
    `at ${at.built.minute} the Make button makes the segment (${SQUAD_GATE}) the stray goes for a gate, and a drag across (${LAST_TILE}) closes the ring`,
    made?.rows?.Gate === 'Yes' && made.rows.Doors === 'Open' && closedRing === '1 palisade segment placed.',
    `${text(made || segment)}; "${closedRing}"`,
  );
  await reachStop(page, 'ringed');
  {
    const now = await counted(page);
    session.check(`at ${at.ringed.minute} the Stockpiles panel counts the ${at.ringed.standing} segments of the closed ring and 1 gate`, now.segments === at.ringed.standing && now.gates === 1, `Palisade segments ${now.segments}, Gates ${now.gates}`);
  }

  await reachStop(page, 'alarm');
  const alarm = `Day 7, ${stray.alarm.minute.slice(-5)}. A shambler comes from the ${stray.alarm.side}.`;
  const spears = (await counted(page)).spears;
  session.check(
    `at ${at.alarm.minute} the news says that a shambler comes from the ${stray.alarm.side}, and the Stockpiles panel counts the ${at.alarm.spears} spears in the hut`,
    heard.has(alarm) && spears === at.alarm.spears,
    `${[...heard.keys()].join(' | ') || 'no lines'}; wanted ${alarm}; Spears in huts ${spears}`,
  );
  await page.keyboard.press('KeyV');
  await page.getByRole('button', { name: 'Dismiss the levy', exact: true }).waitFor({ timeout: 15_000 }).catch(() => {});
  await session.still(page);
  await keepNews(page);
  const called = `The bell rang, ${bell.men} men called to the camp.`;
  session.check(`V rings the bell: the news reads "${called}"`, [...heard.keys()].some((line) => line.endsWith(` ${called}`)), [...heard.keys()].join(' | ') || 'no lines');

  await reachStop(page, 'armed');
  {
    const gate = await click(page, aimOf(at.armed, SQUAD_GATE));
    const closing = gate?.title === 'Palisade' && (await press(page, 'Close the gate')) && (await panelAfter(page, 'Doors', 'Closing'));
    await away(page);
    session.check(
      `at ${at.armed.minute}, with the levy back at the camp with its spears, the player closes the gate: Doors \`Closing\``,
      closing?.rows?.Doors === 'Closing',
      text(closing || gate),
    );
  }
  const squad = await click(page, aimOf(at.armed, SQUAD_MAN));
  const beforeButtons = await buttons(page);
  await session.screenshot(page, 'squads-1-squad-panel');
  session.check(
    `at ${at.armed.minute} a click on ${SQUAD_MAN}, a levied man, selects his squad: its panel reads \`${SQUAD_PANEL.title}\`, 4 men, 4 of 4 spears, none wounded, no post, standing at the camp, with no \`Take off\` button`,
    squadReads(squad, { Men: '4', Spears: '4 of 4', Wounded: '0', Post: 'None, at the camp', Doing: 'Standing at the camp' }) && !beforeButtons.includes(SQUAD_PANEL.takeOff),
    `${text(squad)}; buttons ${beforeButtons.join(', ') || 'none'}`,
  );
  const man = await click(page, aimOf(at.armed, SQUAD_MAN));
  session.check(
    `a second click on ${SQUAD_MAN} opens his own panel: levied, standing at the camp, carrying a spear`,
    settlerPanel(man) && man.title === SQUAD_MAN && man.rows.Doing === 'Levied, standing at the camp' && man.rows.Carries === 'A spear',
    text(man),
  );
  const again = await click(page, aimOf(at.armed, SQUAD_MAN));
  await reachStop(page, 'posting');
  const clipFrom = play.since();
  await postAt(page, INSIDE_GATE);
  const postedLine = await said(page, 'Posted at the gate.');
  const posted = await panelAfter(page, 'Post', 'A gate');
  const postedButtons = await buttons(page);
  await session.screenshot(page, 'squads-2-posted-at-the-gate');
  session.check(
    `a third click selects the squad again, and at ${at.posting.minute}, with the gate closed, a right-click on (${INSIDE_GATE}), just inside it, posts the squad there: the status line reads "Posted at the gate.", and its panel Post \`A gate\` with \`Take off\` and \`${SQUAD_PANEL.walking}\``,
    squadReads(again, {}) && postedLine === 'Posted at the gate.' && squadReads(posted, { Post: 'A gate', Doing: SQUAD_PANEL.walking }) && postedButtons.includes(SQUAD_PANEL.takeOff),
    `"${postedLine}"; ${text(posted)}; buttons ${postedButtons.join(', ')}`,
  );

  await reachStop(page, 'walking', { speed: '1' });
  const walking = await click(page, aimOf(at.walking, SQUAD_MAN));
  await session.screenshot(page, 'squads-3-man-panel');
  session.check(
    `at ${at.walking.minute} a click on ${SQUAD_MAN} with his squad selected opens his panel: \`Levied, walking to his post\``,
    settlerPanel(walking) && walking.title === SQUAD_MAN && walking.rows.Doing === 'Levied, walking to his post' && person(at.walking, SQUAD_MAN)?.state === 'Posting',
    `${text(walking)}; src/sim ${person(at.walking, SQUAD_MAN)?.state}`,
  );
  await click(page, aimOf(at.walking, SQUAD_MAN));
  await reachStop(page, 'holding', { speed: '1' });
  const clipWalked = play.since();
  await lineHeld(page, at.holding, 'A gate', `at ${at.holding.minute}`);
  const ownTile = placesOf(at.holding).find(({ man }) => man === SQUAD_MAN)?.tile;
  const holding = await click(page, aimOf(at.holding, SQUAD_MAN));
  session.check(
    `at ${at.holding.minute} ${SQUAD_MAN}'s panel reads \`Levied, holding his post\`, on his tile (${ownTile}) of the line, and ${GATE_MAN} stands on (${INSIDE_GATE}) behind the gate`,
    settlerPanel(holding) && holding.title === SQUAD_MAN && holding.rows.Doing === 'Levied, holding his post' && person(at.holding, SQUAD_MAN)?.tile.join() === ownTile?.join() && person(at.holding, GATE_MAN)?.tile.join() === INSIDE_GATE.join(),
    `${text(holding)}; src/sim ${SQUAD_MAN} on (${person(at.holding, SQUAD_MAN)?.tile}), ${GATE_MAN} on (${person(at.holding, GATE_MAN)?.tile})`,
  );
  await session.screenshot(page, 'squads-4-man-holding');
  await click(page, aimOf(at.holding, SQUAD_MAN));
  await lineMarks(page, at.holding, 'squads-5-line-at-the-gate', `at ${at.holding.minute}, at night,`);

  await reachStop(page, 'night');
  const strikeFrom = play.since();
  await reachStop(page, 'struck', { speed: '1' });
  const striking = await click(page, aimOf(at.struck, 'stray'));
  await session.screenshot(page, 'squads-6-strikes-the-gate');
  session.check(
    `at ${at.struck.minute} the stray strikes the closed gate, its panel reads \`Breaking the palisade\`, and ${GATE_MAN} holds his tile behind it`,
    striking?.title === 'Shambler' && striking.rows.Doing === 'Breaking the palisade' && at.struck.strays[0]?.state === 'Breaking' && person(at.struck, GATE_MAN)?.tile.join() === INSIDE_GATE.join(),
    `${text(striking)}; src/sim: ${JSON.stringify(at.struck.strays)}; ${GATE_MAN} on (${person(at.struck, GATE_MAN)?.tile})`,
  );
  await reachStop(page, 'killed', { speed: '1' });
  const strikeTo = play.since();
  {
    const closed = await reads(page);
    const now = await counted(page);
    const fell = [...heard.keys()].filter((line) => / A palisade segment fell\.$| killed by a shambler\.$/.test(line));
    const gate = await click(page, aimOf(at.killed, SQUAD_GATE));
    await session.screenshot(page, 'squads-7-gate-stands');
    session.check(
      `at ${at.killed.minute} the stray is dead before the gate falls: its panel closed, no news of a fallen segment or a death, ${now.segments} segments, and the gate's panel reads it standing and closed at ${at.killed.gate.health} of 40`,
      closed === null && at.killed.strays.length === 0 && fell.length === 0 && now.segments === 32 && gate?.title === 'Palisade' && gate.rows.Gate === 'Yes' && gate.rows.Doors === 'Closed' && gate.rows.Health === `${at.killed.gate.health} of 40`,
      `panel ${text(closed)}; news ${[...heard.keys()].join(' | ')}; Palisade segments ${now.segments}; ${text(gate)}`,
    );
  }
  await away(page);

  /** Selects the squad by its man, right-clicks the line's tile, and waits for the status line and the walk. */
  const postLine = async (stop, { tile, status }) => {
    const { man, read } = await selectSquad(stop);
    await postAt(page, tile);
    const line = await said(page, status);
    const after = await panelAfter(page, 'Doing', SQUAD_PANEL.walking);
    return { man, selected: squadReads(read, {}), line, after };
  };
  await reachStop(page, 'toSection');
  const toSection = await postLine(at.toSection, SQUAD_LINES.section);
  await reachStop(page, 'atSection');
  await lineHeld(page, at.atSection, SQUAD_LINES.section.post, `at ${at.atSection.minute}, at a section of the west side,`);
  await lineMarks(page, at.atSection, 'squads-8-line-at-a-section', `at ${at.atSection.minute}`);
  const toCorner = await postLine(at.atSection, SQUAD_LINES.corner);
  await reachStop(page, 'atCorner');
  await lineHeld(page, at.atCorner, SQUAD_LINES.corner.post, `at ${at.atCorner.minute}, at the ring's south east corner,`);
  await lineMarks(page, at.atCorner, 'squads-9-line-at-a-corner', `at ${at.atCorner.minute}`);
  const gapSegment = await click(page, aimOf(at.atCorner, GAP_SEGMENT));
  const removed = gapSegment?.title === 'Palisade' && (await press(page, 'Remove the segment'));
  await away(page);
  const toGap = await postLine(at.atCorner, SQUAD_LINES.gap);
  await reachStop(page, 'atGap');
  await lineHeld(page, at.atGap, SQUAD_LINES.gap.post, `at ${at.atGap.minute}, at the gap,`);
  await lineMarks(page, at.atGap, 'squads-10-line-at-a-gap', `at ${at.atGap.minute}`);
  const toGround = await postLine(at.atGap, SQUAD_LINES.ground);
  await reachStop(page, 'atGround');
  await lineHeld(page, at.atGround, SQUAD_LINES.ground.post, `at ${at.atGround.minute}, on open ground west of the ring,`);
  await lineMarks(page, at.atGround, 'squads-11-line-on-open-ground', `at ${at.atGround.minute}`);
  const corner = lineOf(at.atCorner);
  session.check(
    'on day 8 a click on one of its men selects the squad, each right-click posts it as its status line says, and src/sim lays the lines: along the west side, round the south east corner, through the gap the Remove button opens, and across the way west on open ground outside the ring',
    [toSection, toCorner, toGap, toGround].every(({ selected, after }) => selected && after?.rows?.Doing === SQUAD_PANEL.walking) &&
      [[toSection, 'section'], [toCorner, 'corner'], [toGap, 'gap'], [toGround, 'ground']].every(([{ line }, name]) => line === SQUAD_LINES[name].status) &&
      lineOf(at.atSection).every(([x]) => x === 124) && corner.some(([x, y]) => x === 130 && y < 130) && corner.some(([x, y]) => y === 130 && x < 130) && removed &&
      lineOf(at.atGap).some((tile) => tile.join() === GAP_SEGMENT.join()) && lineOf(at.atGround).every(([x]) => x === SQUAD_LINES.ground.tile[0]),
    [['section', toSection, at.atSection], ['corner', toCorner, at.atCorner], ['gap', toGap, at.atGap], ['ground', toGround, at.atGround]].map(([name, { man, line, after }, stop]) => `${name}: by ${man}, "${line}", ${after?.rows?.Doing}; ${describeLine(stop)}`).join(' | ') + `; removed (${GAP_SEGMENT}) ${removed}`,
  );

  await session.finishClips(play.context, page, [{ label: 'squads', spans: [[clipFrom, clipWalked], [strikeFrom, strikeTo]], ...SQUADS_CLIP }]);
  session.check('no page errors', play.errors.length === 0, play.errors.join(' | ') || 'none');
};

const SWEEP = Object.keys(SCENARIOS).filter((name) => !SCENARIOS[name].gpu);
const GPU_ONLY = Object.keys(SCENARIOS).filter((name) => SCENARIOS[name].gpu);

function scenarioNamed(name) {
  const scenario = SCENARIOS[name];
  if (!scenario) fail(`unknown scenario "${name}"; a sweep drives ${SWEEP.join(', ')}, and ${GPU_ONLY.join(', ')} runs by name on a machine with a GPU`);
  return scenario;
}

async function drive(name) {
  const scenario = scenarioNamed(name);
  const instance = readInstance();
  if (!instance || !(await servesThisBuild(instance.url))) fail('no instance serves this build; run launch first');
  const gpu = scenario.gpu ? await launchGpuBrowser() : null;
  if (gpu?.missing) {
    console.log(`${name}: did not run, and counts no failure. It needs a GPU and Playwright's own Chromium, as on the owner's Mac, and here ${gpu.missing}.`);
    return true;
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  const dir = join(EVIDENCE_ROOT, `${stamp}-${name}`);
  mkdirSync(dir, { recursive: true });
  const evidence = { scenario: name, url: instance.url, revision: instance.revision, browser: null, checks: [], files: [] };
  try {
    const { browser, renderer } = gpu ?? { browser: await launchBrowser() };
    evidence.browser = renderer ? `${browser.version()} on ${renderer}` : browser.version();
    try {
      await scenario(createSession(browser, instance, dir, evidence, Boolean(scenario.gpu)));
    } finally {
      await browser.close();
    }
  } catch (error) {
    evidence.checks.push({ name: 'scenario ran to the end', ok: false, detail: error.message.split('\n')[0] });
  }
  writeFileSync(join(dir, 'result.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  const passed = printChecks(evidence.checks);
  console.log(`${name}: ${evidence.checks.filter((check) => check.ok).length} of ${evidence.checks.length} checks passed`);
  console.log(`evidence: ${dir}`);
  return passed;
}

async function run(name, port) {
  scenarioNamed(name);
  await launch(port);
  try {
    return (await doctor()) && (await drive(name));
  } finally {
    await stop();
  }
}

const args = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string', default: '4173' } },
});
const [command, scenario] = args.positionals;
const port = Number(args.values.port);
const COMMANDS = {
  run: () => run(scenario, port),
  launch: () => launch(port).then(() => true),
  doctor,
  drive: () => drive(scenario),
  stop: () => stop().then(() => true),
  list: () => {
    console.log(SWEEP.join('\n'));
    return true;
  },
};

try {
  if (!COMMANDS[command]) fail(`usage: verify.mjs <${Object.keys(COMMANDS).join('|')}> [scenario] [--port N]`);
  assertRepoRoot();
  if (!(await COMMANDS[command]())) process.exitCode = 1;
} catch (error) {
  if (!(error instanceof VerifyError)) throw error;
  console.error(`verify: ${error.message}`);
  process.exitCode = 1;
}
