// Real end-to-end loop for fromGmail against a real Gmail mailbox, WITHOUT
// chrome.identity (Chromium can't sign in to Google). Dev-only; never shipped.
//
//   FROMGMAIL_TOKEN_FILE=~/.fromgmail-test/token   gmail.readonly access token (kept outside the repo)
//   FROMGMAIL_EMAIL_FILE=~/.fromgmail-test/email   address to request sign-in codes for
//   node tools/e2e/real-loop.cjs <extension-dir> <site> [outDir]
//
// The token is injected by patching chrome.identity.getAuthToken inside the
// extension's service worker from the test runner, so no test code ships.
// The script requests a sign-in code on <site>, then waits for fromGmail to
// offer it under the code field. It never submits the code. Screenshots mask
// the digits. Requires Playwright (PLAYWRIGHT=/path/to/playwright).
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const read = (envName, def) => fs.readFileSync((process.env[envName] || def).replace(/^~/, os.homedir()), 'utf8').trim();
const TOKEN = read('FROMGMAIL_TOKEN_FILE', '~/.fromgmail-test/token');
const EMAIL = read('FROMGMAIL_EMAIL_FILE', '~/.fromgmail-test/email');
const [extDir, site, outDir = path.join(os.tmpdir(), 'fromgmail-e2e')] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });

// Per-site drivers: get to the code-entry page with a code requested for EMAIL.
const SITES = {
  openai: async (page) => {
    await page.goto('https://chatgpt.com/auth/login', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('input[name=username], input[type=email]', { timeout: 30000 });
    await page.fill('input[name=username], input[type=email]', EMAIL);
    await page.getByRole('button', { name: /^continue$/i }).click();
  },
  github: async (page) => {
    // Email-code sign-in for a recognised device prompts a "device verification" code.
    await page.goto('https://github.com/login', { waitUntil: 'domcontentloaded' });
    throw new Error('github driver needs a password; not automated');
  },
};

function patchSource(token) {
  return `(() => {
    const t = ${JSON.stringify(token)};
    chrome.identity.getAuthToken = (opts, cb) => { const r = { token: t }; if (cb) { cb(t); return; } return Promise.resolve(r); };
    chrome.identity.removeCachedAuthToken = (o, cb) => cb && cb();
    globalThis.__fromgmailTestPatched = true;
    return true;
  })()`;
}

(async () => {
  const ext = path.resolve(extDir);
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'fgm-profile-')), {
    channel: 'chromium', headless: false, viewport: { width: 1280, height: 860 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  const patch = async (sw) => { try { await sw.evaluate(patchSource(TOKEN)); } catch {} };
  ctx.on('serviceworker', patch);
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  await patch(sw);
  const keep = setInterval(() => ctx.serviceWorkers().forEach(patch), 2000);
  await sw.evaluate(() => chrome.storage.local.set({ authCached: true }));
  const extId = sw.url().split('/')[2];
  console.log('extension id', extId);

  const page = await ctx.newPage();
  const t0 = Date.now();
  await SITES[site](page);

  // Wait for the extension's suggestion (or time out) while the code email arrives.
  const deadline = Date.now() + 4 * 60 * 1000;
  let state = 'timeout';
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000);
    const s = await page.evaluate(() => {
      const host = document.querySelector('[data-fromgmail-ui]');
      const offered = !!document.getElementById('gmail-auth-autofill-suggestion') || (host && host.getAttribute('data-fromgmail-ui') === 'suggestion');
      const loading = !!document.getElementById('gmail-auth-autofill-loading') || (host && host.getAttribute('data-fromgmail-ui') === 'loading');
      return { offered, loading, url: location.origin + location.pathname };
    }).catch(() => ({}));
    if (s.offered) { state = 'offered'; console.log('code offered after', Math.round((Date.now() - t0) / 1000), 's on', s.url); break; }
    if (Math.round((Date.now() - t0) / 1000) % 20 < 2) console.log('waiting…', JSON.stringify(s));
  }
  // Diagnostics snapshot from the background worker (no codes, no subjects).
  const diag = await ctx.serviceWorkers()[0].evaluate(() => globalThis.fromgmailDiagnostics ? globalThis.fromgmailDiagnostics() : null).catch(() => null);
  if (diag) console.log('diagnostics', JSON.stringify(diag));
  // Mask digits before screenshot so no real code is saved.
  await page.evaluate(() => {
    const mask = (root) => root.querySelectorAll('*').forEach(el => el.childNodes.forEach(n => { if (n.nodeType === 3) n.textContent = n.textContent.replace(/\d/g, '•'); }));
    mask(document); document.querySelectorAll('input').forEach(i => { if (/\d/.test(i.value)) i.value = i.value.replace(/\d/g, '•'); });
  }).catch(() => {});
  await page.screenshot({ path: path.join(outDir, `${site}-${state}.png`) });
  console.log('RESULT', site, state);
  clearInterval(keep);
  await ctx.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
