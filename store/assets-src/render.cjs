// Renders store/assets/*.png from the HTML in this folder.
// Usage: node store/assets-src/render.cjs   (needs Playwright; set PLAYWRIGHT=/path/to/playwright if not installed locally)
const path = require('path');
const http = require('http');
const fs = require('fs');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const root = path.resolve(__dirname, '../..');
const out = path.join(root, 'store/assets');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}/store/assets-src/`;
  const browser = await chromium.launch();
  const shots = [
    ['screenshot-1-suggestion.png', 'screen.html?n=1', 1280, 800],
    ['screenshot-2-filled.png', 'screen.html?n=2', 1280, 800],
    ['screenshot-3-popup.png', 'screen.html?n=3', 1280, 800],
    ['screenshot-4-privacy.png', 'screen.html?n=4', 1280, 800],
    ['promo-small-440x280.png', 'promo.html', 440, 280],
  ];
  for (const [name, url, width, height] of shots) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.goto(base + url);
    await page.waitForTimeout(3000); // let the content script poll, fill and animate
    await page.screenshot({ path: path.join(out, name), type: 'png' });
    await page.close();
    console.log('wrote', name);
  }
  await browser.close();
  server.close();
})().catch(e => { console.error(e); process.exit(1); });
