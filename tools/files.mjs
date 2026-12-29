// Single source of truth for what ships in the Chrome Web Store package.
// Anything not listed here (docs, test pages, debug helpers, SVG sources)
// stays out of the zip.
export const EXTENSION_DIR = 'chrome-auth-autofill';

export const PACKAGE_FILES = [
  'manifest.json',
  'background.js',
  'psl.js',
  'channel.js',
  'content.js',
  'popup.html',
  'popup.js',
  'recent.js',
  'styles/autofill.css',
  'fonts/fonts.css',
  'fonts/Inter-latin.woff2',
  'fonts/SpaceGrotesk-latin.woff2',
  'fonts/OFL-Inter.txt',
  'fonts/OFL-SpaceGrotesk.txt',
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png',
];
