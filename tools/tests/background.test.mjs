// Unit tests for chrome-auth-autofill/background.js, run in a VM with a mocked chrome API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../chrome-auth-autofill/background.js', import.meta.url), 'utf8');
const b64url = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');

function email({ id, from, subject, body, minutesAgo = 1 }) {
  return {
    id,
    internalDate: String(Date.now() - minutesAgo * 60000),
    payload: {
      headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }],
      body: { data: b64url(body) },
    },
  };
}

function load({ token = 'tok', messages = [] } = {}) {
  const calls = { fetch: [], interactive: [], listener: null, removed: [] };
  const chrome = {
    runtime: { lastError: undefined, onMessage: { addListener: (fn) => { calls.listener = fn; } } },
    identity: {
      getAuthToken: (opts, cb) => { calls.interactive.push(opts.interactive); cb(token); },
      removeCachedAuthToken: (_o, cb) => cb(),
      clearAllCachedAuthTokens: (cb) => cb(),
    },
    storage: { local: { remove: (k) => calls.removed.push(k) } },
  };
  const byId = Object.fromEntries(messages.map(m => [m.id, m]));
  const fetch = async (url, init = {}) => {
    calls.fetch.push({ url, init });
    const u = new URL(url);
    if (u.pathname.endsWith('/messages')) {
      return { ok: true, json: async () => ({ messages: messages.map(m => ({ id: m.id })) }) };
    }
    const id = u.pathname.split('/').pop();
    if (byId[id]) return { ok: true, json: async () => byId[id] };
    return { ok: true, json: async () => ({}) };
  };
  const ctx = vm.createContext({ chrome, fetch, console, atob, URL, Date, Math, Promise, Set, Map, Array, Object, String, parseInt, encodeURIComponent });
  vm.runInContext(SRC, ctx);
  return { ctx, calls };
}

test('extractCodes picks the 6-digit code and ignores other numbers', () => {
  const { ctx } = load();
  const e = email({ id: 'a', from: 'x@github.com', subject: 'Your code', body: 'Use 482913 to sign in. Ref 12345, year 2026.' });
  assert.deepEqual([...ctx.extractCodes(e)], ['482913']);
});

test('domainsMatch: same base domain matches, unrelated domain does not', () => {
  const { ctx } = load();
  assert.equal(ctx.domainsMatch('noreply.github.com', 'github.com'), true);
  assert.equal(ctx.domainsMatch('linkedin.com', 'github.com'), false);
});

test('domainsMatch: trusted auth sender matches only when the brand is mentioned', () => {
  const { ctx } = load();
  assert.equal(ctx.domainsMatch('notifications.dynamicauth.com', 'app.usetapestry.dev', 'Your Tapestry code', ''), true);
  assert.equal(ctx.domainsMatch('notifications.dynamicauth.com', 'app.usetapestry.dev', 'Your Other code', ''), false);
});

test('findCodesForDomain never asks for an interactive token', async () => {
  const { ctx, calls } = load({ messages: [email({ id: 'm1', from: 'GitHub <noreply@github.com>', subject: 'Code', body: 'Code: 731904' })] });
  const res = await ctx.findCodesForDomain('github.com', Date.now() - 300000);
  assert.equal(res.length, 1);
  assert.deepEqual([...res[0].codes], ['731904']);
  assert.deepEqual(calls.interactive, [false]);
});

test('findCodesForDomain returns [] without network calls when not connected', async () => {
  const { ctx, calls } = load({ token: null });
  assert.deepEqual([...await ctx.findCodesForDomain('github.com')], []);
  assert.equal(calls.fetch.length, 0);
});

test('messages are fetched once and served from cache on later polls', async () => {
  const { ctx, calls } = load({ messages: [email({ id: 'm1', from: 'noreply@github.com', subject: 'x', body: '731904' })] });
  await ctx.findCodesForDomain('github.com');
  await ctx.findCodesForDomain('github.com');
  const detailCalls = calls.fetch.filter(c => c.url.includes('/messages/m1'));
  assert.equal(detailCalls.length, 1);
});

test('emails older than afterTimestamp are skipped', async () => {
  const { ctx } = load({ messages: [email({ id: 'old', from: 'noreply@github.com', subject: 'x', body: '731904', minutesAgo: 4 })] });
  assert.equal((await ctx.findCodesForDomain('github.com', Date.now() - 60000)).length, 0);
});

test('disconnect revokes the token via POST and clears stored state', async () => {
  const { calls } = load();
  const res = await new Promise((resolve) => calls.listener({ action: 'disconnect' }, {}, resolve));
  assert.equal(res.disconnected, true);
  const revoke = calls.fetch.find(c => c.url === 'https://oauth2.googleapis.com/revoke');
  assert.equal(revoke.init.method, 'POST');
  assert.equal(revoke.init.body, 'token=tok');
  assert.equal(JSON.stringify(calls.removed), JSON.stringify([['authCached', 'recentFills']]));
});

test('only the authenticate action requests an interactive token', async () => {
  const { calls } = load();
  await new Promise((resolve) => calls.listener({ action: 'authenticate' }, {}, resolve));
  assert.deepEqual(calls.interactive, [true]);
});
