// Pre-submission checks against Chrome Web Store requirements.
// Usage: node tools/validate.mjs [dir]   (defaults to the source extension dir)
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTENSION_DIR, PACKAGE_FILES } from './files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = resolve(process.argv[2] || join(root, EXTENSION_DIR));
const errors = [];
const fail = (msg) => errors.push(msg);

const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

// Manifest basics
if (manifest.manifest_version !== 3) fail('manifest_version must be 3');
if (!manifest.name || manifest.name.length > 75) fail('name missing or longer than 75 chars');
if (!manifest.description || manifest.description.length > 132) fail('description missing or longer than 132 chars');
if (!/^\d+(\.\d+){0,3}$/.test(manifest.version || '')) fail(`invalid version "${manifest.version}"`);

// Permissions: everything requested must be justified in store/listing.md
const ALLOWED_PERMISSIONS = new Set(['identity', 'storage', 'activeTab', 'scripting']);
for (const p of manifest.permissions || []) {
  if (!ALLOWED_PERMISSIONS.has(p)) fail(`permission "${p}" is not justified in store/listing.md`);
}
if ((manifest.host_permissions || []).length) fail('host_permissions are not needed (Google APIs allow CORS); remove them');
const isPackage = Boolean(process.argv[2]);
if (isPackage && manifest.key) fail('manifest "key" must not be present in the store package');

// Icons: 16/32/48/128, real PNGs with the declared dimensions
function pngSize(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
for (const size of ['16', '32', '48', '128']) {
  const rel = manifest.icons?.[size];
  if (!rel) { fail(`icons.${size} missing`); continue; }
  const path = join(dir, rel);
  if (!existsSync(path)) { fail(`${rel} not found`); continue; }
  const dims = pngSize(path);
  if (!dims || dims[0] !== Number(size) || dims[1] !== Number(size)) {
    fail(`${rel} should be a ${size}x${size} PNG, got ${dims ? dims.join('x') : 'non-PNG'}`);
  }
}

// Every file the manifest/pages reference must exist
const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...Object.values(manifest.action?.default_icon || {}),
  ...(manifest.content_scripts || []).flatMap(cs => [...(cs.js || []), ...(cs.css || [])]),
].filter(Boolean);
for (const rel of referenced) if (!existsSync(join(dir, rel))) fail(`referenced file missing: ${rel}`);

// No remotely hosted code or third-party requests from extension pages/scripts
const ALLOWED_REMOTE = [
  'https://gmail.googleapis.com/gmail/v1',   // Gmail API (data, not code)
  'https://oauth2.googleapis.com/revoke',  // token revocation on disconnect
  'http://www.w3.org/2000/svg',            // SVG namespace, not a request
  'https://publicsuffix.org/',             // psl.js licence/source comment, not a request
  'https://mozilla.org/MPL/2.0/',          // psl.js licence comment, not a request
];
for (const rel of PACKAGE_FILES.filter(f => /\.(js|html|css)$/.test(f))) {
  const path = join(dir, rel);
  if (!existsSync(path)) { fail(`package file missing: ${rel}`); continue; }
  const text = readFileSync(path, 'utf8');
  for (const m of text.matchAll(/https?:\/\/[^\s'"`)<>]+/g)) {
    if (m[0].includes("${")) continue; // template used for URL parsing, not a request
    if (!ALLOWED_REMOTE.some(a => m[0].startsWith(a))) fail(`${rel}: remote URL ${m[0]}`);
  }
  if (/<script[^>]+src=["']https?:/i.test(text)) fail(`${rel}: remote <script>`);
  if (/\beval\s*\(|new\s+Function\s*\(/.test(text)) fail(`${rel}: eval/new Function`);
  if (/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(text)) fail(`${rel}: inline <script> (blocked by MV3 CSP)`);
  // Test-only auth paths must never ship: the e2e harnesses patch
  // chrome.identity from outside the package and read tokens from ~/.fromgmail-test.
  const TEST_ONLY = [
    [/__fromgmailTest/, 'test hook marker'],
    [/fromgmail-test|FROMGMAIL_TOKEN/i, 'test token path'],
    [/\bya29\.[\w-]{10,}/, 'OAuth access token'],
    [/\b1\/\/[\w-]{20,}/, 'OAuth refresh token'],
    [/chrome\.identity\.\w+\s*=(?!=)/, 'reassignment of chrome.identity'],
    [/(globalThis|self|window)\.fetch\s*=(?!=)/, 'fetch override'],
  ];
  for (const [re, what] of TEST_ONLY) if (re.test(text)) fail(`${rel}: ${what} must not ship`);
}

// Source files that must ship are all present
for (const rel of PACKAGE_FILES) if (!existsSync(join(dir, rel))) fail(`missing ${rel}`);

if (errors.length) {
  console.error(`✗ ${errors.length} problem(s) in ${dir}:`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`✓ ${dir} passes store checks (v${manifest.version}, ${PACKAGE_FILES.length} files)`);
