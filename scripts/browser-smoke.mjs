// End-to-end browser smoke test for the Voxel Tunnel Studio.
//
// Usage:
//   1. npm run build && npm run preview   (serves http://127.0.0.1:8080)
//   2. npm i -D playwright && npx playwright install chromium
//   3. node scripts/browser-smoke.mjs
//
// In this offline workspace Playwright was installed into /tmp/pwtest; the
// script falls back to that path. It drives the real built app: WebGL boot,
// canvas click add, undo/redo, section raster, IndexedDB persistence across
// reload, and the in-app 128 benchmark run. Screenshots land in verification/.

import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const shotDir = join(root, 'verification');
mkdirSync(shotDir, { recursive: true });

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  ({ chromium } = await import('/tmp/pwtest/node_modules/playwright/index.mjs'));
}

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8080';
const errors = [];
const consoleErrors = [];
const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) process.exitCode = 1;
}

// Screenshots are artifacts, not assertions: generous timeout, never fatal.
async function shot(name) {
  try {
    await page.screenshot({ path: join(shotDir, name), timeout: 90000 });
  } catch (e) {
    console.log(`WARN  screenshot ${name} failed: ${String(e).slice(0, 120)}`);
  }
}

// Discover a usable Chromium: prefer headless shells (fewer system deps),
// then full chrome builds, then the bundled default.
function findExecutable() {
  const shells = ['/tmp/chs/chrome-linux/headless_shell'];
  const full = [];
  const cache = '/home/node/.cache/ms-playwright';
  try {
    for (const dir of readdirSync(cache)) {
      shells.push(join(cache, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
      shells.push(join(cache, dir, 'chrome-headless-shell-linux64', 'headless_shell'));
      full.push(join(cache, dir, 'chrome-linux', 'chrome'));
      full.push(join(cache, dir, 'chrome-linux64', 'chrome'));
    }
  } catch {
    /* cache absent */
  }
  return [...shells, ...full].find((p) => existsSync(p));
}
const executablePath = findExecutable();
// Locally extracted Chromium runtime libraries (no root in this container).
const LOCAL_LIBS = '/tmp/chromium-libs/usr/lib/x86_64-linux-gnu';
const launchEnv = existsSync(LOCAL_LIBS)
  ? { ...process.env, LD_LIBRARY_PATH: `${LOCAL_LIBS}:${process.env.LD_LIBRARY_PATH ?? ''}` }
  : process.env;
const browser = await chromium.launch({
  headless: true,
  executablePath,
  env: launchEnv,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-dev-shm-usage', '--disable-background-networking'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') {
    const text = m.text();
    if (/favicon|Failed to load resource.*404/.test(text)) return;
    consoleErrors.push(text);
  }
});

try {
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('.viewport-canvas', { timeout: 10000 });
  await page.waitForTimeout(1200); // let the first frames render

  const title = await page.textContent('.brand-title');
  check('app shell renders', title?.includes('体素隧道工坊'), title ?? '');

  const glVersion = await page.evaluate(() => {
    const c = document.querySelector('.viewport-canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    return gl ? gl.getParameter(gl.VERSION) : null;
  });
  check('WebGL context active', typeof glVersion === 'string' && /WebGL/.test(glVersion ?? ''), glVersion ?? 'null');

  await shot('01-initial-tunnel.png');

  // ---- click the centre of the 3D view: default tool is addCell ----
  const canvas = page.locator('.viewport-canvas').first();
  const box = await canvas.boundingBox();
  check('canvas has layout size', !!box && box.width > 400 && box.height > 400, JSON.stringify(box));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(500);

  const hudText = await page.locator('.viewport-hud').textContent();
  check('click produces pick HUD', /格 \([-\d, ]+\)/.test(hudText ?? ''), hudText?.replace(/\s+/g, ' ').slice(0, 160));

  const historyTab = page.locator('.right-tabs .rtab').nth(1);
  await historyTab.click();
  await page.waitForTimeout(200);
  const historyItems = page.locator('.history-item');
  const histCount = await historyItems.count();
  check('one atomic add entry in history', histCount === 1, `items=${histCount}`);
  const firstLabel = await page.locator('.history-item .history-label').first().textContent();
  check('entry is 单格添加', (firstLabel ?? '').includes('单格添加'), firstLabel ?? '');
  await shot('02-history-add.png');

  // ---- undo / redo restores materials and selection ----
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  check('Ctrl+Z empties past history', (await page.locator('.history-item').count()) === 0);
  const undoDisabled = await page.locator('.history-actions .action-btn').first().isDisabled();
  check('undo button disabled at bottom', undoDisabled);
  await page.keyboard.press('Control+Shift+Z');
  await page.waitForTimeout(300);
  check('Ctrl+Shift+Z restores entry', (await page.locator('.history-item').count()) === 1);

  // ---- section canvas shows real materials ----
  await page.locator('.right-tabs .rtab').nth(0).click();
  await page.waitForTimeout(800);
  const section = await page.evaluate(() => {
    const c = document.querySelector('.section-canvas');
    if (!c) return null;
    const ctx = c.getContext('2d');
    if (!ctx) return { error: 'no 2d ctx' };
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let colored = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 40 || data[i + 1] > 50 || data[i + 2] > 70) colored++;
    }
    return { w: c.width, h: c.height, colored };
  });
  check('section raster has real material pixels', !!section && section.colored > 2000, JSON.stringify(section));
  await shot('03-section.png');

  // Hover the section and read the coordinate readout.
  const secBox = await page.locator('.section-canvas').boundingBox();
  if (secBox) {
    await page.mouse.move(secBox.x + secBox.width * 0.5, secBox.y + secBox.height * 0.5);
    await page.waitForTimeout(200);
    const readout = await page.locator('.section-readout').textContent();
    check('section hover readout shows coordinate/material', /\(-?\d+, -?\d+, -?\d+\)/.test(readout ?? ''), readout ?? '');
  }

  // ---- IndexedDB persisted the edited project ----
  await page.waitForTimeout(900); // debounced autosave (450ms)
  const idb = await page.evaluate(async () => {
    const last = localStorage.getItem('voxel-tunnel-studio:lastOpenId');
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('voxel-tunnel-studio-db');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const docs = await new Promise((resolve, reject) => {
      const t = db.transaction('projects', 'readonly');
      const rq = t.objectStore('projects').getAll();
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
    const cur = docs.find((d) => d.id === last);
    return {
      last,
      docCount: docs.length,
      name: cur?.name,
      size: cur?.domain?.size,
      checksum: cur?.checksum,
      materials: cur?.materials?.length,
      hasRoot: !!cur?.volume?.root,
    };
  });
  check('IndexedDB has the current project', !!idb.last && idb.docCount >= 1 && idb.size === 128 && idb.materials === 12, JSON.stringify(idb));
  check('persisted doc carries checksum + octree root', typeof idb.checksum === 'number' && idb.hasRoot, `checksum=${idb.checksum}`);

  // ---- reload: refresh recovery, then verify occupied count = sample + 1 ----
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.viewport-canvas', { timeout: 10000 });
  await page.waitForTimeout(1200);
  const restoredName = await page.locator('.statusbar .name-chip').textContent();
  check('reload restores tunnel project', (restoredName ?? '').includes('隧道示范'), restoredName ?? '');

  await page.locator('.right-tabs .rtab').nth(2).click(); // 结构/代价
  await page.waitForTimeout(300);
  const occupiedText = await page
    .locator('.stat-item', { hasText: '占用格（非空）' })
    .locator('.stat-value')
    .textContent();
  check(
    'reopened volume cell count matches sample+one add (360486)',
    occupiedText?.replace(/[,\s]/g, '') === '360486',
    occupiedText ?? '',
  );
  await shot('04-reloaded-stats.png');

  // ---- in-app 128 benchmark ----
  await page.locator('.right-tabs .rtab').nth(0).click();
  const sampleMenu = page.locator('.top-actions .menu').nth(1);
  await sampleMenu.locator('.top-btn').click();
  await page.waitForTimeout(150);
  await page.locator('.menu-item', { hasText: '性能基准' }).click();
  await page.waitForSelector('.bench-report', { timeout: 120000 });
  await page.waitForTimeout(500);
  const reportText = await page.locator('.bench-report').textContent();
  check('benchmark report rendered', (reportText ?? '').includes('128') && (reportText ?? '').includes('checksum'), (reportText ?? '').slice(0, 120));
  check('benchmark includes box phase faces 24576', (reportText ?? '').includes('faces=24576'));
  check('benchmark records boundary stroke OOB', /oob=[1-9]/.test(reportText ?? ''));
  await shot('05-benchmark.png');
  await page.locator('.modal-close').first().click();
  await page.waitForTimeout(300);

  // ---- project manager opens against IndexedDB ----
  await page.getByRole('button', { name: '工程库' }).click();
  await page.waitForTimeout(600);
  const projectItems = await page.locator('.project-item').count();
  check('project library lists IndexedDB projects', projectItems >= 2, `items=${projectItems}`);
  await page.locator('.modal-close').first().click();
  await page.waitForTimeout(300);

  // ================================================================
  // surface-mesh delivery centre: export pair -> re-import -> verify
  // ================================================================
  await page.getByRole('button', { name: '网格交付' }).click();
  await page.waitForSelector('.deliver-export', { timeout: 10000 });
  await page.waitForTimeout(800);

  // Export tab shows real stats for the live (benchmark) volume.
  const exportStats = await page.locator('.deliver-export').textContent();
  check('export tab shows unit-face count', /单位露面/.test(exportStats ?? '') && /交付面片/.test(exportStats ?? ''));
  check('export tab lists topological properties', /非流形边/.test(exportStats ?? '') && /连通组件/.test(exportStats ?? ''));

  // Switch to unit mode: the delivered face count must jump to the raw count.
  await page.locator('.mode-radio', { hasText: '单位露面' }).click();
  await page.waitForTimeout(600);
  const unitStats = await page.locator('.deliver-export').textContent();
  const mUnit = /交付面片（单位四边形）/.test(unitStats ?? '');
  check('unit mode relabels delivered faces', mUnit);

  // Scenario demo: 16^3 box -> checker -> hole -> edge-touch box.
  await page.getByRole('button', { name: /运行交付场景演示/ }).click();
  await page.waitForSelector('.deliver-scenario', { timeout: 60000 });
  const scenarioText = await page.locator('.deliver-scenario').textContent();
  check('scenario reports 1536 unit faces / 6 merged', (scenarioText ?? '').includes('单位露面 1536') && (scenarioText ?? '').includes('合并矩形 6'));
  check('scenario reports non-manifold edge-touch', /非流形边 8/.test(scenarioText ?? ''));
  await shot('07-delivery-scenario.png');

  // Download the companion pair (merged mode, real bytes).
  await page.locator('.mode-radio', { hasText: '矩形合并' }).click();
  await page.waitForTimeout(600);
  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await page.getByRole('button', { name: /下载配套 OBJ/ }).click();
  await page.waitForTimeout(2000);
  check('exactly two companion files downloaded', downloads.length === 2, `got ${downloads.length}`);
  const saved = {};
  for (const d of downloads) {
    const name = d.suggestedFilename();
    const target = join('/tmp', `smoke-${name}`);
    await d.saveAs(target);
    if (name.endsWith('.surface.obj')) saved.obj = target;
    if (name.endsWith('.surface.map.json')) saved.map = target;
  }
  check('pair names are .surface.obj + .surface.map.json', !!saved.obj && !!saved.map, JSON.stringify(saved));

  // Import checker: re-read the actual files, verify, show 当前稿 badge.
  await page.locator('.deliver-tabs .rtab').nth(1).click();
  await page.waitForTimeout(400);
  await page.locator('.file-pick').nth(0).locator('input[type=file]').setInputFiles(saved.obj);
  await page.locator('.file-pick').nth(1).locator('input[type=file]').setInputFiles(saved.map);
  await page.getByRole('button', { name: '重读文件并检查' }).click();
  await page.waitForSelector('.deliver-status', { timeout: 30000 });
  await page.waitForTimeout(600);
  const status1 = await page.locator('.deliver-status').textContent();
  check('re-read pair verifies clean', (status1 ?? '').includes('配套核验通过'), (status1 ?? '').slice(0, 120));
  check('badge shows 当前稿', (status1 ?? '').includes('当前稿'));
  check('live diff matches current volume', (status1 ?? '').includes('逐单位面一致'));

  // Click the preview canvas: a face is picked from the PARSED file bytes.
  const previewBox = await page.locator('.preview-canvas').boundingBox();
  check('preview canvas has size', !!previewBox && previewBox.width > 200 && previewBox.height > 200);
  if (previewBox) {
    await page.mouse.click(previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2);
    await page.waitForTimeout(500);
    const detail = await page.locator('.face-detail').textContent();
    check('preview click resolves face + source cell', /面 #\d+/.test(detail ?? '') && /源格/.test(detail ?? ''), (detail ?? '').replace(/\s+/g, ' ').slice(0, 140));
  }
  await shot('08-delivery-import.png');

  // Edit the source volume, then re-import the same pair: it must flip to 历史稿.
  await page.locator('.modal-close').first().click();
  await page.waitForTimeout(400);
  const mainCanvas = await page.locator('.viewport-canvas').boundingBox();
  await page.mouse.click(mainCanvas.x + mainCanvas.width / 2, mainCanvas.y + mainCanvas.height / 2);
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: '网格交付' }).click();
  await page.waitForTimeout(500);
  await page.locator('.deliver-tabs .rtab').nth(1).click();
  await page.waitForTimeout(300);
  await page.locator('.file-pick').nth(0).locator('input[type=file]').setInputFiles(saved.obj);
  await page.locator('.file-pick').nth(1).locator('input[type=file]').setInputFiles(saved.map);
  await page.getByRole('button', { name: '重读文件并检查' }).click();
  await page.waitForSelector('.deliver-status', { timeout: 30000 });
  await page.waitForTimeout(600);
  const status2 = await page.locator('.deliver-status').textContent();
  check('after source edit the imported pair is 历史稿', (status2 ?? '').includes('历史稿'), (status2 ?? '').slice(0, 140));
  check('historical pair still internally consistent', (status2 ?? '').includes('配套核验通过'));
  await shot('09-delivery-historical.png');
  await page.locator('.modal-close').first().click();
} catch (e) {
  errors.push(`smoke exception: ${e && e.stack ? e.stack : String(e)}`);
  process.exitCode = 1;
} finally {
  await shot('06-final.png');
  await browser.close();
}

console.log('\n---- browser console errors (filtered) ----');
for (const c of consoleErrors.slice(0, 20)) console.log('CONSOLE:', c.slice(0, 300));
console.log('\n---- page errors ----');
for (const e of errors) console.log(e);

const failed = results.filter((r) => !r.ok);
console.log(`\nSMOKE ${failed.length === 0 && errors.length === 0 ? 'OK' : 'FAILED'}: ${results.length - failed.length}/${results.length} checks passed, ${errors.length} page errors`);
if (failed.length || errors.length) process.exit(1);
