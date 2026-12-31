// Unit tests for chrome-auth-autofill/background.js, run in a VM with a mocked
// chrome API and a stubbed Gmail API serving hand-written fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FIXTURES } from './fixtures/emails.mjs';

const SRC = readFileSync(new URL('../../chrome-auth-autofill/background.js', import.meta.url), 'utf8');
const PSL_SRC = readFileSync(new URL('../../chrome-auth-autofill/psl.js', import.meta.url), 'utf8');
const json = (v) => JSON.parse(JSON.stringify(v));

export function load({ token = 'tok', messages = [], failFirst = null } = {}) {
  const calls = { fetch: [], interactive: [], listener: null, removed: [], removedTokens: [], session: {}, sessionRemoved: [], localSets: [] };
  let tokenNow = token;
  const chrome = {
    runtime: { lastError: undefined, onMessage: { addListener: (fn) => { calls.listener = fn; } } },
    identity: {
      getAuthToken: (opts, cb) => { calls.interactive.push(opts.interactive); cb(tokenNow); },
      removeCachedAuthToken: (o, cb) => { calls.removedTokens.push(o.token); tokenNow = 'fresh'; cb(); },
      clearAllCachedAuthTokens: (cb) => cb(),
    },
    storage: {
      local: { remove: (k) => calls.removed.push(k), set: (v) => { calls.localSets.push(v); return Promise.resolve(); } },
      session: {
        get: async (k) => (k in calls.session ? { [k]: JSON.parse(JSON.stringify(calls.session[k])) } : {}),
        set: async (v) => { Object.assign(calls.session, JSON.parse(JSON.stringify(v))); },
        remove: async (k) => { calls.sessionRemoved.push(k); for (const key of [].concat(k)) delete calls.session[key]; },
      },
    },
  };
  const byId = Object.fromEntries(messages.map(m => [m.id, m]));
  let failures = failFirst ? failFirst.count : 0;
  const fetch = async (url, init = {}) => {
    calls.fetch.push({ url, init });
    if (url.startsWith('https://oauth2.googleapis.com/')) return { ok: true, json: async () => ({}) };
    assert.ok(url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/'), url);
    if (failures > 0) { failures -= 1; return { ok: false, status: failFirst.status, json: async () => ({}) }; }
    const u = new URL(url);
    if (u.pathname.endsWith('/messages')) {
      return { ok: true, json: async () => ({ messages: messages.map(m => ({ id: m.id, threadId: m.id })) }) };
    }
    const id = u.pathname.split('/').pop();
    const m = byId[id];
    if (m && u.searchParams.get('format') === 'metadata') {
      const keep = u.searchParams.getAll('metadataHeaders').map(h => h.toLowerCase());
      const headers = m.payload.headers.filter(h => keep.includes(h.name.toLowerCase()));
      return { ok: true, json: async () => ({ id: m.id, labelIds: m.labelIds, internalDate: m.internalDate, payload: { headers } }) };
    }
    if (m && u.searchParams.get('format') === 'full') return { ok: true, json: async () => m };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const ctx = vm.createContext({ chrome, fetch, console, atob, URL, Date, Math, Promise, Set, Map, Array, Object, String, parseInt, encodeURIComponent, TextDecoder, Uint8Array, Error });
  ctx.importScripts = (file) => { assert.equal(file, 'psl.js'); vm.runInContext(PSL_SRC, ctx); };
  vm.runInContext(SRC, ctx);
  return { ctx, calls };
}

const send = (calls, msg, sender = {}) => new Promise((resolve) => calls.listener(msg, sender, resolve));
const lookup = async (site, fixtures, opts = {}) => {
  const { ctx, calls } = load({ messages: fixtures.map(f => FIXTURES[f]()), ...opts });
  const res = await send(calls, { action: 'findCodes', domain: site, afterTimestamp: Date.now() - 300000, expectedLength: opts.expectedLength || 0, expectedCharset: opts.expectedCharset || null, pageProviders: opts.pageProviders || [], mode: opts.mode, unmatchedAfter: opts.unmatchedAfter });
  return { res: json(res), ctx, calls };
};
const codesOf = (res) => res.map(r => r.codes[0]);

// --- Code extraction -------------------------------------------------------

test('extracts codes from typical sign-in emails and ignores other numbers', () => {
  const { ctx } = load();
  const cases = [
    ['Your code', 'Use 482913 to sign in. Ref 12345, year 2026.', '482913'],
    ['Sign in', 'Your verification code is 731 904.', '731904'],
    ['Sign in', 'Order #448812 total $1299.00\nYour login code: 650213', '650213'],
    ['Security', 'Call +1 800 555 0199 if this was not you. Code: 274011', '274011'],
    ['Code', 'font-size: 16px; color: 333333; your code is 918273', '918273'],
    ['Welcome to our 2026 plan', 'Visit https://example.test/a/882931 today', null],
    ['Receipt', 'Total 482913', null],
  ];
  for (const [subject, body, expected] of cases) {
    assert.equal(ctx.extractCode(subject, body), expected, `${subject} / ${body}`);
  }
});

test('expected field length picks between candidates', () => {
  const { ctx } = load();
  const body = 'Your security code is 40718259. Backup code 512093.';
  assert.equal(ctx.extractCode('Security code', body, 8), '40718259');
  assert.equal(ctx.extractCode('Security code', body, 6), '512093');
});

test('reads HTML-only, nested multipart and UTF-8 messages', () => {
  const { ctx } = load();
  assert.deepEqual(json(ctx.extractCodes(FIXTURES.htmlOnly())), ['582916']);
  assert.deepEqual(json(ctx.extractCodes(FIXTURES.nested())), ['306175']);
  assert.match(ctx.getMessageText(FIXTURES.nested().payload), /one-time passcode/);
  assert.deepEqual(json(ctx.extractCodes(FIXTURES.utf8())), ['284615']);
  assert.match(ctx.getMessageText(FIXTURES.utf8().payload), /código/);
});

test('HTML text conversion drops styles and decodes entities', () => {
  const { ctx } = load();
  const text = ctx.htmlToText('<head><style>p{color:#333333}</style></head><p>Code&nbsp;is&#58; <b>1&#8203;2&#8203;3</b>&amp;</p>');
  assert.equal(text.includes('333333'), false);
  assert.match(text, /Code is: 123&/);
  assert.match(ctx.htmlToText('<td><span>4</span><span>1</span><span>7</span></td><td>x</td>'), /^417\nx$/);
});

// --- Sender matching ----------------------------------------------------------

test('matchReason: same site, same company, sending services, and rejections', () => {
  const { ctx } = load();
  const m = (from, site, subject = '', body = '') => ctx.matchReason(from, site, subject, body);
  assert.equal(m('noreply.github.com', 'github.com'), 'same-domain');
  assert.equal(m('tm.openai.com', 'chatgpt.com'), 'same-company');
  assert.equal(m('tm.openai.com', 'auth.openai.com'), 'same-domain');
  assert.equal(m('mail.anthropic.com', 'claude.ai'), 'same-company');
  assert.equal(m('mail.examplebank.co.uk', 'online.examplebank.co.uk'), 'same-domain');
  assert.equal(m('mail.otherbank.co.uk', 'online.examplebank.co.uk'), null);
  // Embedded sign-in provider: only when the page loads it and the email names the brand.
  const onPage = { pageProviders: ['dynamic'], senderName: 'Tapestry' };
  assert.equal(ctx.matchReason('notifications.dynamicauth.com', 'app.tapestry.dev', 'Tapestry login code', '', onPage), 'provider-on-page-names-brand');
  assert.equal(ctx.matchReason('notifications.dynamicauth.com', 'app.tapestry.dev', 'Tapestry login code', '', { senderName: 'Tapestry' }), null);
  assert.equal(ctx.matchReason('notifications.dynamicauth.com', 'app.tapestry.dev', 'Other login code', '', { pageProviders: ['dynamic'], senderName: 'Other' }), null);
  // Strict: the page's registrable label must be named exactly. Prefix,
  // suffix and hyphen look-alikes embedding the same provider never match.
  for (const lookalike of ['trytapestry.dev', 'usetapestry.dev', 'gettapestry.com', 'tapestryapp.dev', 'tapestryhq.com', 'tapestry-login.com', 'login-tapestry.com', 'tapestry.dev.evil.example']) {
    assert.equal(ctx.matchReason('notifications.dynamicauth.com', lookalike, 'Tapestry login code', '', onPage), null, lookalike);
  }
  // Known residual case: the same label under another top-level domain.
  assert.equal(ctx.matchReason('notifications.dynamicauth.com', 'tapestry.xyz', 'Tapestry login code', '', onPage), 'provider-on-page-names-brand');
  // Provider email that names the site's full domain matches even without page evidence.
  assert.equal(ctx.matchReason('auth.privy.io', 'app.tapestry.dev', 'Code', 'Sign in to tapestry.dev', {}), 'provider-names-site-domain');
  // Mail transport: only with the site's full domain in the email.
  assert.equal(m('em123.sendgrid.net', 'shop-example.io', 'Your code', 'Sign in at shop-example.io'), 'mail-service-names-site-domain');
  assert.equal(m('em123.sendgrid.net', 'shop-example.io', 'Your Shop code', 'Sign in to Shop'), null);
  // Look-alike sites never receive a real company's codes.
  assert.equal(m('tm.openai.com', 'openai.example'), null);
  assert.equal(m('noreply.github.com', 'github.xyz'), null);
  assert.equal(m('linkedin.com', 'github.com'), null);
  // A personal mailbox is not Google.
  assert.equal(m('gmail.com', 'accounts.google.com'), null);
});

// --- Full lookups through the message handler -----------------------------------

test('OpenAI: code offered on chatgpt.com and auth.openai.com, not on look-alikes', async () => {
  assert.deepEqual(codesOf((await lookup('chatgpt.com', ['openai'])).res), ['417382']);
  assert.deepEqual(codesOf((await lookup('auth.openai.com', ['openai'])).res), ['417382']);
  assert.deepEqual(codesOf((await lookup('openai-login.example', ['openai'])).res), []);
});

test('finds the right email among unrelated recent mail', async () => {
  const all = ['newsletter', 'personal', 'espOther', 'sent', 'openai', 'htmlOnly', 'split', 'esp', 'nested', 'eight', 'utf8'];
  const expect = {
    'acme-example.com': ['582916'],
    'shop-example.io': ['731904'],
    'app.tapestry.dev': [],
    'online.examplebank.co.uk': ['306175'],
    'cloud-example.dev': ['40718259'],
    'tienda-example.es': ['284615'],
    'accounts.google.com': [],
    'unrelated.example': [],
  };
  for (const [site, codes] of Object.entries(expect)) {
    assert.deepEqual(codesOf((await lookup(site, all)).res), codes, site);
  }
});

test('lists recent messages without a search query and never asks interactively', async () => {
  const { calls } = await lookup('chatgpt.com', ['openai']);
  const list = calls.fetch.find(c => new URL(c.url).pathname.endsWith('/messages'));
  assert.equal(new URL(list.url).searchParams.has('q'), false);
  assert.deepEqual(calls.interactive, [false]);
});

test('messages are fetched once and served from cache on later polls', async () => {
  const { ctx, calls } = load({ messages: [FIXTURES.openai()] });
  await ctx.findCodesForDomain('chatgpt.com');
  await ctx.findCodesForDomain('chatgpt.com');
  const urls = calls.fetch.map(c => c.url).filter(u => u.includes('/messages/openai1'));
  assert.equal(urls.length, 2);
  assert.match(urls[0], /format=metadata&metadataHeaders=From&fields=labelIds,internalDate,payload\/headers$/);
  assert.match(urls[1], /format=full$/);
});

test('only headers are fetched for mail that cannot be from the site', async () => {
  const { res, calls } = await lookup('chatgpt.com', ['newsletter', 'personal', 'espOther', 'htmlOnly', 'split', 'openai', 'esp']);
  assert.deepEqual(codesOf(res), ['417382']);
  const full = calls.fetch.map(c => new URL(c.url)).filter(u => u.searchParams.get('format') === 'full').map(u => u.pathname.split('/').pop());
  // Only openai1 (same company). Provider mail (esp1, esp2) is not opened: the page loads no provider.
  assert.deepEqual(full.sort(), ['openai1']);
  const meta = calls.fetch.map(c => new URL(c.url)).filter(u => u.searchParams.get('format') === 'metadata');
  assert.ok(meta.every(u => JSON.stringify(u.searchParams.getAll('metadataHeaders')) === '["From"]'));
});

test('the message list is fetched at most once per interval across tabs', async () => {
  const { ctx, calls } = load({ messages: [FIXTURES.openai()] });
  await Promise.all([ctx.findCodesForDomain('chatgpt.com'), ctx.findCodesForDomain('github.com'), ctx.findCodesForDomain('acme-example.com')]);
  await ctx.findCodesForDomain('chatgpt.com');
  const lists = calls.fetch.filter(c => new URL(c.url).pathname.endsWith('/messages'));
  assert.equal(lists.length, 1);
});

test('emails older than the window and sent mail are skipped', async () => {
  const old = FIXTURES.openai(); old.internalDate = String(Date.now() - 4 * 60000);
  const { ctx } = load({ messages: [old, FIXTURES.sent()] });
  assert.equal((await ctx.findCodesForDomain('chatgpt.com', Date.now() - 60000)).length, 0);
  assert.equal((await ctx.findCodesForDomain('acme-example.com', Date.now() - 60000)).length, 0);
});

test('an expired token (401) is dropped and the lookup retried once', async () => {
  const { res, calls } = await lookup('chatgpt.com', ['openai'], { failFirst: { status: 401, count: 1 } });
  assert.deepEqual(codesOf(res), ['417382']);
  assert.deepEqual(calls.removedTokens, ['tok']);
  assert.deepEqual(calls.interactive, [false, false]);
});

test('not connected: returns [] without network calls', async () => {
  const { ctx, calls } = load({ token: null });
  assert.deepEqual(json(await ctx.findCodesForDomain('github.com')), []);
  assert.equal(calls.fetch.length, 0);
  assert.equal(ctx.getDiagnostics('github.com').result, 'not-connected');
});

// --- Diagnostics ----------------------------------------------------------------

test('diagnostics explain each outcome and never contain codes or subjects', async () => {
  const all = ['newsletter', 'openai', 'esp'];
  const outcomes = {
    'chatgpt.com': 'code-found',
    'acme-example.com': 'matched-but-no-code',
    'unrelated.example': 'no-matching-sender',
  };
  for (const [site, result] of Object.entries(outcomes)) {
    const { calls } = await lookup(site, all);
    const d = await send(calls, { action: 'getDiagnostics', domain: site });
    assert.equal(d.result, result, site);
    assert.equal(d.messagesInWindow, 3);
    const text = JSON.stringify(d);
    for (const secret of ['417382', '662190', 'ChatGPT code', 'Tapestry', 'roadmap', 'noreply', '@']) {
      assert.equal(text.includes(secret), false, `${site} diagnostics leak ${secret}`);
    }
  }
  const empty = await lookup('chatgpt.com', []);
  assert.equal((await send(empty.calls, { action: 'getDiagnostics', domain: 'chatgpt.com' })).result, 'no-recent-mail');
  const failing = await lookup('chatgpt.com', ['openai'], { failFirst: { status: 403, count: 5 } });
  assert.equal((await send(failing.calls, { action: 'getDiagnostics', domain: 'chatgpt.com' })).result, 'gmail-api-403');
});

// --- Connect / disconnect -------------------------------------------------------

test('disconnect revokes the token via POST and clears stored state and memory', async () => {
  const { ctx, calls } = load({ messages: [FIXTURES.openai()] });
  await ctx.findCodesForDomain('chatgpt.com');
  const res = await send(calls, { action: 'disconnect' });
  assert.equal(res.disconnected, true);
  const revoke = calls.fetch.find(c => c.url === 'https://oauth2.googleapis.com/revoke');
  assert.equal(revoke.init.method, 'POST');
  assert.equal(revoke.init.body, 'token=tok');
  assert.equal(JSON.stringify(calls.removed), JSON.stringify([['authCached', 'recentFills']]));
  assert.equal(ctx.getDiagnostics('chatgpt.com'), null);
});

// --- Page fills for the popup's Recent list -----------------------------------

const tabSender = (url) => ({ id: 'ext', tab: { id: 7, url }, url });

test('a page fill records only the tab hostname and time, in session storage', async () => {
  const { calls } = load();
  const before = Date.now();
  const res = await send(calls, { action: 'codeFilled', code: '417382', subject: 'Your code', sender: 'noreply@openai.com' }, tabSender('https://auth.openai.com/email-verification?x=1'));
  assert.equal(res.ok, true);
  const list = calls.session.recentPageFills;
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(), ['domain', 'timestamp']);
  assert.equal(list[0].domain, 'auth.openai.com');
  assert.ok(list[0].timestamp >= before && list[0].timestamp <= Date.now());
  const text = JSON.stringify(calls.session);
  for (const secret of ['417382', 'Your code', 'noreply', 'openai.com/email', '?x=1']) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(calls.localSets, [], 'nothing new written to chrome.storage.local');
});

test('page fills are kept newest first and capped at 5', async () => {
  const { calls } = load();
  for (let i = 1; i <= 7; i++) await send(calls, { action: 'codeFilled' }, tabSender(`https://site${i}.example/login`));
  assert.deepEqual(calls.session.recentPageFills.map(e => e.domain), ['site7.example', 'site6.example', 'site5.example', 'site4.example', 'site3.example']);
});

test('concurrent page fills are all recorded', async () => {
  const { calls } = load();
  await Promise.all([1, 2, 3].map(i => send(calls, { action: 'codeFilled' }, tabSender(`https://c${i}.example/`))));
  assert.equal(calls.session.recentPageFills.length, 3);
});

test('a fill message without a web page tab records nothing', async () => {
  const { calls } = load();
  for (const sender of [{}, { id: 'ext', url: 'chrome-extension://x/popup.html' }, tabSender('chrome://settings/'), tabSender('not a url')]) {
    assert.equal((await send(calls, { action: 'codeFilled' }, sender)).ok, false);
  }
  assert.equal('recentPageFills' in calls.session, false);
});

test('looking up codes (an offer) records no page fill', async () => {
  const { calls } = await lookup('chatgpt.com', ['openai']);
  assert.equal('recentPageFills' in calls.session, false);
});

test('disconnect clears page fills in session storage as well as stored state', async () => {
  const { calls } = load();
  await send(calls, { action: 'codeFilled' }, tabSender('https://auth.openai.com/'));
  assert.equal(calls.session.recentPageFills.length, 1);
  await send(calls, { action: 'disconnect' });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(JSON.stringify(calls.removed), JSON.stringify([['authCached', 'recentFills']]));
  assert.deepEqual(calls.sessionRemoved, ['recentPageFills']);
  assert.equal('recentPageFills' in calls.session, false);
});

test('only the authenticate action requests an interactive token', async () => {
  const { calls } = load();
  await send(calls, { action: 'authenticate' });
  assert.deepEqual(calls.interactive, [true]);
});

test('accepts the object form of getAuthToken results', async () => {
  const { ctx, calls } = load({ messages: [FIXTURES.openai()] });
  const orig = vm.runInContext('chrome.identity.getAuthToken', ctx);
  vm.runInContext('chrome', ctx).identity.getAuthToken = (o, cb) => orig(o, (t) => cb({ token: t, grantedScopes: [] }));
  assert.deepEqual(codesOf(json(await ctx.findCodesForDomain('chatgpt.com'))), ['417382']);
  assert.ok(calls.fetch.length > 0);
});

// --- Embedded sign-in providers and letter codes -------------------------------

test('provider-sent code is offered only on a page that loads that provider', async () => {
  assert.deepEqual(codesOf((await lookup('app.tapestry.dev', ['providerForSite'], { pageProviders: ['dynamic'] })).res), ['604217']);
  assert.deepEqual(codesOf((await lookup('app.tapestry.dev', ['providerForSite'], { pageProviders: [] })).res), []);
  assert.deepEqual(codesOf((await lookup('app.tapestry.dev', ['providerForSite'], { pageProviders: ['privy'] })).res), []);
  assert.deepEqual(codesOf((await lookup('tapestry-login.com', ['providerForSite'], { pageProviders: ['dynamic'] })).res), []);
  assert.deepEqual(codesOf((await lookup('trytapestry.dev', ['providerForSite'], { pageProviders: ['dynamic'] })).res), []);
  assert.deepEqual(codesOf((await lookup('tapestryapp.dev', ['providerForSite'], { pageProviders: ['dynamic'] })).res), []);
  // Unknown provider ids from the page are ignored.
  const { calls } = await lookup('app.tapestry.dev', ['providerForSite'], { pageProviders: ['evil'] });
  assert.equal((await send(calls, { action: 'getDiagnostics', domain: 'app.tapestry.dev' })).pageProviders.length, 0);
});

test('letter codes: Notion- and Linear-style codes are found', async () => {
  assert.deepEqual(codesOf((await lookup('www.notion.so', ['notionLike'])).res), ['QwertZ']);
  assert.deepEqual(codesOf((await lookup('linear.app', ['linearLike'])).res), ['KQPV7RHMWD']);
  assert.deepEqual(codesOf((await lookup('linear.app', ['linearLike'], { expectedLength: 10 })).res), ['KQPV7RHMWD']);
});

test('letter codes are not offered to a digits-only field', async () => {
  assert.deepEqual(codesOf((await lookup('www.notion.so', ['notionLike'], { expectedCharset: 'digits' })).res), []);
});

test('ordinary words, names, references and tracking IDs are not offered as codes', async () => {
  const { ctx } = load();
  const none = [
    ['Your order has shipped', 'Hi Jordan Smith,\nOrder Reference: AB12CD34EF\nTracking: 1Z999AA10123456784\nThanks for shopping with ACME!'],
    ['New sign-in to your account', 'IMPORTANT: A new login to your ACME account was detected. No ACTION is REQUIRED.'],
    ['Verify your email', 'Hello Alexander, please verify your email for Northwind. Welcome aboard!'],
    ['Security alert', 'Your verification settings changed on MacBook-Pro. Reference: INC-48213.'],
    ['Your code', 'Parcel RR123456785GB is on its way. Confirmation number: XK29PL.'],
    ['Login code', 'Visit https://example.test/login/AbCdEf12 to continue.'],
  ];
  for (const [subject, body] of none) assert.equal(ctx.extractCode(subject, body), null, `${subject} / ${body}`);
  assert.deepEqual(codesOf((await lookup('shop-example.io', ['shipping'])).res), []);
  assert.deepEqual(codesOf((await lookup('acme-example.com', ['noticeOnly'])).res), []);
});

test('digit codes still win over nearby letter tokens', () => {
  const { ctx } = load();
  assert.equal(ctx.extractCode('Your ACME code', 'Your ACME verification code is 482913. Ref XK29PL.'), '482913');
  assert.equal(ctx.extractCode('Sign in', 'Use code: A7K2QX to sign in to Northwind.'), 'A7K2QX');
});

test('diagnostics say why a provider email was not matched', async () => {
  const notLoaded = await lookup('app.tapestry.dev', ['providerForSite'], { pageProviders: [] });
  const d1 = await send(notLoaded.calls, { action: 'getDiagnostics', domain: 'app.tapestry.dev' });
  assert.match(d1.messages[0].matched, /this page does not load dynamic/);
  const lookalike = await lookup('trytapestry.dev', ['providerForSite'], { pageProviders: ['dynamic'] });
  const d2 = await send(lookalike.calls, { action: 'getDiagnostics', domain: 'trytapestry.dev' });
  assert.match(d2.messages[0].matched, /does not name this site's exact name/);
  assert.equal(JSON.stringify(d2).includes('604217'), false);
});

test('result carries the sender name so the suggestion can show who the email is from', async () => {
  const { res } = await lookup('app.tapestry.dev', ['providerForSite'], { pageProviders: ['dynamic'] });
  assert.equal(res[0].senderName, 'Tapestry');
  assert.equal(res[0].senderDomain, 'notifications.dynamicauth.com');
});

// --- Registrable domains (bundled Public Suffix List) ---------------------------

test('PSL: unrelated sites under multi-part country endings never match each other', () => {
  const { ctx } = load();
  const pairs = [
    ['mail.alphabank.com.au', 'login.betashop.com.au'],
    ['noreply.alpha.co.jp', 'www.beta.co.jp'],
    ['contato.alpha.com.br', 'entrar.beta.com.br'],
    ['alerts.alpha.co.in', 'auth.beta.co.in'],
    ['no-reply.alpha.co.za', 'secure.beta.co.za'],
    ['mail.alpha.co.ke', 'login.beta.co.ke'],          // not on the old hand-made list
    ['mail.alpha.com.ng', 'login.beta.com.ng'],
    ['mail.alpha.ac.uk', 'login.beta.ac.uk'],
    ['mail.alpha.gov.au', 'login.beta.gov.au'],
  ];
  for (const [sender, site] of pairs) {
    assert.equal(ctx.matchReason(sender, site), null, `${sender} vs ${site}`);
  }
});

test('PSL: customers of shared hosting domains never match each other', () => {
  const { ctx } = load();
  for (const host of ['github.io', 'vercel.app', 'pages.dev', 'netlify.app', 'web.app', 'herokuapp.com', 'firebaseapp.com', 'myshopify.com', 'blogspot.com', 'appspot.com']) {
    assert.equal(ctx.getBaseDomain(`alice.${host}`), `alice.${host}`, host);
    assert.equal(ctx.matchReason(`noreply.alice.${host}`, `bob.${host}`), null, host);
    assert.equal(ctx.matchReason(`noreply.alice.${host}`, `login.alice.${host}`), 'same-domain', host);
  }
  // A customer site is not the hosting company.
  assert.equal(ctx.matchReason('noreply.github.com', 'alice.github.io'), null);
  assert.equal(ctx.matchReason('mailer.shopify.com', 'evil.myshopify.com'), null);
  assert.equal(ctx.matchReason('aws-verification.amazon.com', 'mybucket.s3.amazonaws.com'), null);
});

test('PSL: ordinary .com, .co.uk and subdomain cases still match', () => {
  const { ctx } = load();
  assert.equal(ctx.getBaseDomain('accounts.example.co.uk'), 'example.co.uk');
  assert.equal(ctx.getBaseDomain('a.b.c.example.com'), 'example.com');
  assert.equal(ctx.getBaseDomain('example.com.'), 'example.com');
  assert.equal(ctx.matchReason('noreply.github.com', 'github.com'), 'same-domain');
  assert.equal(ctx.matchReason('mail.examplebank.co.uk', 'online.examplebank.co.uk'), 'same-domain');
  assert.equal(ctx.matchReason('mail.alpha.com.au', 'secure.alpha.com.au'), 'same-domain');
  assert.equal(ctx.matchReason('tm.openai.com', 'chatgpt.com'), 'same-company');
  assert.equal(ctx.matchReason('accountprotection.microsoft.com', 'login.live.com'), 'same-company');
  assert.equal(ctx.matchReason('amazon.co.uk', 'www.amazon.com'), 'same-company');
});

test('PSL: wildcard and exception rules', () => {
  const { ctx } = load();
  // "*.ck" with "!www.ck"; "*.kawasaki.jp" with "!city.kawasaki.jp".
  assert.equal(ctx.getBaseDomain('shop.example.ck'), 'shop.example.ck');
  assert.equal(ctx.getBaseDomain('www.ck'), 'www.ck');
  assert.equal(ctx.getBaseDomain('a.www.ck'), 'www.ck');
  assert.equal(ctx.getBaseDomain('x.city.kawasaki.jp'), 'city.kawasaki.jp');
  assert.equal(ctx.getBaseDomain('a.b.c.kawasaki.jp'), 'b.c.kawasaki.jp');
  // A public suffix on its own, unknown endings, IP addresses.
  assert.equal(ctx.getBaseDomain('github.io'), 'github.io');
  assert.equal(ctx.getBaseDomain('foo.bar.notarealtld'), 'bar.notarealtld');
  assert.equal(ctx.getBaseDomain('192.168.1.10'), '192.168.1.10');
  // Internationalised rules are stored as punycode, as URL parsing gives them.
  assert.equal(ctx.getBaseDomain('shop.example.xn--p1ai'), 'example.xn--p1ai');
  assert.match(vm.runInContext('PUBLIC_SUFFIX_LIST_VERSION', ctx), /^20\d\d-/);
});

test('user-made pages on a company domain are not the company', () => {
  const { ctx } = load();
  for (const site of ['sites.google.com', 'docs.google.com', 'script.google.com', 'forms.office.com']) {
    assert.equal(ctx.matchReason('accounts.google.com', site), null, site);
    assert.equal(ctx.matchReason('accountprotection.microsoft.com', site), null, site);
  }
  assert.equal(ctx.matchReason('accounts.google.com', 'accounts.google.com'), 'same-domain');
  assert.equal(ctx.matchReason('accountprotection.microsoft.com', 'login.microsoftonline.com'), 'same-company');
});


// --- Field mode: fresh codes offered unless blocked ------------------------------

const fieldLookup = (site, fixtures, opts = {}) => lookup(site, fixtures, { ...opts, mode: 'field' });
const fullFetches = (calls) => calls.fetch.filter(c => c.url.includes('format=full')).map(c => new URL(c.url).pathname.split('/').pop());

test('field mode offers a shared-sender code on an unrelated page, marked unmatched with the sender', async () => {
  const { res } = await fieldLookup('fellows.example-foundation.org', ['hostedShared']);
  assert.deepEqual(codesOf(res), ['730418']);
  assert.equal(res[0].matched, false);
  assert.equal(res[0].senderDomain, 'workos-mail.com');
  assert.equal(res[0].senderName, 'Northwind Fellows');
  assert.equal(res[0].site, 'example-foundation.org');
});

test('site mode (popup) keeps the strict rule: no unmatched codes', async () => {
  const { res } = await lookup('fellows.example-foundation.org', ['hostedShared']);
  assert.deepEqual(res, []);
});

test('field mode offers an unknown own-domain sender unmatched', async () => {
  const { res } = await fieldLookup('app.other-site.test', ['ownDomainOther']);
  assert.deepEqual(codesOf(res), ['518230']);
  assert.equal(res[0].matched, false);
});

test('a matching sender wins over a newer unmatched code', async () => {
  const older = { ...FIXTURES.htmlOnly(), internalDate: String(Date.now() - 4 * 60000) };
  const newer = { ...FIXTURES.hostedShared(), internalDate: String(Date.now() - 20000) };
  const { calls } = load({ messages: [newer, older] });
  const res = json(await send(calls, { action: 'findCodes', domain: 'login.acme-example.com', afterTimestamp: Date.now() - 300000, mode: 'field' }));
  assert.deepEqual(res.map(r => [r.codes[0], r.matched]), [['582916', true], ['730418', false]]);
});

test('with no matching sender, the newest unmatched code comes first', async () => {
  const { res } = await fieldLookup('unrelated.example', ['ownDomainOther', 'hostedShared']);
  assert.deepEqual(codesOf(res), ['730418', '518230']);
});

test('field mode never offers codes from well-known sites, personal mailboxes or on user-content pages', async () => {
  const phish = await fieldLookup('chatgpt-login.example', ['openai']);
  assert.deepEqual(phish.res, []);
  assert.deepEqual(fullFetches(phish.calls), [], 'blocked sender: body not opened');
  const friend = await fieldLookup('unrelated.example', ['personal']);
  assert.deepEqual(friend.res, []);
  assert.deepEqual(fullFetches(friend.calls), []);
  const userContent = await fieldLookup('sites.google.com', ['hostedShared']);
  assert.deepEqual(userContent.res, []);
  assert.deepEqual(fullFetches(userContent.calls), []);
  const d = await send(phish.calls, { action: 'getDiagnostics', domain: 'chatgpt-login.example' });
  assert.equal(d.messages[0].matched, 'blocked: openai.com is another site');
});

test('field mode opens only fresh, incoming, unblocked messages', async () => {
  const { calls } = await fieldLookup('unrelated.example', ['hostedShared', 'hostedOld', 'sent', 'openai', 'personal', 'ownDomainOther']);
  assert.deepEqual(fullFetches(calls).sort(), ['hosted1', 'own1']);
});

test('field mode never offers a code from mail that does not read like a code email', async () => {
  const { res } = await fieldLookup('unrelated.example', ['shipping', 'noticeOnly', 'newsletter']);
  assert.deepEqual(res, []);
});


test('field mode skips unmatched codes that arrived before the code field appeared, without opening them', async () => {
  const fieldSeen = Date.now() - 30000; // field appeared 30 s ago; hostedShared arrived 60 s ago
  const early = await fieldLookup('unrelated.example', ['hostedShared'], { unmatchedAfter: fieldSeen - 10000 });
  assert.deepEqual(early.res, []);
  assert.deepEqual(fullFetches(early.calls), []);
  const d = await send(early.calls, { action: 'getDiagnostics', domain: 'unrelated.example' });
  assert.equal(d.messages[0].matched, 'no: arrived before the code field appeared');
  // A matching sender is not subject to that limit.
  const matched = await fieldLookup('login.acme-example.com', ['htmlOnly'], { unmatchedAfter: Date.now() });
  assert.deepEqual(codesOf(matched.res), ['582916']);
  // Within the minute's slack it is offered.
  const ok = await fieldLookup('unrelated.example', ['hostedShared'], { unmatchedAfter: Date.now() - 90000 });
  assert.deepEqual(codesOf(ok.res), ['730418']);
});
