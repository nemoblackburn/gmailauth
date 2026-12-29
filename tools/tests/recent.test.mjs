// Unit tests for chrome-auth-autofill/recent.js (the popup's Recent list).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../chrome-auth-autofill/recent.js', import.meta.url), 'utf8');
const load = () => { const ctx = vm.createContext({}); vm.runInContext(SRC, ctx); return ctx; };
const plain = (v) => JSON.parse(JSON.stringify(v));

test('merges copies and page fills newest first, tagged by source, capped at 5', () => {
  const { mergeRecent } = load();
  const copied = [{ domain: 'a.example', timestamp: 500 }, { domain: 'b.example', timestamp: 100 }];
  const filled = [{ domain: 'c.example', timestamp: 900 }, { domain: 'd.example', timestamp: 300 }, { domain: 'e.example', timestamp: 200 }, { domain: 'f.example', timestamp: 50 }];
  assert.deepEqual(plain(mergeRecent(copied, filled)), [
    { domain: 'c.example', timestamp: 900, source: 'filled' },
    { domain: 'a.example', timestamp: 500, source: 'copied' },
    { domain: 'd.example', timestamp: 300, source: 'filled' },
    { domain: 'e.example', timestamp: 200, source: 'filled' },
    { domain: 'b.example', timestamp: 100, source: 'copied' },
  ]);
});

test('labels are true to the source', () => {
  const { recentLabel } = load();
  assert.equal(recentLabel({ source: 'filled' }), 'Filled');
  assert.equal(recentLabel({ source: 'copied' }), 'Copied');
});

test('keeps only site and time, and drops malformed entries', () => {
  const { mergeRecent } = load();
  const merged = plain(mergeRecent([{ domain: 'a.example', timestamp: 1, code: '123456' }, null, { domain: 5 }], undefined));
  assert.deepEqual(merged, [{ domain: 'a.example', timestamp: 1, source: 'copied' }]);
  assert.deepEqual(plain(mergeRecent(undefined, undefined)), []);
});
