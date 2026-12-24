// End-to-end test of the real extension (content.js + background.js + popup)
// against a stubbed Gmail API and fake sign-in pages. No network, no Google
// account: chrome.identity and fetch are patched inside the extension's
// service worker from this runner (nothing here ships; tools/validate.mjs
// rejects such patches in the package).
//
//   PLAYWRIGHT=/path/to/playwright node tools/e2e/fixture-pages.cjs [extension-dir]
//
// Every email is a hand-written fixture from tools/tests/fixtures/emails.mjs.
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const extDir = path.resolve(process.argv[2] || path.join(__dirname, '../../chrome-auth-autofill'));

const page = (body, script = '') => `<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title>
<style>body{font:16px system-ui;padding:40px} input{font-size:20px;margin:4px}</style></head>
<body>${body}<script>${script}</script></body></html>`;

const PAGES = {
  // One input with autocomplete=one-time-code.
  'https://login.acme-example.com/verify': page(`<h1>Acme</h1><label>Enter the code we emailed you
    <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></label>`),
  // Six single-digit boxes (OpenAI-style split field).
  'https://auth.openai.com/email-verification': page(`<h1>Check your inbox</h1><div id="boxes">${
    Array.from({ length: 6 }, (_, i) => `<input class="d" maxlength="1" inputmode="numeric" aria-label="Digit ${i + 1}">`).join('')}</div>`),
  // Field inside an open shadow root.
  'https://shop-example.io/login': page(`<h1>Shop</h1><otp-box></otp-box>`, `
    customElements.define('otp-box', class extends HTMLElement { connectedCallback() {
      const r = this.attachShadow({ mode: 'open' });
      r.innerHTML = '<label>Verification code <input id="code" name="verification_code" maxlength="6"></label>';
    }});`),
  // Single-page app: email step first, code field rendered after pushState.
  'https://app.usetapestry.dev/': page(`<div id="app"><input type="email" placeholder="Email"><button id="next">Continue</button></div>`, `
    document.getElementById('next').onclick = () => {
      history.pushState({}, '', '/verify');
      setTimeout(() => { document.getElementById('app').innerHTML = '<p>Enter the 6-digit code</p><input id="c" name="otp" placeholder="6-digit code">'; }, 300);
    };`),
  // Look-alike of a real service: must never be offered that service's code.
  'https://openai-login.example/verify': page(`<h1>Verify</h1><input id="otp" autocomplete="one-time-code" maxlength="6">`),
};

function stubSource(messages) {
  return `(() => {
    globalThis.__stub = globalThis.__stub || { messages: [] };
    __stub.messages = ${JSON.stringify(messages)};
    if (__stub.installed) return true;
    __stub.installed = true;
    chrome.identity.getAuthToken = (o, cb) => { if (cb) { cb('fake-token'); return; } return Promise.resolve({ token: 'fake-token' }); };
    chrome.identity.removeCachedAuthToken = (o, cb) => cb && cb();
    __stub.calls = [];
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      __stub.calls.push(u.pathname.split('/').pop() + '?' + u.searchParams.toString());
      const ok = (v) => ({ ok: true, status: 200, json: async () => v });
      if (u.pathname.endsWith('/messages')) return ok({ messages: __stub.messages.map(m => ({ id: m.id })) });
      const m = __stub.messages.find(x => x.id === u.pathname.split('/').pop());
      if (!m) return { ok: false, status: 404, json: async () => ({}) };
      if (u.searchParams.get('format') === 'metadata') {
        const keep = u.searchParams.getAll('metadataHeaders').map(h => h.toLowerCase());
        return ok({ id: m.id, labelIds: m.labelIds, internalDate: m.internalDate, payload: { headers: m.payload.headers.filter(h => keep.includes(h.name.toLowerCase())) } });
      }
      return ok(m);
    };
    return true;
  })()`;
}

(async () => {
  const { FIXTURES } = await import(path.join(__dirname, '../tests/fixtures/emails.mjs'));
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'fgm-fixture-')), {
    channel: 'chromium', headless: !process.env.HEADED, viewport: { width: 1100, height: 760 },
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  await ctx.route(/^https:\/\/(login\.acme-example\.com|auth\.openai\.com|shop-example\.io|app\.usetapestry\.dev|openai-login\.example)\//, (route) => {
    const u = new URL(route.request().url());
    const key = Object.keys(PAGES).find(k => k === `${u.origin}${u.pathname}` || (k.endsWith('/') && k === `${u.origin}/`));
    return key ? route.fulfill({ contentType: 'text/html', body: PAGES[key] }) : route.fulfill({ status: 404, body: '' });
  });

  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  let current = [];
  const setMail = async (names) => {
    current = names.map(n => FIXTURES[n]());
    await sw.evaluate(stubSource(current));
  };
  await setMail([]);
  // Re-apply the stub if Chrome restarts the idle service worker.
  const keep = setInterval(() => ctx.serviceWorkers().forEach(w => w.evaluate(stubSource(current)).catch(() => {})), 1000);
  await sw.evaluate(() => chrome.storage.local.set({ authCached: true }));

  const SUGGESTION = '#gmail-auth-autofill-suggestion';
  const results = [];
  const run = async (name, fn) => {
    const t0 = Date.now();
    try { await fn(); results.push([name, 'pass', Date.now() - t0]); }
    catch (e) { results.push([name, `FAIL: ${e.message.split('\n')[0]}`, Date.now() - t0]); }
  };
  const background = ['newsletter', 'personal', 'espOther'];
  const diagFor = (site) => sw.evaluate((s) => globalThis.fromgmailDiagnostics(s), site);

  await run('single one-time-code input (HTML-only email already in inbox)', async () => {
    await setMail([...background, 'htmlOnly']);
    const p = await ctx.newPage();
    await p.goto('https://login.acme-example.com/verify');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#otp'), '582916');
    await p.close();
  });

  await run('six split boxes on auth.openai.com, email arrives after the page loads', async () => {
    await setMail(background);
    const p = await ctx.newPage();
    await p.goto('https://auth.openai.com/email-verification');
    await p.waitForSelector('#gmail-auth-autofill-loading', { timeout: 10000 });
    await p.waitForTimeout(3000);
    assert.equal(await p.$(SUGGESTION), null);
    await setMail([...background, 'openai']);
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    const digits = await p.$$eval('input.d', els => els.map(e => e.value).join(''));
    assert.equal(digits, '417382');
    await p.close();
  });

  await run('field inside shadow DOM, code split as "731 904"', async () => {
    await setMail([...background, 'split']);
    const p = await ctx.newPage();
    await p.goto('https://shop-example.io/login');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.locator('otp-box').locator('#code').inputValue(), '731904');
    await p.close();
  });

  await run('single-page app renders the code field after pushState; sent via delivery service', async () => {
    await setMail([...background, 'esp']);
    const p = await ctx.newPage();
    await p.goto('https://app.usetapestry.dev/');
    await p.click('#next');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#c'), '662190');
    await p.close();
  });

  await run('look-alike site is never offered the real code; diagnostics say why', async () => {
    await setMail([...background, 'openai']);
    const p = await ctx.newPage();
    await p.goto('https://openai-login.example/verify');
    await p.waitForSelector('#gmail-auth-autofill-loading', { timeout: 10000 });
    await p.waitForTimeout(5000);
    assert.equal(await p.$(SUGGESTION), null);
    const d = await diagFor('openai-login.example');
    assert.equal(d.result, 'no-matching-sender');
    assert.ok(d.messages.some(m => m.sender === 'openai.com' && m.matched === 'no'));
    await p.close();
  });

  await run('popup diagnostics panel renders without codes', async () => {
    const site = await ctx.newPage();
    await site.goto('https://openai-login.example/verify');
    await site.waitForTimeout(2500);
    const popup = await ctx.newPage();
    // The popup reads the active tab; open it in the same window and point it at the site tab.
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.evaluate(() => { currentDomain = 'openai-login.example'; });
    await popup.click('#diagToggle');
    await popup.waitForSelector('#diagPanel.active');
    const text = await popup.textContent('#diagPanel');
    assert.match(text, /no-matching-sender/);
    assert.match(text, /openai\.com/);
    assert.equal(/417382|ChatGPT code/.test(text), false);
    await popup.screenshot({ path: path.join(os.tmpdir(), 'fromgmail-diagnostics.png') });
    await popup.close(); await site.close();
  });

  // Gmail calls made by all of the above (request counts only).
  const calls = await sw.evaluate(() => __stub.calls);
  clearInterval(keep);
  await ctx.close();

  for (const [name, status, ms] of results) console.log(`${status === 'pass' ? '✓' : '✗'} ${name} (${ms} ms)${status === 'pass' ? '' : `\n    ${status}`}`);
  console.log(`Gmail API calls in this stub session: list=${calls.filter(c => c.startsWith('messages?')).length}, metadata=${calls.filter(c => c.includes('format=metadata')).length}, full=${calls.filter(c => c.includes('format=full')).length}`);
  process.exit(results.every(r => r[1] === 'pass') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
