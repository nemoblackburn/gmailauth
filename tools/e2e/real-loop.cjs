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

// Per-site drivers: get to the code-entry page with a sign-in code requested
// for EMAIL. `senders` limits what the extension may list in the mailbox during
// the test (a from: filter added by this runner) so that nothing but these
// sites' sign-in emails is read. Production lists the newest messages instead.
// Generic flow: open url, click through `pre` buttons/links, type the address
// into the first visible email field, then click `submit` (or press Enter).
const flow = ({ url, pre = [], submit, then = [] }) => async (page) => {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (const name of pre) {
    await page.getByRole('button', { name }).or(page.getByRole('link', { name })).first().click({ timeout: 20000 });
  }
  const field = page.locator('input[type=email]:visible, input[name=loginfmt]:visible, input[name*=email i]:visible, input[autocomplete=email]:visible, input[autocomplete=username]:visible').first();
  await field.waitFor({ timeout: 30000 });
  await field.fill(EMAIL);
  if (submit) await page.getByRole('button', { name: submit }).first().click({ timeout: 15000 });
  else await field.press('Enter');
  for (const name of then) {
    await page.getByRole('button', { name }).or(page.getByRole('link', { name })).first().click({ timeout: 20000 });
  }
};

const SITES = {
  microsoft: { senders: ['microsoft.com', 'live.com'], drive: flow({ url: 'https://login.live.com/', submit: /^next$/i, then: [/^send code$/i] }) },
  notion: { senders: ['notion.so', 'notion.com', 'makenotion.com'], drive: flow({ url: 'https://www.notion.so/login', submit: /^continue$/i }) },
  substack: { senders: ['substack.com'], drive: flow({ url: 'https://substack.com/sign-in' }) },
  canva: { senders: ['canva.com'], drive: flow({ url: 'https://www.canva.com/login', pre: [/continue with email/i], submit: /^continue$/i }) },
  linear: { senders: ['linear.app'], drive: flow({ url: 'https://linear.app/login', pre: [/continue with email/i], then: [/enter code manually/i] }) },
  perplexity: { senders: ['perplexity.ai'], drive: flow({ url: 'https://www.perplexity.ai/', pre: [/^sign in$/i] }) },
  dynamic: { senders: ['dynamic.xyz', 'dynamicauth.com', 'dynamic.dev'], drive: flow({ url: 'https://playground.dynamic.xyz/' }) },
  tapestry: { senders: ['dynamic.xyz', 'dynamicauth.com', 'usetapestry.dev'], drive: flow({ url: 'https://app.usetapestry.dev/' }) },
  reddit: { senders: ['reddit.com', 'redditmail.com'], drive: flow({ url: 'https://www.reddit.com/login/' }) },
  // WorkOS-backed log-in (codes come from WorkOS's shared sender domain).
  workos: { senders: ['workos-mail.com'], drive: flow({ url: 'https://fellowship.sites.openaifoundation.org/login', submit: /^continue$/i }) },
  openai: {
    senders: ['openai.com', 'chatgpt.com'],
    drive: async (page) => {
      await page.goto('https://chatgpt.com/auth/login', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('input[name=username], input[type=email]', { timeout: 30000 });
      await page.fill('input[name=username], input[type=email]', EMAIL);
      await page.getByRole('button', { name: /^continue$/i }).click();
    },
  },
  claude: {
    senders: ['anthropic.com', 'claude.ai', 'claude.com'],
    drive: async (page) => {
      await page.goto('https://claude.ai/login', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#email', { timeout: 30000 });
      await page.fill('#email', EMAIL);
      await page.getByRole('button', { name: /continue with email/i }).click();
    },
  },
  spotify: {
    senders: ['spotify.com'],
    drive: async (page) => {
      await page.goto('https://accounts.spotify.com/en/login', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('input[name=username], #username, #login-username', { timeout: 30000 });
      await page.fill('input[name=username], #username, #login-username', EMAIL);
      await page.getByRole('button', { name: /^continue$/i }).click();
    },
  },
};

function patchSource(token, senders) {
  const q = senders.map(d => `from:${d}`).join(' OR ');
  return `(() => {
    const t = ${JSON.stringify(token)};
    chrome.identity.getAuthToken = (opts, cb) => { if (cb) { cb(t); return; } return Promise.resolve({ token: t }); };
    chrome.identity.removeCachedAuthToken = (o, cb) => cb && cb();
    if (!globalThis.__fromgmailTestPatched) {
      const realFetch = globalThis.fetch.bind(globalThis);
      globalThis.fetch = (url, init) => {
        const u = new URL(url);
        if (u.hostname === 'gmail.googleapis.com' && u.pathname.endsWith('/messages')) u.searchParams.set('q', ${JSON.stringify(q)});
        return realFetch(u.toString(), init);
      };
    }
    globalThis.__fromgmailTestPatched = true;
    return true;
  })()`;
}

(async () => {
  const ext = path.resolve(extDir);
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'fgm-profile-')), {
    channel: 'chromium', headless: false, viewport: { width: 1280, height: 860 },
    // Look like a normal browser: sign-in pages behind bot checks refuse obvious automation.
    ignoreDefaultArgs: ['--enable-automation'],
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--disable-blink-features=AutomationControlled'],
  });
  if (!SITES[site]) throw new Error(`unknown site ${site}; one of ${Object.keys(SITES)}`);
  const patch = async (sw) => { try { await sw.evaluate(patchSource(TOKEN, SITES[site].senders)); } catch {} };
  ctx.on('serviceworker', patch);
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  await patch(sw);
  const keep = setInterval(() => ctx.serviceWorkers().forEach(patch), 2000);
  await sw.evaluate(() => chrome.storage.local.set({ authCached: true }));
  const extId = sw.url().split('/')[2];
  console.log('extension id', extId);

  const page = await ctx.newPage();
  const t0 = Date.now();
  await SITES[site].drive(page);
  await page.waitForTimeout(8000);
  // Page text for debugging, with addresses, fromGmail's own UI and anything code-like removed.
  const after = await page.evaluate(() => {
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll('[id^=gmail-auth-autofill]').forEach(el => el.remove());
    return (clone.innerText || '').replace(/\S+@\S+/g, '<email>')
      .replace(/\b(?=[A-Za-z0-9-]*\d)[A-Za-z0-9-]{4,}\b|\b[A-Za-z]*[A-Z][A-Za-z]*[A-Z][A-Za-z]*\b/g, '<masked>').slice(0, 400);
  }).catch(() => '');
  // Structure of the code-entry UI (attributes only, no values).
  const fields = await page.evaluate(() => {
    const out = [];
    const walk = (root, d) => { root.querySelectorAll('input').forEach(i => { if (i.offsetParent || i.getClientRects().length) out.push(`${'>'.repeat(d)}${i.type}|name=${i.name}|ph=${i.placeholder}|ac=${i.autocomplete}|ml=${i.maxLength}|im=${i.inputMode}|pat=${i.pattern}|aria=${i.getAttribute('aria-label') || ''}`); });
      root.querySelectorAll('*').forEach(el => el.shadowRoot && walk(el.shadowRoot, d + 1)); };
    walk(document, 0);
    return { iframes: [...document.querySelectorAll('iframe')].map(f => new URL(f.src || 'about:blank', location.href).hostname), inputs: out };
  }).catch(() => null);
  console.log('code UI:', JSON.stringify(fields));
  console.log('after sign-in step:', page.url().split('?')[0], '|', after.replace(/\s+/g, ' '));

  // Wait for the extension's suggestion (or time out) while the code email arrives.
  const deadline = Date.now() + 4 * 60 * 1000;
  let state = 'timeout';
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000);
    const s = await page.evaluate(() => {
      const host = document.querySelector('[data-fromgmail-ui]');
      const offered = !!document.getElementById('gmail-auth-autofill-suggestion') || (host && host.getAttribute('data-fromgmail-ui') === 'suggestion');
      const loading = !!document.getElementById('gmail-auth-autofill-loading') || (host && host.getAttribute('data-fromgmail-ui') === 'loading');
      return { offered, loading, visibility: document.visibilityState, url: location.origin + location.pathname };
    }).catch(() => ({}));
    if (s.offered) {
      const offeredAfter = Math.round((Date.now() - t0) / 1000);
      console.log('code offered after', offeredAfter, 's on', s.url);
      state = 'offered';
      const offered = await page.$$eval('#gmail-auth-autofill-suggestion .auth-code-button', bs => bs.map(b => b.dataset.code)).catch(() => []);
      // The sender line and any warning shown with the offer (no code).
      console.log('suggestion text:', await page.$$eval('#gmail-auth-autofill-suggestion .auth-suggestion-info, #gmail-auth-autofill-suggestion .auth-suggestion-warning', els => els.map(e => e.innerText.replace(/\s+/g, ' ').trim()).join(' | ')).catch(() => ''));
      if (process.env.FILL) {
        // Hold every request from the page first (never sent), so an
        // auto-submitting widget cannot sign in; then click the suggestion and
        // read the field(s) back.
        await page.route('**/*', () => {});
        await page.click('#gmail-auth-autofill-suggestion .auth-code-button');
        const read = () => page.evaluate(() => {
          const out = [];
          const walk = (root) => { root.querySelectorAll('input').forEach(i => { if (i.getClientRects().length && i.type !== 'email' && i.type !== 'hidden') out.push(i.value); }); root.querySelectorAll('*').forEach(el => el.shadowRoot && walk(el.shadowRoot)); };
          walk(document);
          return out.join('');
        });
        await page.waitForTimeout(250);
        const early = await read();
        await page.waitForTimeout(1500);
        const late = await read();
        console.log('filled on click; field(s) hold the offered code after 0.25 s:', early.includes(offered[0]), '| after 1.75 s:', late.includes(offered[0]));
      }
      // Check the newest offered code against the site's newest email (once
      // Gmail search has indexed it), printing only true/false.
      const q = encodeURIComponent(`(${SITES[site].senders.map(d => `from:${d}`).join(' OR ')}) newer_than:1d`);
      const api = (p) => fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${p}`, { headers: { Authorization: `Bearer ${TOKEN}` } }).then(r => r.json());
      let msg = null;
      for (let i = 0; i < 60 && !msg; i++) {
        const list = await api(`messages?maxResults=1&q=${q}`);
        const m = list.messages ? await api(`messages/${list.messages[0].id}?format=full`) : null;
        if (m && Number(m.internalDate) >= t0 - 5000) msg = m; else await new Promise(r => setTimeout(r, 3000));
      }
      const raw = msg ? JSON.stringify(msg.payload) : '';
      const decoded = [...raw.matchAll(/"data":"([^"]+)"/g)].map(m => Buffer.from(m[1], 'base64url').toString('utf8')).join(' ');
      const subject = msg?.payload.headers.find(h => h.name.toLowerCase() === 'subject')?.value || '';
      console.log(msg ? `newest offered code appears in the newest email from the site: ${offered.length > 0 && (subject + ' ' + decoded).replace(/[\s-]/g, '').includes(offered[0])}` : 'newest email not yet indexed by Gmail search; code check skipped');
      break;
    }
    if (Math.round((Date.now() - t0) / 1000) % 10 < 2) console.log('waiting…', JSON.stringify(s));
  }
  // Diagnostics snapshot from the background worker (no codes, no subjects).
  const diag = await ctx.serviceWorkers()[0].evaluate(() => globalThis.fromgmailDiagnostics ? globalThis.fromgmailDiagnostics() : null).catch(() => null);
  if (diag) console.log('diagnostics', JSON.stringify(diag));
  // Mask digits before screenshot so no real code is saved.
  await page.evaluate(() => {
    const scrub = (t) => t.replace(/[\w.+-]+@[\w.-]+/g, 'user@example.test').replace(/[A-Za-z0-9]/g, (c, i, str) => /\d/.test(c) ? '•' : c)
      .replace(/\b(?=\w*[A-Z]\w*[A-Z])\w{4,12}\b/g, m => '•'.repeat(m.length));
    const mask = (root) => root.querySelectorAll('*').forEach(el => el.childNodes.forEach(n => { if (n.nodeType === 3) n.textContent = scrub(n.textContent); }));
    document.querySelectorAll('.auth-code-button').forEach(b => { b.textContent = '•'.repeat((b.dataset.code || '').length || 6); });
    mask(document); document.querySelectorAll('input').forEach(i => { if (/\d/.test(i.value)) i.value = i.value.replace(/\d/g, '•'); });
  }).catch(() => {});
  if (!(process.env.FILL && state === 'offered')) await page.screenshot({ path: path.join(outDir, `${site}-${state}.png`) });
  console.log('RESULT', site, state);
  clearInterval(keep);
  await ctx.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
