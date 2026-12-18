import { chromium } from '/home/user/app/node_modules/playwright-core/index.mjs';
const [,, url, out] = process.argv;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['camera'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.type(), m.text().slice(0, 200)); });
await page.goto(url + '?delegate=cpu');
await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
await page.click('#btnLive');
await page.waitForTimeout(6000);
console.log(await page.evaluate(() => ({ beats: __S.beats.length, samples: __S.samples.length, perf: document.getElementById('perf').textContent, toast: document.getElementById('toast').className + ' ' + document.getElementById('toast').textContent })));
await page.screenshot({ path: out });
await browser.close();
