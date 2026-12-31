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

const DYNAMIC_LIKE = `
  customElements.define('otp-widget', class extends HTMLElement { connectedCallback() {
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>input{width:40px;height:48px;text-align:center}</style><p>Enter the code sent to your email</p><div id="row">' +
      Array.from({ length: 6 }, (_, i) => '<input type="text" inputmode="numeric" pattern="[0-9]*" data-i="' + i + '">').join('') + '</div>';
    const boxes = [...root.querySelectorAll('input')];
    const state = Array(6).fill('');
    const render = () => boxes.forEach((b, i) => { b.value = state[i]; });
    boxes.forEach((b, i) => {
      b.addEventListener('input', (e) => { const v = (e.target.value || '').replace(/\\D/g, '').slice(-1); state[i] = v; render(); if (v && boxes[i + 1]) boxes[i + 1].focus(); });
      b.addEventListener('paste', (e) => { e.preventDefault(); const t = (e.clipboardData.getData('text') || '').replace(/\\D/g, '').slice(0, 6); [...t].forEach((c, j) => { state[j] = c; }); render(); window.__pasted = true; });
    });
  }});`;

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
  'https://app.tapestry.dev/': page(`<script src="https://app.dynamicauth.com/sdk.js"></script><div id="app"><input type="email" placeholder="Email"><button id="next">Continue</button></div>`, `
    document.getElementById('next').onclick = () => {
      history.pushState({}, '', '/verify');
      setTimeout(() => { document.getElementById('app').innerHTML = '<p>Enter the 6-digit code</p><input id="c" name="otp" placeholder="6-digit code">'; }, 300);
    };`),
  // Six per-character boxes for a letter code; no paste handler (typing fallback).
  'https://www.notion.so/login': page(`<h1>Notion</h1><p>Verification code</p><div>${
    Array.from({ length: 6 }, () => '<input class="b" maxlength="1" type="text" autocomplete="off">').join('')}</div>`),
  // Single field for a 10-character mixed code.
  'https://linear.app/login': page(`<h1>Linear</h1><input id="lc" type="text" placeholder="Verification code" autocomplete="one-time-code">`),
  // Dynamic-style widget: open shadow DOM, one box per digit, no maxlength,
  // values controlled by the widget's own state, its own paste handler, and
  // the provider's script loaded on the page.
  'https://app.tapestry.dev/login': page(`<script src="https://app.dynamicauth.com/sdk.js"></script><h1>Tapestry</h1><otp-widget></otp-widget>`, DYNAMIC_LIKE),
  // Same widget recognised only by the marker Dynamic's widget adds (no provider script tag).
  'https://app.tapestry.dev/marker': page(`<h1>Tapestry</h1><div class="dynamic-shadow-dom"><otp-widget></otp-widget></div>`, DYNAMIC_LIKE),
  'https://trytapestry.dev/login': page(`<script src="https://app.dynamicauth.com/sdk.js"></script><h1>Tapestry</h1><otp-widget></otp-widget>`, DYNAMIC_LIKE),
  'https://tapestry-login.com/login': page(`<script src="https://app.dynamicauth.com/sdk.js"></script><h1>Tapestry</h1><otp-widget></otp-widget>`, DYNAMIC_LIKE),
  // Code sent by text message or made by an authenticator app: nothing is shown
  // and Gmail is not asked. Links and buttons offering another way don't count.
  'https://login.acme-example.com/sms': page(`<h1>Check your phone</h1><p>We sent a code by text message to (•••) •••-••34</p>
    <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"><p><a href="#">Send the code by email instead</a></p>`),
  'https://login.acme-example.com/totp': page(`<h1>Two-step verification</h1><p>Enter the 6-digit code from your authenticator app.</p>
    <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"><button>Email me a code instead</button>`),
  'https://login.acme-example.com/fr-sms': page(`<h1>Vérifiez votre téléphone</h1><p>Nous avons envoyé un code par SMS au 06 •• •• •• 12.</p>
    <label>Code de vérification <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></label>`),
  'https://login.acme-example.com/shadow-sms': page(`<h1>Acme</h1><sms-box></sms-box>`, `
    customElements.define('sms-box', class extends HTMLElement { connectedCallback() {
      const r = this.attachShadow({ mode: 'open' });
      r.innerHTML = '<p>Enter the code we texted to your phone</p><input id="code" autocomplete="one-time-code" maxlength="6">';
    }});`),
  // Shown as before: SMS only in a link, both channels named, nothing said.
  'https://login.acme-example.com/sms-link': page(`<h1>Enter your code</h1><p>Enter the code we sent you.</p>
    <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"><p><a href="#">Get the code by SMS instead</a></p>`),
  'https://login.acme-example.com/both': page(`<h1>Verify it's you</h1><p>We sent a code to your phone and your email.</p>
    <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6">`),
  'https://login.acme-example.com/silent': page(`<h1>Acme</h1><label>Verification code <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></label>`),
  // The page switches from SMS to email without replacing the field.
  'https://login.acme-example.com/switch': page(`<h1>Acme</h1><p id="say">We sent a code by SMS to (•••) •••-••34</p>
    <input id="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6"><button id="by-email">Send it by email instead</button>`, `
    document.getElementById('by-email').onclick = () => { document.getElementById('say').textContent = 'We sent the code to your email instead.'; };`),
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
  await ctx.route(/^https:\/\/app\.dynamicauth\.com\//, (route) => route.fulfill({ contentType: 'text/javascript', body: '/* provider sdk stub */' }));
  await ctx.route(/^https:\/\/(login\.acme-example\.com|auth\.openai\.com|shop-example\.io|app\.tapestry\.dev|openai-login\.example|www\.notion\.so|linear\.app|tapestry-login\.com|trytapestry\.dev)\//, (route) => {
    const u = new URL(route.request().url());
    const key = PAGES[`${u.origin}${u.pathname}`] ? `${u.origin}${u.pathname}` : (PAGES[`${u.origin}/`] ? `${u.origin}/` : null);
    return key ? route.fulfill({ contentType: 'text/html', body: PAGES[key] }) : route.fulfill({ status: 404, body: '' });
  });

  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  let current = [];
  const setMail = async (names) => {
    // A name, or { name, agoMs } to set how long ago the email arrived.
    // (Gmail message IDs never change their date, and the extension caches by ID,
    // so a test that reuses a fixture with another date gives it a new id.)
    current = names.map(n => typeof n === 'string' ? FIXTURES[n]() : { ...FIXTURES[n.name](), ...(n.id ? { id: n.id, threadId: n.id } : {}), internalDate: String(Date.now() - n.agoMs) });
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
    assert.equal(!!(await p.$(SUGGESTION)), false, "a suggestion was shown");
    await setMail([...background, 'openai']);
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    await p.waitForTimeout(400);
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
    await p.goto('https://app.tapestry.dev/');
    await p.click('#next');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#c'), '662190');
    await p.close();
  });

  await run('letter code into six per-character boxes (typing fallback)', async () => {
    await setMail([...background, 'notionLike']);
    const p = await ctx.newPage();
    await p.goto('https://www.notion.so/login');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    assert.equal(await p.$eval(`${SUGGESTION} .auth-code-button`, b => b.dataset.code), 'QwertZ');
    await p.click(`${SUGGESTION} .auth-code-button`);
    await p.waitForTimeout(400);
    assert.equal(await p.$$eval('input.b', els => els.map(e => e.value).join('')), 'QwertZ');
    await p.close();
  });

  await run('10-character mixed code into a single field', async () => {
    await setMail([...background, 'linearLike', 'shipping']);
    const p = await ctx.newPage();
    await p.goto('https://linear.app/login');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#lc'), 'KQPV7RHMWD');
    await p.close();
  });

  await run('Dynamic-style widget: provider email, shadow DOM, controlled boxes, page paste handler', async () => {
    await setMail([...background, 'providerForSite']);
    const p = await ctx.newPage();
    await p.goto('https://app.tapestry.dev/login');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 }).catch(async (e) => { console.log('loader', await p.evaluate(() => !!document.getElementById('gmail-auth-autofill-loading')), 'suggestion-any', await p.evaluate(() => document.querySelectorAll('[id^=gmail-auth]').length), 'diag', JSON.stringify(await diagFor('app.tapestry.dev'))); throw e; });
    assert.equal(await p.$(SUGGESTION) !== null, true);
    // Nothing is filled before the click.
    assert.equal(await p.locator('otp-widget').evaluate(w => [...w.shadowRoot.querySelectorAll('input')].map(i => i.value).join('')), '');
    await p.click(`${SUGGESTION} .auth-code-button`);
    await p.waitForTimeout(400);
    assert.equal(await p.locator('otp-widget').evaluate(w => [...w.shadowRoot.querySelectorAll('input')].map(i => i.value).join('')), '604217');
    assert.equal(await p.evaluate(() => window.__pasted === true), true); // used the page's own paste handler
    const d = await diagFor('app.tapestry.dev');
    assert.equal(JSON.stringify(d.pageProviders), '["dynamic"]');
    assert.equal(d.expectedCharset, 'digits');
    await p.close();
  });

  await run('provider recognised from its widget marker alone (no request list read)', async () => {
    await setMail([...background, 'providerForSite']);
    const p = await ctx.newPage();
    await p.goto('https://app.tapestry.dev/marker');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    await p.waitForTimeout(400);
    assert.equal(await p.locator('otp-widget').evaluate(w => [...w.shadowRoot.querySelectorAll('input')].map(i => i.value).join('')), '604217');
    await p.close();
  });

  await run('prefix look-alike (trytapestry.dev) using the same provider is not offered the code', async () => {
    await setMail([...background, 'providerForSite']);
    const p = await ctx.newPage();
    await p.goto('https://trytapestry.dev/login');
    await p.waitForSelector('#gmail-auth-autofill-loading', { timeout: 10000 });
    await p.waitForTimeout(4000);
    assert.equal(!!(await p.$(SUGGESTION)), false, "a suggestion was shown");
    const d = await diagFor('trytapestry.dev');
    assert.ok(d.messages.some(m => /does not name this site's exact name/.test(m.matched)));
    await p.close();
  });

  await run('look-alike using the same provider is not offered the code', async () => {
    await setMail([...background, 'providerForSite']);
    const p = await ctx.newPage();
    await p.goto('https://tapestry-login.com/login');
    await p.waitForSelector('#gmail-auth-autofill-loading', { timeout: 10000 });
    await p.waitForTimeout(4000);
    assert.equal(!!(await p.$(SUGGESTION)), false, "a suggestion was shown");
    assert.equal((await diagFor('tapestry-login.com')).result, 'no-matching-sender');
    await p.close();
  });

  await run('look-alike site is never offered the real code; diagnostics say why', async () => {
    await setMail([...background, 'openai']);
    const p = await ctx.newPage();
    await p.goto('https://openai-login.example/verify');
    await p.waitForSelector('#gmail-auth-autofill-loading', { timeout: 10000 });
    await p.waitForTimeout(5000);
    assert.equal(!!(await p.$(SUGGESTION)), false, "a suggestion was shown");
    const d = await diagFor('openai-login.example');
    assert.equal(d.result, 'no-matching-sender');
    assert.ok(d.messages.some(m => m.sender === 'openai.com' && m.matched === 'blocked: openai.com is another site'));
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

  // --- Codes sent by text message or made by an authenticator app ----------
  const gmailCalls = () => sw.evaluate(() => __stub.calls.length);
  // Watches the page for 4 s (and clicks into the field): nothing may appear
  // and no Gmail request may be made.
  const expectSkipped = async (url, field, result) => {
    await setMail([...background, 'htmlOnly']);
    const before = await gmailCalls();
    const p = await ctx.newPage();
    try {
    await p.goto(url);
    let seen = false;
    for (let i = 0; i < 40; i++) {
      if (i === 15) await field(p).click();
      seen = seen || await p.evaluate(() => !!document.querySelector('[id^="gmail-auth-autofill"]'));
      await p.waitForTimeout(100);
    }
    assert.equal(seen, false, 'fromGmail showed something');
    assert.equal(await gmailCalls(), before, 'Gmail was asked');
    assert.equal((await diagFor('login.acme-example.com')).result, result);
    } finally { await p.close(); }
  };
  const expectShown = async (url) => {
    await setMail([...background, 'htmlOnly']);
    const p = await ctx.newPage();
    await p.goto(url);
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#otp'), '582916');
    await p.close();
  };

  await run('SMS page ("Check your phone", hidden number): nothing shown, no Gmail request', () =>
    expectSkipped('https://login.acme-example.com/sms', p => p.locator('#otp'), 'skipped-sms'));
  await run('authenticator-app page: nothing shown, no Gmail request', () =>
    expectSkipped('https://login.acme-example.com/totp', p => p.locator('#otp'), 'skipped-authenticator'));
  await run('French SMS page: nothing shown, no Gmail request', () =>
    expectSkipped('https://login.acme-example.com/fr-sms', p => p.locator('#otp'), 'skipped-sms'));
  await run('SMS wording inside a shadow root: nothing shown, no Gmail request', () =>
    expectSkipped('https://login.acme-example.com/shadow-sms', p => p.locator('sms-box').locator('#code'), 'skipped-sms'));
  await run('SMS only in a link ("Get the code by SMS instead"): code still offered', () =>
    expectShown('https://login.acme-example.com/sms-link'));
  await run('page names both phone and email: code still offered', () =>
    expectShown('https://login.acme-example.com/both'));
  await run('page says nothing about the channel: code still offered', () =>
    expectShown('https://login.acme-example.com/silent'));
  await run('page switches from SMS to email in the same field: code offered after the switch', async () => {
    await setMail([...background, 'htmlOnly']);
    const p = await ctx.newPage();
    await p.goto('https://login.acme-example.com/switch');
    await p.waitForTimeout(2500);
    assert.equal(await p.$('[id^="gmail-auth-autofill"]'), null);
    await p.click('#by-email');
    await p.waitForSelector(SUGGESTION, { timeout: 12000 });
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#otp'), '582916');
    await p.close();
  });

  await run('popup diagnostics say the field was skipped because of a text message', async () => {
    const site = await ctx.newPage();
    await site.goto('https://login.acme-example.com/sms');
    await site.waitForTimeout(2500);
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.evaluate(() => { currentDomain = 'login.acme-example.com'; });
    await popup.click('#diagToggle');
    await popup.waitForSelector('#diagPanel.active');
    const text = await popup.textContent('#diagPanel');
    assert.match(text, /skipped-sms/);
    assert.match(text, /sent by text message/);
    await popup.screenshot({ path: path.join(os.tmpdir(), 'fromgmail-diagnostics-sms.png') });
    await popup.close(); await site.close();
  });

  // --- The popup's Recent list: page fills (session) and copies (local) ------
  await run('an offer records nothing; a fill records the site and time only; popup lists both', async () => {
    await sw.evaluate(() => Promise.all([chrome.storage.session.clear(), chrome.storage.local.remove('recentFills')]));
    await setMail([...background, 'htmlOnly']);
    const p = await ctx.newPage();
    await p.goto('https://login.acme-example.com/verify');
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    await p.waitForTimeout(1000);
    // Offered but not clicked: nothing recorded.
    assert.deepEqual(await sw.evaluate(() => chrome.storage.session.get(null)), {});
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#otp'), '582916');
    let session = {};
    for (let i = 0; i < 20 && !session.recentPageFills; i++) { await p.waitForTimeout(100); session = await sw.evaluate(() => chrome.storage.session.get(null)); }
    assert.deepEqual(Object.keys(session), ['recentPageFills']);
    assert.equal(session.recentPageFills.length, 1);
    assert.deepEqual(Object.keys(session.recentPageFills[0]).sort(), ['domain', 'timestamp']);
    assert.equal(session.recentPageFills[0].domain, 'login.acme-example.com');
    assert.equal(/582916|Acme|noreply|@/.test(JSON.stringify(session)), false);
    // Nothing new on disk: chrome.storage.local still holds only the connected flag.
    assert.deepEqual(Object.keys(await sw.evaluate(() => chrome.storage.local.get(null))), ['authCached']);
    await p.close();

    // An older copy from the popup's Copy button, then open the popup.
    await sw.evaluate(() => chrome.storage.local.set({ recentFills: [{ domain: 'github.com', timestamp: Date.now() - 3 * 3600 * 1000 }] }));
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.waitForSelector('#recentList .recent-item', { timeout: 10000 });
    const rows = await popup.$$eval('#recentList .recent-item', els => els.map(e => e.innerText.replace(/\s+/g, ' ').trim()));
    assert.equal(rows.length, 2);
    assert.match(rows[0], /^login\.acme-example\.com Just now Filled$/);
    assert.match(rows[1], /^github\.com 3 hours ago Copied$/);
    await popup.screenshot({ path: path.join(os.tmpdir(), 'fromgmail-recent.png') });

    // Disconnect clears both lists.
    await popup.evaluate(() => chrome.runtime.sendMessage({ action: 'disconnect' }));
    await popup.waitForTimeout(300);
    assert.deepEqual(await sw.evaluate(() => chrome.storage.session.get(null)), {});
    assert.equal('recentFills' in await sw.evaluate(() => chrome.storage.local.get(null)), false);
    await popup.close();
    await sw.evaluate(() => chrome.storage.local.set({ authCached: true }));
  });

  // --- Senders not tied to the page (field mode) ----------------------------
  await run('a fresh code from a shared sender is offered with the sender and a warning', async () => {
    await setMail(background);
    const p = await ctx.newPage();
    await p.goto('https://login.acme-example.com/verify');
    await p.waitForSelector('#gmail-auth-autofill-loading', { timeout: 10000 });
    await setMail([...background, { name: 'hostedShared', agoMs: 2000 }]);
    await p.waitForSelector(SUGGESTION, { timeout: 10000 });
    const text = (await p.textContent(SUGGESTION)).replace(/\s+/g, ' ');
    assert.match(text, /730418/);
    assert.match(text, /From Northwind Fellows · workos-mail\.com/);
    assert.match(text, /Not sent by acme-example\.com\. Use it only if you asked this sender for a code\./);
    assert.equal(await p.inputValue('#otp'), '', 'nothing filled before a click');
    await p.screenshot({ path: path.join(os.tmpdir(), 'fromgmail-unmatched.png') });
    // The site's own code arrives: it replaces the unmatched offer, without the warning.
    await setMail([...background, { name: 'hostedShared', agoMs: 4000 }, { name: 'htmlOnly', agoMs: 0 }]);
    await p.waitForFunction(() => /582916/.test(document.getElementById('gmail-auth-autofill-suggestion')?.textContent || ''), null, { timeout: 10000 });
    assert.equal(/Not sent by/.test(await p.textContent(SUGGESTION)), false);
    await p.click(`${SUGGESTION} .auth-code-button`);
    assert.equal(await p.inputValue('#otp'), '582916');
    await p.close();
  });

  await run('an unmatched code that arrived before the code field appeared is not offered', async () => {
    await setMail([{ name: 'hostedShared', agoMs: 90000, id: 'hosted-early' }]);
    await new Promise(r => setTimeout(r, 2500)); // let the background's 2 s message-list cache expire
    const p = await ctx.newPage();
    await p.goto('https://openai-login.example/verify');
    await p.waitForTimeout(4000);
    const d = await diagFor('openai-login.example');
    assert.equal(!!(await p.$(SUGGESTION)), false, "a suggestion was shown");
    assert.equal(d.messages[0].matched, 'no: arrived before the code field appeared');
    await p.close();
  });

  await run('a well-known site\'s code is never offered on another site, even when fresh', async () => {
    await setMail([]);
    const p = await ctx.newPage();
    await p.goto('https://openai-login.example/verify');
    await p.waitForSelector('#gmail-auth-autofill-loading', { timeout: 10000 });
    await setMail([{ name: 'openai', agoMs: 1000 }]);
    await p.waitForTimeout(4000);
    assert.equal(!!(await p.$(SUGGESTION)), false, "a suggestion was shown");
    await p.close();
  });

  // Gmail calls made by all of the above (request counts only).
  const calls = await sw.evaluate(() => __stub.calls);
  clearInterval(keep);
  await ctx.close();

  for (const [name, status, ms] of results) console.log(`${status === 'pass' ? '✓' : '✗'} ${name} (${ms} ms)${status === 'pass' ? '' : `\n    ${status}`}`);
  console.log(`Gmail API calls in this stub session: list=${calls.filter(c => c.startsWith('messages?')).length}, metadata=${calls.filter(c => c.includes('format=metadata')).length}, full=${calls.filter(c => c.includes('format=full')).length}`);
  process.exit(results.every(r => r[1] === 'pass') ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
