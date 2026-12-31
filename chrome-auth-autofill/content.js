// Content script for detecting auth code fields and auto-filling

// Set to true for verbose logging while developing. Off in store builds so the
// extension doesn't write to the console of every page the user visits.
const DEBUG = false;
const log = DEBUG ? console.log.bind(console) : () => {};

log('🚀 fromGmail content script loaded on', window.location.hostname);

let currentDomain = window.location.hostname;
let pageLoadTime = Date.now(); // Track when page loaded
let observerActive = false;
let shadowObservers = new Map(); // Track observers for shadow roots
let suppressAutofillUntil = 0;
let activeRequestNonce = 0;
let currentUrl = window.location.href;
// Off until the background worker confirms a Gmail connection (see init()).
let authEnabled = false;

const AUTOFILL_SUPPRESSION_MS = 15000;
// Stop polling Gmail for a field after this long; codes older than 5 minutes
// are ignored anyway, and this keeps idle tabs from using Gmail API quota.
const MAX_POLL_MS = 5 * 60 * 1000;
const pollTimedOutFields = new WeakSet();
// When each code field was first seen on this page. A code whose sender is not
// tied to this site is only offered if it arrived after (or just before) the
// field appeared, so older codes for other sites stay out.
const fieldFirstSeen = new WeakMap();
const UNMATCHED_SLACK_MS = 60 * 1000;
function firstSeenAt(field) {
  if (!fieldFirstSeen.has(field)) fieldFirstSeen.set(field, Date.now());
  return fieldFirstSeen.get(field);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

// Patterns to detect auth code input fields
const AUTH_FIELD_PATTERNS = {
  id: /code|otp|token|pin|verify|verification|2fa|mfa|auth/i,
  name: /code|otp|token|pin|verify|verification|2fa|mfa|auth/i,
  placeholder: /code|otp|token|pin|verify|verification|enter.*code/i,
  autocomplete: /one-time-code/i,
  type: /tel|text|number/i,
  inputmode: /numeric/i
};

// Recursively find all inputs including those inside Shadow DOM
function findAllInputs(root = document) {
  const inputs = [];

  // Get inputs in this root
  const directInputs = root.querySelectorAll('input:not([type="password"]):not([type="email"])');
  inputs.push(...directInputs);

  // Find all elements that might have shadow roots
  const allElements = root.querySelectorAll('*');
  for (const el of allElements) {
    if (el.shadowRoot) {
      // Recursively search inside shadow root
      const shadowInputs = findAllInputs(el.shadowRoot);
      inputs.push(...shadowInputs);
    }
  }

  return inputs;
}

// Find sibling inputs (handles both regular DOM and Shadow DOM)
function findSiblingInputs(input) {
  const parent = input.parentElement;
  if (!parent) return [input];

  // Try to find siblings in the same parent
  let siblings = Array.from(parent.querySelectorAll('input'));

  // If we're in a shadow root and didn't find many siblings, go up further
  if (siblings.length < 4) {
    const grandparent = parent.parentElement;
    if (grandparent) {
      siblings = Array.from(grandparent.querySelectorAll('input'));
    }
  }

  return siblings;
}

function isAutofillSuppressed() {
  return Date.now() < suppressAutofillUntil;
}

function suppressAutofill(reason, durationMs = AUTOFILL_SUPPRESSION_MS) {
  suppressAutofillUntil = Math.max(suppressAutofillUntil, Date.now() + durationMs);
  activeRequestNonce += 1;
  stopPolling();
  log(`🚫 Suppressing autofill for ${Math.ceil(durationMs / 1000)}s (${reason})`);
}

function applyAuthState(authenticated) {
  authEnabled = authenticated;
  activeRequestNonce += 1;
  stopPolling();

  if (authEnabled) {
    log('🔑 Auth state changed, re-scanning for auth fields...');
    suppressAutofillUntil = 0;
    setTimeout(attachListeners, 300);
  } else {
    log('🔒 Auth disconnected, stopping autofill checks');
  }
}

// Check if input field is likely an auth code field
// Per-character code boxes ("one input per character" widgets such as
// Dynamic's): the inputs next to `field` that together take one code.
// Returns them in order, or null when `field` is an ordinary single field.
function getCodeBoxes(field) {
  if (!field) return null;
  const textLike = (i) => !['password', 'email', 'hidden', 'checkbox', 'radio', 'submit', 'button'].includes(i.type);
  const siblings = findSiblingInputs(field).filter(textLike);
  let boxes = null;
  if (field.maxLength === 1 || field.size === 1) {
    boxes = siblings.filter(i => i.maxLength === 1 || i.size === 1);
  } else if (field.inputMode === 'numeric' && field.type === 'text') {
    boxes = siblings.filter(i => i.inputMode === 'numeric');
  } else {
    // No maxlength: recognise a row of small, equally sized boxes.
    const width = field.getBoundingClientRect().width;
    if (width > 0 && width <= 64) {
      boxes = siblings.filter(i => {
        const w = i.getBoundingClientRect().width;
        return i.type === field.type && Math.abs(w - width) <= 8;
      });
    }
  }
  if (!boxes || boxes.length < 4 || boxes.length > 12 || !boxes.includes(field)) return null;
  return boxes;
}

// 'digits' when the field (or its boxes) only accepts digits, else null.
function expectedCodeCharset(field) {
  if (!field) return null;
  const target = getCodeBoxes(field)?.[0] || field;
  const pattern = target.getAttribute('pattern') || '';
  if (['numeric', 'decimal'].includes(target.inputMode) || ['number', 'tel'].includes(target.type)) return 'digits';
  if (/^\^?(\[0-9\]|\\d)([*+]|\{\d+(,\d*)?\})\$?$/.test(pattern)) return 'digits';
  return null;
}

// Sign-in providers whose widget is on this page (Dynamic, Privy, ...).
// Their emails come from the provider's domain, not the site's, so the
// background only accepts such an email when the page really uses that
// provider. Detection reads page markup only: the addresses in script, link,
// iframe and img elements, and markers the provider's widget adds to the
// page. It does not look at the page's network requests. Only these
// provider ids are sent; no other page information is.
const AUTH_PROVIDER_DOMAINS = {
  'dynamicauth.com': 'dynamic', 'dynamic.xyz': 'dynamic', 'dynamic-static-assets.com': 'dynamic',
  'privy.io': 'privy',
  'stytch.com': 'stytch',
  'clerk.com': 'clerk', 'clerk.dev': 'clerk', 'clerk.accounts.dev': 'clerk',
  'auth0.com': 'auth0',
  'workos.com': 'workos',
  'magic.link': 'magic',
  'supabase.co': 'supabase', 'supabase.io': 'supabase',
  'firebaseapp.com': 'firebase',
};
// Elements a provider's widget adds to the page.
const AUTH_PROVIDER_MARKERS = {
  dynamic: '.dynamic-shadow-dom, [data-dynamic-theme], [data-source^="dynamic-theme"]',
};
function detectPageProviders() {
  const found = new Set();
  document.querySelectorAll('script[src], link[href], iframe[src], img[src]').forEach(el => {
    let host = '';
    try { host = new URL(el.getAttribute('src') || el.getAttribute('href'), location.href).hostname; } catch { return; }
    for (const [domain, id] of Object.entries(AUTH_PROVIDER_DOMAINS)) {
      if (host === domain || host.endsWith(`.${domain}`)) found.add(id);
    }
  });
  for (const [id, selector] of Object.entries(AUTH_PROVIDER_MARKERS)) {
    if (document.querySelector(selector)) found.add(id);
  }
  return [...found];
}
function isAuthCodeField(input) {
  if (!input || input.type === 'password' || input.type === 'email') {
    return false;
  }

  // One input per character (common for verification codes)
  const boxes = getCodeBoxes(input);
  if (boxes && boxes.length <= 12) {
    log('✓ Detected per-character code inputs:', boxes.length, 'fields');
    return true;
  }

  // Check various attributes
  const checks = [
    AUTH_FIELD_PATTERNS.id.test(input.id || ''),
    AUTH_FIELD_PATTERNS.name.test(input.name || ''),
    AUTH_FIELD_PATTERNS.placeholder.test(input.placeholder || ''),
    AUTH_FIELD_PATTERNS.autocomplete.test(input.autocomplete || ''),
    input.maxLength >= 4 && input.maxLength <= 12,
    input.inputMode === 'numeric'
  ];

  // Check parent labels
  const label = input.labels?.[0] || input.closest('label');
  if (label) {
    checks.push(AUTH_FIELD_PATTERNS.name.test(label.textContent || ''));
  }

  // Check for verification/code context in surrounding text
  const parentText = input.closest('form, div[class*="modal"], div[class*="card"]')?.textContent || '';
  if (AUTH_FIELD_PATTERNS.name.test(parentText)) {
    checks.push(true);
  }

  return checks.filter(Boolean).length >= 2;
}

// Find all auth code fields on page (including Shadow DOM)
function findAuthCodeFields() {
  const inputs = findAllInputs(document);
  const authFields = [];

  log(`🔎 Scanning ${inputs.length} total inputs (including Shadow DOM)`);

  for (const input of inputs) {
    // Visibility check - for shadow DOM elements, offsetParent might be null
    // so we also check if the element has dimensions
    const rect = input.getBoundingClientRect();
    const isVisible = rect.width > 0 && rect.height > 0;

    if (isAuthCodeField(input) && isVisible) {
      authFields.push(input);
    }
  }

  return authFields;
}

// How many characters the code field expects (e.g. 6 split boxes, or a single
// input with maxlength=6). 0 when unknown. Helps pick the right number when an
// email contains several.
function expectedCodeLength(field) {
  if (!field) return 0;
  const boxes = getCodeBoxes(field);
  if (boxes) return boxes.length;
  const len = field.maxLength;
  if (len >= 4 && len <= 12) return len;
  const hint = `${field.placeholder || ''} ${field.getAttribute('aria-label') || ''} ${field.labels?.[0]?.textContent || ''}`;
  const words = { four: 4, five: 5, six: 6, seven: 7, eight: 8 };
  const m = hint.match(/\b(4|5|6|7|8|9|10|four|five|six|seven|eight)[- ](digit|character|char|letter)/i);
  return m ? (Number(m[1]) || words[m[1].toLowerCase()]) : 0;
}

// ---------------------------------------------------------------------------
// Codes sent by text message or made by an authenticator app
//
// When the words next to the field clearly say the code went by SMS or comes
// from an authenticator app (see channel.js), the code can't be in Gmail:
// fromGmail shows nothing for that field and makes no Gmail request.

const NEARBY_TEXT_LIMIT = 2500;
// Links and buttons offer other ways ("Text me instead"); they don't say how
// this code was sent.
const NOT_PAGE_WORDS = 'a, button, [role="button"], [role="link"], option, select, script, style, noscript, template, textarea, #gmail-auth-autofill-loading, #gmail-auth-autofill-suggestion';

function parentAcrossShadow(el) {
  return el.parentElement || (el.getRootNode?.() instanceof ShadowRoot ? el.getRootNode().host : null);
}

// Readable text inside `root` (including open shadow roots), without links,
// buttons and hidden elements. Stops soon after `limit` characters.
function readableText(root, limit) {
  const parts = [];
  let length = 0;
  const visit = (node) => {
    for (let child = node.firstChild; child && length <= limit; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) {
        const t = child.nodeValue.trim();
        if (t) { parts.push(t); length += t.length + 1; }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.matches(NOT_PAGE_WORDS)) continue;
        if (child.checkVisibility && !child.checkVisibility()) continue;
        if (child.shadowRoot) visit(child.shadowRoot);
        visit(child);
      }
    }
  };
  if (root.shadowRoot) visit(root.shadowRoot);
  visit(root);
  return parts.join(' ').replace(/\s+/g, ' ');
}

// The field's own label and description, plus the text of the largest
// element around it that stays under NEARBY_TEXT_LIMIT characters: usually
// the sign-in card's heading, instructions and the masked email or phone.
function nearbyText(field) {
  const own = [field.getAttribute('aria-label'), field.placeholder, field.labels?.[0]?.textContent];
  for (const attr of ['aria-describedby', 'aria-labelledby']) {
    for (const id of (field.getAttribute(attr) || '').split(/\s+/).filter(Boolean)) {
      own.push(field.getRootNode().getElementById?.(id)?.textContent);
    }
  }
  let around = '';
  for (let el = parentAcrossShadow(field); el && el !== document.documentElement; el = parentAcrossShadow(el)) {
    const t = readableText(el, NEARBY_TEXT_LIMIT);
    if (t.length > NEARBY_TEXT_LIMIT) break;
    around = t;
  }
  return `${own.filter(Boolean).join(' ')} ${around}`;
}

// 'sms' or 'authenticator' when this field's code clearly isn't emailed,
// otherwise null. Rechecked at most once a second, since pages often switch
// method ("Send it by email instead") without replacing the field.
const channelCache = new WeakMap();
function skippedChannel(field) {
  const boxes = getCodeBoxes(field);
  const target = boxes ? boxes[0] : field;
  const cached = channelCache.get(target);
  if (cached && Date.now() - cached.at < 1000) return cached.channel;
  const found = globalThis.fromgmailCodeChannel?.(nearbyText(target)) || null;
  const channel = found === 'sms' || found === 'authenticator' ? found : null;
  channelCache.set(target, { at: Date.now(), channel });
  return channel;
}

// Tell the background once per field and reason, for the diagnostics view.
const reportedSkips = new WeakMap();
function noteSkipped(field, channel) {
  if (reportedSkips.get(field) === channel) return;
  reportedSkips.set(field, channel);
  log(`⏭️ Code field skipped: the page says the code comes by ${channel}`);
  try {
    chrome.runtime.sendMessage({ action: 'fieldSkipped', domain: currentDomain, channel }, () => void chrome.runtime.lastError);
  } catch {
    // Extension context invalidated; nothing to record.
  }
}

// Show loading indicator below the field
function showLoadingIndicator(field) {
  if (document.getElementById('gmail-auth-autofill-loading')) return;
  if (!field.isConnected) return;

  const rect = field.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const loader = document.createElement('div');
  loader.id = 'gmail-auth-autofill-loading';
  loader.className = 'gmail-auth-autofill-suggestion';
  loader.style.top = `${rect.bottom + window.scrollY + 4}px`;
  loader.style.left = `${rect.left + window.scrollX}px`;
  loader.style.width = `${Math.max(rect.width, 200)}px`;
  loader.innerHTML = `
    <div class="auth-suggestion-header">
      <svg width="16" height="16" viewBox="0 0 70 70" fill="none">
        <rect width="70" height="70" rx="16" fill="#2DD4A8"/>
        <path d="M35 14L35 56" stroke="#0F0F12" stroke-width="12" stroke-linecap="round"/>
        <path d="M14 23.5L56 46.5" stroke="#0F0F12" stroke-width="12" stroke-linecap="round"/>
        <path d="M14 46.5L56 23.5" stroke="#0F0F12" stroke-width="12" stroke-linecap="round"/>
      </svg>
      <span class="auth-loading-text">Checking Gmail for a new code<span class="auth-loading-dots"></span></span>
    </div>
  `;
  document.body.appendChild(loader);
}

function removeLoadingIndicator() {
  document.getElementById('gmail-auth-autofill-loading')?.remove();
}

// Create and show autofill suggestion UI
function showAutofillSuggestion(field, codeData) {
  if (isAutofillSuppressed()) {
    return;
  }

  // Don't show if the field is no longer in the DOM
  if (!field.isConnected) {
    stopPolling();
    return;
  }

  // Remove loading indicator and any existing suggestions
  removeLoadingIndicator();
  removeAutofillSuggestion();

  const suggestion = document.createElement('div');
  suggestion.id = 'gmail-auth-autofill-suggestion';
  suggestion.className = 'gmail-auth-autofill-suggestion';
  // An unmatched offer keeps polling, so this site's own code replaces it.
  suggestion.dataset.matched = String(codeData[0].matched !== false);
  suggestion.dataset.key = suggestionKey(codeData[0]);

  const rect = field.getBoundingClientRect();

  // Don't show if the field has no dimensions (hidden or removed)
  if (rect.width === 0 && rect.height === 0) {
    stopPolling();
    return;
  }

  suggestion.style.top = `${rect.bottom + window.scrollY + 4}px`;
  suggestion.style.left = `${rect.left + window.scrollX}px`;
  suggestion.style.width = `${Math.max(rect.width, 200)}px`;

  // Create suggestion content
  const mostRecentCode = codeData[0];
  const codes = mostRecentCode.codes;

  suggestion.innerHTML = `
    <div class="auth-suggestion-header">
      <svg width="16" height="16" viewBox="0 0 70 70" fill="none">
        <rect width="70" height="70" rx="16" fill="#2DD4A8"/>
        <path d="M35 14L35 56" stroke="#0F0F12" stroke-width="12" stroke-linecap="round"/>
        <path d="M14 23.5L56 46.5" stroke="#0F0F12" stroke-width="12" stroke-linecap="round"/>
        <path d="M14 46.5L56 23.5" stroke="#0F0F12" stroke-width="12" stroke-linecap="round"/>
      </svg>
      <span>from<strong style="color:#F5F5F0;font-weight:700">Gmail</strong></span>
    </div>
    <div class="auth-suggestion-codes">
      ${codes.map(code => `
        <button class="auth-code-button" data-code="${escapeHtml(code)}">
          ${escapeHtml(code)}
        </button>
      `).join('')}
    </div>
    <div class="auth-suggestion-info${mostRecentCode.matched === false ? ' auth-suggestion-unmatched' : ''}">
      ${mostRecentCode.matched === false ? 'From ' : ''}${escapeHtml([mostRecentCode.senderName, mostRecentCode.senderDomain].filter(Boolean).join(' · '))}
    </div>
    ${mostRecentCode.matched === false ? `<div class="auth-suggestion-warning">Not sent by ${escapeHtml(mostRecentCode.site || currentDomain)}. Use it only if you asked this sender for a code.</div>` : ''}
  `;

  document.body.appendChild(suggestion);

  // Add click handlers
  suggestion.querySelectorAll('.auth-code-button').forEach(button => {
    button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const code = button.getAttribute('data-code');
      const filling = fillCode(field, code);
      onCodeFilled();
      filling.then(filled => { if (filled) notePageFill(); });
    });
  });

  // Close on outside click
  setTimeout(() => {
    document.addEventListener('click', onOutsideClick);
  }, 100);
}

function suggestionKey(item) {
  return `${item.timestamp}|${item.senderDomain}|${item.matched !== false}`;
}

function onOutsideClick(e) {
  const suggestion = document.getElementById('gmail-auth-autofill-suggestion');
  if (suggestion && !suggestion.contains(e.target)) {
    removeAutofillSuggestion();
  }
}

function removeAutofillSuggestion() {
  // Remove all instances in case duplicates were created by race conditions
  document.querySelectorAll('#gmail-auth-autofill-suggestion, .gmail-auth-autofill-suggestion').forEach(el => el.remove());
  document.removeEventListener('click', onOutsideClick);
}

// Fill the code into the field
// Sets a value the way typing does, so framework-controlled inputs (React,
// Vue, ...) see the change.
function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

const boxesHold = (boxes, code) => boxes.slice(0, code.length).map(b => b.value).join('') === code;

// Fills `code` into the field. Only ever called from a click on the
// suggestion. For per-character boxes it first offers the code to the page's
// own paste handling (as if the user pasted it), then falls back to typing
// one character per box, and checks the boxes ended up holding the code.
async function fillCode(field, code) {
  const boxes = getCodeBoxes(field);
  if (boxes && boxes.length >= code.length) {
    const first = boxes[0];
    first.focus();
    try {
      const data = new DataTransfer();
      data.setData('text/plain', code);
      first.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
    } catch {}
    await new Promise(r => setTimeout(r, 60));
    if (!boxesHold(boxes, code)) {
      for (let i = 0; i < code.length; i++) {
        boxes[i].focus();
        boxes[i].dispatchEvent(new KeyboardEvent('keydown', { key: code[i], bubbles: true, composed: true }));
        setInputValue(boxes[i], code[i]);
        boxes[i].dispatchEvent(new KeyboardEvent('keyup', { key: code[i], bubbles: true, composed: true }));
        await new Promise(r => setTimeout(r, 15));
      }
    }
    const held = boxesHold(boxes, code);
    log(held ? '✓ Filled code into per-character inputs' : '⚠️ Per-character inputs did not take the code');
    return held;
  }

  // Standard single-field fill
  field.focus();
  setInputValue(field, code);
  await new Promise(r => setTimeout(r, 60));
  return field.value === code;
}

// Tells the background that a click on the suggestion filled the field, so
// the popup's "Recent" list can show this site. Carries no code and no email
// data: the background takes the site from the sending tab and keeps only its
// hostname and the time, in chrome.storage.session (memory only).
function notePageFill() {
  try {
    chrome.runtime.sendMessage({ action: 'codeFilled' }, () => void chrome.runtime.lastError);
  } catch {}
}

function getCompletedCode(field) {
  if (!field || !field.isConnected) {
    return null;
  }

  const boxes = getCodeBoxes(field);
  if (boxes) {
    const chars = boxes.map(input => (input.value || '').trim());
    return chars.every(value => /^[A-Za-z0-9]$/.test(value)) ? chars.join('') : null;
  }

  const value = (field.value || '').trim();
  if (!/^[A-Za-z0-9]{4,12}$/.test(value)) {
    return null;
  }

  if (field.maxLength > 0 && value.length < Math.min(field.maxLength, 12)) {
    return null;
  }

  return value;
}

function maybeHandleCompletedCode(field, source = 'field input') {
  const completedCode = getCompletedCode(field);
  if (!completedCode) {
    return;
  }

  suppressAutofill(`${source}: ${completedCode.length}-character code entered`);
}

// Check for codes when field is focused
async function onFieldFocus(field, { showLoading = false } = {}) {
  if (!authEnabled || isAutofillSuppressed()) return;

  const skipped = skippedChannel(field);
  if (skipped) {
    noteSkipped(field, skipped);
    removeLoadingIndicator();
    removeAutofillSuggestion();
    return;
  }

  log('🎯 Auth field focused, checking for codes...');
  log('   Current domain:', currentDomain);

  // Check if extension context is still valid
  if (!chrome.runtime || !chrome.runtime.sendMessage) {
    console.warn('⚠️ Extension context invalidated. Please refresh the page.');
    return;
  }

  // Show loading indicator if no suggestion is visible yet
  if (showLoading && !document.getElementById('gmail-auth-autofill-suggestion')) {
    showLoadingIndicator(field);
  }

  try {
    const requestNonce = activeRequestNonce;
    const response = await chrome.runtime.sendMessage({
      action: 'findCodes',
      domain: currentDomain,
      afterTimestamp: Date.now() - 5 * 60 * 1000,
      expectedLength: expectedCodeLength(field),
      expectedCharset: expectedCodeCharset(field),
      pageProviders: detectPageProviders(),
      // An email-code field is on screen: fresh codes may be offered even when
      // the sender is not tied to this site (the suggestion then says so).
      mode: 'field',
      unmatchedAfter: firstSeenAt(field) - UNMATCHED_SLACK_MS
    });

    log('📬 Response from background:', response);
    log('   domain sent:', currentDomain);

    // Re-check after async gap — code may have been filled while awaiting
    if (requestNonce !== activeRequestNonce || isAutofillSuppressed() || !field.isConnected) {
      removeLoadingIndicator();
      return;
    }

    if (response && response.length > 0) {
      const shown = document.getElementById('gmail-auth-autofill-suggestion');
      if (shown && shown.dataset.key === suggestionKey(response[0])) return; // unchanged
      log('✅ Showing autofill suggestion');
      showAutofillSuggestion(field, response);
    } else {
      log('❌ No codes found for this domain');
    }
  } catch (error) {
    removeLoadingIndicator();
    // Handle extension context invalidation error specifically
    if (error.message?.includes('Extension context invalidated')) {
      console.warn('⚠️ Extension was reloaded. Please refresh the page.');
    } else {
      console.error('❌ Error fetching codes:', error);
    }
  }
}

let pollingInterval = null;

function stopPolling() {
  if (pollingInterval) {
    if (typeof pollingInterval === 'number') clearTimeout(pollingInterval);
    pollingInterval = null;
    log('⏹️ Stopped code polling');
  }
  removeLoadingIndicator();
  removeAutofillSuggestion();
}

function onCodeFilled() {
  suppressAutofill('autofill code applied');
  log('✅ Code filled, polling paused while auth completes');
}

// Attach focus listeners to auth fields AND auto-check for codes
function attachListeners() {
  if (!authEnabled) {
    stopPolling();
    return;
  }

  if (isAutofillSuppressed()) return;

  const authFields = findAuthCodeFields();

  if (authFields.length > 0) {
    log(`🔍 Found ${authFields.length} auth code field(s)`);

    // Start polling for codes when OTP fields are detected
    const firstField = authFields[0];
    const skipped = skippedChannel(firstField);
    if (skipped) {
      noteSkipped(firstField, skipped);
      if (pollingInterval) stopPolling();
    } else if (!pollingInterval && !pollTimedOutFields.has(firstField)) {
      log('🚀 Starting code polling (back-to-back)...');
      // Use a sentinel value to indicate polling is active
      pollingInterval = true;
      const pollStartedAt = Date.now();
      // Poll as fast as possible: fire next check immediately after previous completes
      (async function pollLoop() {
        if (!pollingInterval) return;
        if (!firstField.isConnected || skippedChannel(firstField)) { stopPolling(); return; }
        if (Date.now() - pollStartedAt > MAX_POLL_MS) {
          log('⏱️ Polling time limit reached; focus the field to re-check');
          pollTimedOutFields.add(firstField);
          stopPolling();
          return;
        }
        // Only check while the tab is visible and no suggestion is shown yet,
        // or the one shown is from a sender not tied to this site.
        const shown = document.getElementById('gmail-auth-autofill-suggestion');
        if (!document.hidden && (!shown || shown.dataset.matched === 'false')) {
          await onFieldFocus(firstField, { showLoading: true });
          const waiting = Date.now() - pollStartedAt > 20000;
          const label = document.querySelector('#gmail-auth-autofill-loading .auth-loading-text');
          if (waiting && label && !label.dataset.waiting) {
            label.dataset.waiting = '1';
            label.firstChild.textContent = 'Waiting for the code email';
          }
        }
        if (!pollingInterval) return;
        // Ask the background once a second while the field is on screen and the
        // tab is visible. The background rate-limits the actual Gmail calls
        // (see LIST_MIN_INTERVAL_MS in background.js).
        pollingInterval = setTimeout(pollLoop, 1000);
      })();
    }
  } else if (pollingInterval) {
    // OTP fields are gone, stop polling
    stopPolling();
  }

  authFields.forEach(field => {
    if (!field.dataset.authAutofillAttached) {
      field.dataset.authAutofillAttached = 'true';
      field.addEventListener('focus', () => onFieldFocus(field));
    }

    if (!field.dataset.authAutofillCompletionAttached) {
      field.dataset.authAutofillCompletionAttached = 'true';
      field.addEventListener('input', () => maybeHandleCompletedCode(field));
      field.addEventListener('change', () => maybeHandleCompletedCode(field, 'field change'));
    }
  });
}

function handleLocationChange() {
  const nextUrl = window.location.href;
  if (nextUrl === currentUrl) {
    return;
  }

  currentUrl = nextUrl;
  currentDomain = window.location.hostname;
  pageLoadTime = Date.now();
  activeRequestNonce += 1;
  stopPolling();

  log('↪️ Navigation detected, resetting auth field scan');
  log('   New URL:', currentUrl);

  setTimeout(() => {
    if (!isAutofillSuppressed()) {
      attachListeners();
    }
  }, 250);
}

// Single-page apps change the URL without reloading. A content script runs in
// an isolated world, so wrapping history.pushState here would never see the
// page's own calls; instead, compare the URL periodically and on popstate.
function installNavigationObserver() {
  window.addEventListener('popstate', () => setTimeout(handleLocationChange, 0));
  window.addEventListener('hashchange', handleLocationChange);
  setInterval(handleLocationChange, 1000);
}

// Observe a shadow root for changes
function observeShadowRoot(shadowRoot) {
  if (shadowObservers.has(shadowRoot)) return;

  const observer = new MutationObserver((mutations) => {
    let shouldCheck = false;
    for (const mutation of mutations) {
      if (mutation.addedNodes.length > 0) {
        mutation.addedNodes.forEach(node => {
          if (node.nodeType === 1) {
            if (node.matches?.('input') || node.querySelector?.('input')) {
              log('🆕 New input(s) detected in Shadow DOM');
              shouldCheck = true;
            }
            // Check for new shadow roots
            if (node.shadowRoot) {
              observeShadowRoot(node.shadowRoot);
            }
          }
        });
      }
    }
    if (shouldCheck) {
      setTimeout(attachListeners, 100);
    }
  });

  observer.observe(shadowRoot, {
    childList: true,
    subtree: true
  });
  shadowObservers.set(shadowRoot, observer);
  log('👀 Shadow DOM observer attached');
}

// Find and observe all shadow roots
function observeAllShadowRoots(root = document) {
  const allElements = root.querySelectorAll('*');
  for (const el of allElements) {
    if (el.shadowRoot) {
      observeShadowRoot(el.shadowRoot);
      // Recursively observe nested shadow roots
      observeAllShadowRoots(el.shadowRoot);
    }
  }
}

// Watch for new fields being added (SPAs)
function startObserver() {
  if (observerActive) return;

  const observer = new MutationObserver((mutations) => {
    let shouldCheck = false;
    for (const mutation of mutations) {
      if (mutation.addedNodes.length > 0) {
        // Check if any added nodes contain inputs or shadow roots
        mutation.addedNodes.forEach(node => {
          if (node.nodeType === 1) { // Element node
            if (node.matches?.('input') || node.querySelector?.('input')) {
              log('🆕 New input(s) detected via mutation observer');
              shouldCheck = true;
            }
            // Check for new shadow roots
            if (node.shadowRoot) {
              log('🆕 New shadow root detected');
              observeShadowRoot(node.shadowRoot);
              shouldCheck = true;
            }
            // Check children for shadow roots
            const children = node.querySelectorAll?.('*') || [];
            for (const child of children) {
              if (child.shadowRoot) {
                observeShadowRoot(child.shadowRoot);
                shouldCheck = true;
              }
            }
          }
        });
      }
    }
    if (shouldCheck) {
      setTimeout(attachListeners, 100);
    }
  });

  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
    observerActive = true;
    log('👀 Mutation observer started');

    // Also observe any existing shadow roots
    observeAllShadowRoots(document);
  } else {
    // Body not ready, try again
    setTimeout(startObserver, 100);
  }
}

// Initialize
function init() {
  log('🔧 Initializing auth code detector...');
  installNavigationObserver();
  startObserver();

  // Only start looking for codes once the user has connected Gmail.
  try {
    chrome.runtime.sendMessage({ action: 'checkAuth' }, (response) => {
      if (chrome.runtime.lastError) return;
      if (response?.authenticated) applyAuthState(true);
    });
  } catch {
    // Extension context invalidated (extension reloaded); nothing to do.
  }

  // Re-check periodically for dynamic content (SPAs)
  let checkCount = 0;
  const checkInterval = setInterval(() => {
    checkCount++;

    // Also check for new shadow roots periodically
    observeAllShadowRoots(document);

    const allInputs = findAllInputs(document);
    if (allInputs.length > 0 && checkCount <= 5) {
      log(`✓ Found ${allInputs.length} inputs (including Shadow DOM) on attempt ${checkCount}`);
    }
    attachListeners();

    // Stop aggressive checking after 30 seconds
    if (checkCount > 30) {
      clearInterval(checkInterval);
      // But keep checking every 5 seconds
      setInterval(() => {
        observeAllShadowRoots(document);
        attachListeners();
      }, 5000);
    }
  }, 1000);
}

// Listen for messages from popup (autofill button or auth changes)
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'authChanged') {
    applyAuthState(request.authenticated !== false);
    sendResponse({ ok: true });
    return true;
  }

  if (request.action === 'fillCode' && request.code) {
    const authFields = findAuthCodeFields();
    if (authFields.length > 0) {
      fillCode(authFields[0], request.code);
      onCodeFilled();
      sendResponse({ success: true });
    } else {
      sendResponse({ success: false, error: 'No auth field found' });
    }
    return true;
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !Object.prototype.hasOwnProperty.call(changes, 'authCached')) {
    return;
  }

  applyAuthState(Boolean(changes.authCached.newValue));
});

// Start immediately and also on DOM ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

// Also try when page fully loaded
window.addEventListener('load', () => {
  log('📄 Page fully loaded, re-checking...');
  setTimeout(attachListeners, 500);
  setTimeout(attachListeners, 1500);
  setTimeout(attachListeners, 3000);
});
