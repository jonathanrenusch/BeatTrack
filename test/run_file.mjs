import { chromium } from '/home/user/app/node_modules/playwright-core/index.mjs';
const [,, url, video, outDir, rate] = process.argv;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2,
  recordVideo: { dir: outDir, size: { width: 430, height: 932 } } });
const page = await ctx.newPage();
page.on('console', (m) => console.log('[page]', m.type(), m.text().slice(0, 300)));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url + (rate ? `?rate=${rate}&delegate=${process.argv[6]||'gpu'}` : ''));
await page.waitForFunction(() => window.__ready === true || /Could not/.test(document.getElementById('loadStatus').textContent), null, { timeout: 120000 });
console.log('status:', await page.textContent('#loadStatus'));
await page.screenshot({ path: outDir + '/01_start.png' });
await page.setInputFiles('#fileInput', video);
const t0 = Date.now();
let shot = 0;
while (true) {
  await page.waitForTimeout(5000);
  const done = await page.evaluate(() => !document.getElementById('analysis').classList.contains('hidden'));
  const info = await page.evaluate(() => ({ n: __S.samples.length, r: __S.results.length, perf: document.getElementById('perf').textContent, t: document.getElementById('recTime').textContent, info: __S.fileInfo }));
  console.log(((Date.now() - t0) / 1000).toFixed(0) + 's', JSON.stringify({ n: info.n, r: info.r, perf: info.perf, t: info.t }));
  if (shot < 3 && info.n > 50) { await page.screenshot({ path: `${outDir}/02_live_${shot}.png` }); shot++; }
  if (done) break;
  if (Date.now() - t0 > 900000) { console.log('timeout'); break; }
}
await page.waitForTimeout(1500);
await page.screenshot({ path: outDir + '/03_analysis.png', fullPage: true });
const shapes = await page.evaluate(() => {
  const out = {}; const res = __S.session.results;
  for (const h of ['R', 'L']) for (const k of ['swing', 'bounce', 'downup']) {
    const v = res.filter((r) => !r[h].still).map((r) => r[h].by[k]);
    const m = v.map((x) => x.match), o = v.map((x) => x.offsetMs).sort((a, b) => a - b);
    const avg = (a) => +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1); const c = res.filter((r) => !r[h].still && r.counted).map((r) => r[h].by[k]);
    out[h + '_' + k] = { n: v.length, mean: avg(m), pos: avg(v.map((x) => x.pos)), spd: avg(v.map((x) => x.spd)), nCounted: c.length, meanCounted: avg(c.map((x) => x.match)), medianOffset: o[Math.floor(o.length / 2)], within60: +(v.filter((x) => Math.abs(x.offsetMs) <= 60).length / v.length).toFixed(2) };
  }
  return out;
});
console.log('SHAPES', JSON.stringify(shapes));
const sum = await page.evaluate(() => ({ info: __S.fileInfo, results: __S.session && __S.session.results,
  samples: __S.session && __S.session.samples.map((s) => [Math.round(s.t), s.hand, +s.hx.toFixed(4), +s.hy.toFixed(4), +s.L.v.toFixed(3), +s.R.v.toFixed(3), +s.L.w.toFixed(3), +s.R.w.toFixed(3), +s.L.u.toFixed(3), +s.R.u.toFixed(3)]) }));
(await import('fs')).writeFileSync(outDir + '/session.json', JSON.stringify(sum));
await ctx.close(); await browser.close();
