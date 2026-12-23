// Builds the Chrome Web Store upload: dist/fromgmail-<version>.zip
// containing only the files in tools/files.mjs, then validates the result.
import { mkdirSync, rmSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { EXTENSION_DIR, PACKAGE_FILES } from './files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, EXTENSION_DIR);
const { version } = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'));
const dist = join(root, 'dist');
const stage = join(dist, `fromgmail-${version}`);
const zip = join(dist, `fromgmail-${version}.zip`);

rmSync(stage, { recursive: true, force: true });
rmSync(zip, { force: true });
mkdirSync(stage, { recursive: true });
for (const rel of PACKAGE_FILES) {
  mkdirSync(dirname(join(stage, rel)), { recursive: true });
  cpSync(join(src, rel), join(stage, rel));
}

// The manifest "key" pins the extension ID for unpacked development builds so
// it matches the store item ID (and therefore the OAuth client). The store
// assigns the ID itself, so the key is left out of the upload.
const manifest = JSON.parse(readFileSync(join(stage, 'manifest.json'), 'utf8'));
if (manifest.key) {
  delete manifest.key;
  writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

execFileSync(process.execPath, [join(root, 'tools/validate.mjs'), stage], { stdio: 'inherit' });
// -X drops macOS extended attributes; -D omits directory entries. Sorted for stable output.
execFileSync('zip', ['-q', '-X', '-D', zip, ...[...PACKAGE_FILES].sort()], { cwd: stage, stdio: 'inherit' });
console.log(`✓ wrote ${zip}`);
