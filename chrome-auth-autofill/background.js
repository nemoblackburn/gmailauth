// fromGmail service worker: finds the verification code for the site the user
// is on in their recent Gmail messages.
//
// Pipeline for every lookup (see findCodesForDomain):
//   token → list recent messages → fetch + parse each new one (cached) →
//   keep messages inside the time window → match sender to the site →
//   extract the code → newest match wins.
// Each lookup also records a small diagnostics summary in memory (no codes,
// no subjects, no addresses) that the popup can show when something fails.

// Set to true for verbose logging while developing. Off in store builds so that
// email subjects and sender domains are never written to the console.
const DEBUG = false;
const log = DEBUG ? console.log.bind(console) : () => {};

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1';
const LOOKBACK_MS = 5 * 60 * 1000;

// Bundled Public Suffix List (defines PUBLIC_SUFFIX_RULES). Loaded from the
// package; nothing is fetched remotely.
if (typeof PUBLIC_SUFFIX_RULES === 'undefined') importScripts('psl.js');
// How many of the newest messages to look at. Listing without a search query
// avoids Gmail's search-index delay, which can hide a just-arrived email.
const LIST_LIMIT = 15;
// However many tabs are waiting for a code, Gmail's message list is fetched at
// most once per this interval; concurrent lookups share the same result.
const LIST_MIN_INTERVAL_MS = 2000;

// ---------------------------------------------------------------------------
// Auth

// Only the popup's "Connect Gmail" button asks interactively; background
// lookups never open a Google sign-in window on their own.
function getAuthToken(interactive = false) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (result) => {
      // Chrome 105+ may pass an object { token } instead of a string.
      const token = typeof result === 'string' ? result : result?.token;
      if (chrome.runtime.lastError || !token) {
        reject(chrome.runtime.lastError || new Error('Not authenticated'));
      } else {
        resolve(token);
      }
    });
  });
}

function removeCachedToken(token) {
  return new Promise((resolve) => chrome.identity.removeCachedAuthToken({ token }, () => resolve()));
}

class GmailApiError extends Error {
  constructor(status) {
    super(`Gmail API error: ${status}`);
    this.status = status;
  }
}

async function gmailGet(token, path) {
  const response = await fetch(`${GMAIL_API_BASE}/users/me/${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!response.ok) throw new GmailApiError(response.status);
  return response.json();
}

// Runs fn(token). If Gmail rejects the cached token (401: expired or revoked),
// drop it from Chrome's cache and retry once with a fresh non-interactive token.
async function withToken(fn) {
  let token = await getAuthToken(false);
  try {
    return await fn(token);
  } catch (error) {
    if (!(error instanceof GmailApiError) || error.status !== 401) throw error;
    await removeCachedToken(token);
    token = await getAuthToken(false);
    return fn(token);
  }
}

// ---------------------------------------------------------------------------
// Message parsing

function decodeBase64Url(data) {
  if (!data) return '';
  try {
    const binary = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
}

const HTML_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", zwnj: '', zwj: '', shy: '' };

function htmlToText(html) {
  return html
    .replace(/<(head|style|script|title)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/td|\/h\d|\/li)[^>]*>/gi, '\n')
    // Inline tags join (codes are sometimes one <span> per digit); others separate.
    .replace(/<\/?(span|b|strong|i|em|u|font|a|small|big|sup|sub|mark|code|tt)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => HTML_ENTITIES[name.toLowerCase()] ?? m)
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .trim();
}

// Walks the whole MIME tree (multipart/mixed > multipart/alternative > ...)
// and returns both readable versions of a message: some senders format the code
// differently (or only legibly) in one of them.
function getMessageTexts(payload) {
  const plain = [];
  const html = [];
  (function walk(part) {
    if (!part) return;
    const type = (part.mimeType || '').toLowerCase();
    if (part.body?.data && !part.filename) {
      if (type === 'text/plain') plain.push(decodeBase64Url(part.body.data));
      else if (type === 'text/html') html.push(decodeBase64Url(part.body.data));
    }
    (part.parts || []).forEach(walk);
  })(payload);
  return { plain: plain.join('\n').trim(), html: htmlToText(html.join('\n')) };
}

// Readable text of a message: text/plain if present, otherwise HTML as text.
function getMessageText(payload) {
  const { plain, html } = getMessageTexts(payload);
  return plain || html;
}

function getHeader(emailData, name) {
  return emailData.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value || '';
}

function getSubject(emailData) {
  return getHeader(emailData, 'subject');
}

// Extract domain from email address or URL
function extractDomain(text) {
  if (!text) return null;
  const emailMatch = text.match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
  if (emailMatch) return emailMatch[1].toLowerCase();
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`);
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function getSenderDomain(emailData) {
  return extractDomain(getHeader(emailData, 'from'));
}

// ---------------------------------------------------------------------------
// Matching a sender to the site

// Registrable domain ("eTLD+1") using the bundled Public Suffix List
// (psl.js, ICANN and PRIVATE sections): "accounts.example.co.uk" →
// "example.co.uk", "alice.github.io" → "alice.github.io" (github.io is a
// public suffix, so each customer is its own site). Standard algorithm:
// the longest matching rule wins, "*." rules match any one label, "!"
// exception rules override wildcards, and the default rule is "*".
let publicSuffixRules = null;
function getPublicSuffixRules() {
  if (!publicSuffixRules) publicSuffixRules = new Set(PUBLIC_SUFFIX_RULES.split('\n'));
  return publicSuffixRules;
}

function publicSuffixLabelCount(labels) {
  const rules = getPublicSuffixRules();
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    if (rules.has(`!${candidate}`)) return labels.length - i - 1;
    if (rules.has(candidate)) return labels.length - i;
    if (i + 1 < labels.length && rules.has(`*.${labels.slice(i + 1).join('.')}`)) return labels.length - i;
  }
  return 1; // default rule "*": the last label is the public suffix
}

function getBaseDomain(domain) {
  if (!domain) return null;
  const host = domain.toLowerCase().replace(/\.$/, '');
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host; // IP address
  const labels = host.split('.').filter(Boolean);
  const suffix = publicSuffixLabelCount(labels);
  // A host that is itself a public suffix (e.g. "github.io") is its own site.
  if (suffix >= labels.length) return labels.join('.');
  return labels.slice(-(suffix + 1)).join('.');
}

// Pages where anyone can publish content, hosted on a company's own
// registrable domain. They are not the company: no codes are offered there.
// (Hosts on their own public suffix, like github.io, are handled by the PSL.)
const USER_CONTENT_HOSTS = ['sites.google.com', 'docs.google.com', 'script.google.com', 'forms.office.com'];
function isUserContentHost(host) {
  const h = (host || '').toLowerCase();
  return USER_CONTENT_HOSTS.some(u => h === u || h.endsWith(`.${u}`));
}

// Services that sign users in on one domain but email codes from another.
// Every domain in a group is owned by the same company. Kept explicit (rather
// than fuzzy name matching) so a look-alike site such as "openai.example" can
// never be offered codes meant for the real service.
const DOMAIN_GROUPS = [
  ['openai.com', 'chatgpt.com', 'sora.com'],
  ['anthropic.com', 'claude.ai', 'claude.com'],
  ['google.com', 'youtube.com', 'gmail.com', 'withgoogle.com'],
  ['microsoft.com', 'live.com', 'microsoftonline.com', 'outlook.com', 'office.com', 'xbox.com', 'skype.com', 'azure.com', 'bing.com'],
  ['x.com', 'twitter.com'],
  ['facebook.com', 'facebookmail.com', 'meta.com', 'messenger.com'],
  ['instagram.com', 'mail.instagram.com'],
  ['apple.com', 'icloud.com'],
  ['amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.ca', 'amazon.fr', 'amazon.es', 'amazon.it', 'amazon.co.jp', 'amazon.com.au', 'amazon.in', 'aws.amazon.com'],
  ['notion.so', 'notion.com', 'makenotion.com'],
  ['atlassian.com', 'atlassian.net', 'bitbucket.org', 'trello.com'],
  ['discord.com', 'discordapp.com', 'discord.gg'],
  ['dropbox.com', 'dropboxmail.com'],
  ['zoom.us', 'zoom.com'],
  ['paypal.com', 'paypal.co.uk', 'paypal.de'],
  ['steampowered.com', 'steamcommunity.com'],
  ['epicgames.com', 'unrealengine.com'],
  ['github.com'],
  ['adobe.com', 'adobelogin.com'],
  ['shopify.com'],
];
const PERSONAL_MAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'live.com', 'hotmail.com', 'icloud.com', 'me.com']);
const DOMAIN_GROUP_INDEX = new Map();
DOMAIN_GROUPS.forEach((group, i) => group.forEach(d => DOMAIN_GROUP_INDEX.set(getBaseDomain(d), i)));

// Sign-in providers that sites embed (their widget runs on the site's page)
// and that email codes from their own domain on the site's behalf. Mail from
// one of these matches a site only when (1) the page the user is on loads that
// provider, and (2) the email's sender name or subject names the site's brand.
// Keys are the provider's domains; values group domains of one provider.
const AUTH_PROVIDERS = {
  'dynamicauth.com': 'dynamic', 'dynamic.xyz': 'dynamic',
  'privy.io': 'privy',
  'stytch.com': 'stytch',
  'clerk.com': 'clerk', 'clerk.dev': 'clerk', 'clerk.accounts.dev': 'clerk',
  'auth0.com': 'auth0', 'auth0user.net': 'auth0',
  'workos.com': 'workos', 'workos-mail.com': 'workos',
  'descope.com': 'descope',
  'magic.link': 'magic',
  'supabase.co': 'supabase', 'supabase.io': 'supabase',
  'firebaseapp.com': 'firebase',
};

// Email delivery services that carry mail for many companies. Mail from these
// matches only when the email contains the site's full domain name.
const MAIL_TRANSPORTS = [
  'sendgrid.net', 'mailgun.org', 'amazonses.com', 'postmarkapp.com', 'mailchimp.com',
  'mandrill.com', 'mandrillapp.com', 'sparkpostmail.com', 'mailjet.com', 'sendinblue.com',
  'brevo.com', 'customer.io',
];

const endsWithDomain = (domain, suffix) => domain === suffix || domain.endsWith(`.${suffix}`);

function authProviderOf(domain) {
  if (!domain) return null;
  const key = Object.keys(AUTH_PROVIDERS).find(d => endsWithDomain(domain, d));
  return key ? AUTH_PROVIDERS[key] : null;
}

function isMailTransport(domain) {
  return !!domain && MAIL_TRANSPORTS.some(d => endsWithDomain(domain, d));
}

// Senders that are clearly one identifiable site: the companies in
// DOMAIN_GROUPS plus these. On a page that is not that site (or its company),
// their codes are never offered, even with a code field on screen: a page on
// one domain asking for a code that a well-known site emailed from its own
// domain is the classic phishing pattern.
const PROTECTED_SENDERS = [
  'stripe.com', 'coinbase.com', 'binance.com', 'kraken.com', 'gemini.com', 'robinhood.com',
  'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'capitalone.com', 'americanexpress.com', 'citi.com',
  'revolut.com', 'wise.com', 'venmo.com', 'cash.app', 'squareup.com', 'monzo.com',
  '1password.com', 'bitwarden.com', 'lastpass.com', 'okta.com', 'proton.me', 'protonmail.com',
  'yahoo.com', 'aol.com', 'zoho.com', 'linkedin.com', 'slack.com', 'salesforce.com', 'gitlab.com',
  'reddit.com', 'tiktok.com', 'snapchat.com', 'twitch.tv', 'telegram.org', 'whatsapp.com',
  'netflix.com', 'spotify.com', 'uber.com', 'airbnb.com', 'booking.com', 'ebay.com',
  'cloudflare.com', 'vercel.com', 'heroku.com', 'digitalocean.com', 'substack.com',
];
const PROTECTED_SENDER_SET = new Set(PROTECTED_SENDERS.map(getBaseDomain));

// Why a fresh code from this sender must not be offered on this page even
// though nothing ties them together, or null. Decided from the From header.
function blockReason(emailDomain, currentDomain) {
  if (isUserContentHost(currentDomain)) return 'blocked: page hosts user content';
  const senderBase = getBaseDomain(emailDomain);
  if (!senderBase) return 'blocked: no sender domain';
  if (PERSONAL_MAIL_DOMAINS.has(senderBase)) return 'blocked: personal mailbox';
  if (DOMAIN_GROUP_INDEX.has(senderBase) || PROTECTED_SENDER_SET.has(senderBase)) return `blocked: ${senderBase} is another site`;
  return null;
}

// Returns the reason the sender matches the site, or null.
//   context.senderName     display name from the From header
//   context.pageProviders  provider ids the page loads (from the content script)
function matchReason(emailDomain, currentDomain, emailSubject = '', emailBody = '', context = {}) {
  if (!emailDomain || !currentDomain) return null;
  if (isUserContentHost(currentDomain)) return null;
  const senderBase = getBaseDomain(emailDomain);
  const siteBase = getBaseDomain(currentDomain);

  if (senderBase === siteBase) return 'same-domain';

  // Personal mailboxes (anyone@gmail.com, anyone@outlook.com) never count as
  // the company: only the company's own sending domains do.
  const senderGroup = PERSONAL_MAIL_DOMAINS.has(senderBase) ? undefined : DOMAIN_GROUP_INDEX.get(senderBase);
  if (senderGroup !== undefined && senderGroup === DOMAIN_GROUP_INDEX.get(siteBase)) return 'same-company';

  const text = `${emailSubject}\n${emailBody}`.toLowerCase();
  const provider = authProviderOf(emailDomain);
  if (provider) {
    if (namesDomain(text, siteBase)) return 'provider-names-site-domain';
    const onPage = (context.pageProviders || []).includes(provider);
    if (onPage && brandNamed(currentDomain, `${context.senderName || ''}\n${emailSubject}`)) return 'provider-on-page-names-brand';
    return null;
  }
  if (isMailTransport(emailDomain) && namesDomain(text, siteBase)) return 'mail-service-names-site-domain';
  return null;
}

// Decided from the From header alone: could this sender's mail be for this
// site? Only then is the full message downloaded.
function senderMayMatch(emailDomain, currentDomain, context = {}) {
  if (!emailDomain || !currentDomain) return false;
  if (matchReason(emailDomain, currentDomain, '', '', context) !== null) return true;
  const provider = authProviderOf(emailDomain);
  if (provider) return (context.pageProviders || []).includes(provider);
  return isMailTransport(emailDomain);
}

function domainsMatch(emailDomain, currentDomain, emailSubject = '', emailBody = '', context = {}) {
  return matchReason(emailDomain, currentDomain, emailSubject, emailBody, context) !== null;
}

function namesDomain(lowerText, siteBase) {
  const escaped = siteBase.replace(/[.]/g, '\\.');
  return new RegExp(`(^|[^a-z0-9.-])(?:[a-z0-9-]+\\.)*${escaped}(?![a-z0-9-])`).test(lowerText);
}

// The site's registrable label: "app.usetapestry.dev" → "usetapestry",
// "accounts.example.co.uk" → "example".
function siteLabel(domain) {
  return ((getBaseDomain(domain) || domain || '').split('.')[0] || '').toLowerCase();
}

// Strict on purpose: a provider's email only names a brand, never a domain,
// so the brand must equal the page's registrable label exactly (as a whole
// word, case-insensitive). No prefix/suffix stripping, so "trytapestry.com"
// or "tapestryapp.com" never match an email that names "Tapestry".
function brandNamed(domain, text) {
  const label = siteLabel(domain);
  if (label.length < 3) return false;
  const escaped = label.replace(/[-]/g, '\\-');
  return new RegExp(`(^|[^a-z0-9-])${escaped}([^a-z0-9-]|$)`).test((text || '').toLowerCase());
}

// Why a provider email was not matched (for the diagnostics view only).
function providerMismatch(emailDomain, context = {}) {
  const provider = authProviderOf(emailDomain);
  if (!provider) return null;
  if (!(context.pageProviders || []).includes(provider)) return `no: ${provider} email, but this page does not load ${provider}`;
  return `no: ${provider} email does not name this site's exact name`;
}

// ---------------------------------------------------------------------------
// Code extraction

const CODE_WORDS = /\b(code|codes|verification|verify|verifying|otp|one[- ]time|passcode|pass code|pin|security|login|log in|log-in|sign(?:ing)?[- ]?in|signin|log(?:ging)?[- ]?in|confirm|confirmation|authenticat\w*|2fa|mfa|two[- ]factor|token|temporary|c[oó]digo|code de|bestätigungscode|kod)\b/i;

// Uppercase words that look code-like but are ordinary text.
const NOT_CODES = new Set(('HTTP HTTPS HTML CSS USA LLC INC LTD GMBH FAQ UTC GMT PST PDT EST EDT CET BST IST ' +
  'OTP PIN CODE CODES LOGIN EMAIL SIGN SIGNIN VERIFY TOKEN NOTE IMPORTANT URGENT ACTION REQUIRED WARNING NOTICE ' +
  'HELP TEAM SUPPORT ACCOUNT SECURITY PASSWORD RESET CONFIRM WELCOME HELLO THANKS PMB SUITE APT USD EUR GBP ' +
  'API SDK SMS MFA TWOFA ENTER COPY PASTE NEVER SHARE EXPIRES MINUTES IGNORE').split(' '));

function looksLikeLetterCode(token) {
  const chars = token.replace(/-/g, '');
  if (NOT_CODES.has(chars.toUpperCase()) && chars === chars.toUpperCase()) return false;
  const hasDigit = /\d/.test(chars);
  const hasUpper = /[A-Z]/.test(chars);
  const hasLower = /[a-z]/.test(chars);
  if (hasDigit && (hasUpper || hasLower)) return true;           // A7K2QX, x9f3kq
  if (!hasLower && hasUpper) return chars.length >= 5;            // QWERTY-style all caps
  if (hasUpper && hasLower) return /[A-Z]/.test(chars.slice(1)); // XkqzbT (not "Hello")
  return false;                                                   // lowercase words
}

// Finds the most likely one-time code in subject + body.
// Candidates: 4–8 digit runs, "123 456" / "123-456" split codes, and (unless
// the field only takes digits) letter or mixed codes of 4–12 characters.
// Each is scored by where it appears and what surrounds it; numbers that look
// like years, prices, phone numbers, colours or URLs, and tokens that look like
// ordinary words, references or tracking IDs, lose points. The code field's
// expected length and character set, when the page reveals them, break ties.
function findCodeCandidates(subject, body, expectedLength = 0, expectedCharset = null) {
  const candidates = [];
  const sources = [{ text: subject || '', inSubject: true }, { text: body || '', inSubject: false }];
  const numeric = /(?<![\w#$€£¥.,:/=-])(\d{3,4})[ \u00a0-](\d{3,4})(?![\w.,-]?\d)|(?<![\w#$€£¥.,:/=-])(\d{4,8})(?![\w%]|[.,]\d)/g;
  const lettered = /(?<![\w#@$€£¥.:/=&?-])([A-Za-z0-9]{4,12}|[A-Za-z0-9]{3,6}-[A-Za-z0-9]{3,6})(?![\w@]|[.:/-]\w)/g;

  const score = ({ text, inSubject }, start, length, code, kind) => {
    const before = text.slice(Math.max(0, start - 80), start);
    const after = text.slice(start + length, start + length + 40);
    let s = kind === 'letters' ? -1 : 0;
    if (inSubject) s += 3;
    if (CODE_WORDS.test(before.slice(-60))) s += 4;
    else if (CODE_WORDS.test(after)) s += 2;
    if (/[:：]\s*$/.test(before) || /\bis\s*$/i.test(before)) s += 2;
    if (/(^|\n)\s*$/.test(before) && /^\s*(\n|$)/.test(after)) s += kind === 'letters' ? 2 : 1; // on its own line
    if (code.length === 6) s += 2;
    if (expectedLength) s += code.length === expectedLength ? 3 : -3;
    if (/\b(ref|reference|order|invoice|ticket|case|account|acct|id|no\.?|number|tracking|confirmation number|serial|sku|#)\s*[:#]?\s*$/i.test(before)) s -= 4;
    if (/(https?:\/\/|www\.)\S*$/i.test(before)) s -= 6;
    return s;
  };

  for (const source of sources) {
    const { text } = source;
    for (const match of text.matchAll(numeric)) {
      const code = match[3] || `${match[1]}${match[2]}`;
      if (code.length < 4 || code.length > 8) continue;
      const start = match.index;
      const before = text.slice(Math.max(0, start - 80), start);
      const after = text.slice(start + match[0].length, start + match[0].length + 40);
      let s = score(source, start, match[0].length, code, 'digits');
      if (!match[3]) s -= 1;
      if (code.length === 4 && /^(19|20)\d{2}$/.test(code)) s -= 6;                    // year
      if (/[$€£¥]\s*$|\b(usd|eur|gbp)\s*$/i.test(before)) s -= 6;                         // price
      if (/(\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]*$/.test(before) && /^[\s.-]*\d{3,4}/.test(after)) s -= 6; // phone
      if (/^\s*(px|em|pt|%|ms|kb|mb)\b/i.test(after)) s -= 6;                              // css / sizes
      if (/^\s+([A-Z][a-z]+\s+){1,3}(st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|pkwy|suite|floor|plaza|sq)\b/i.test(after)) s -= 6; // street address
      if (/^(\d)\1+$/.test(code)) s -= 2;                                                  // 000000
      if ('0123456789'.includes(code) || '9876543210'.includes(code)) s -= 2;             // 123456
      candidates.push({ code, score: s, kind: 'digits' });
    }
    if (expectedCharset === 'digits') continue;
    for (const match of text.matchAll(lettered)) {
      const token = match[1];
      if (/^\d+$/.test(token.replace(/-/g, ''))) continue; // handled above
      if (!looksLikeLetterCode(token)) continue;
      const code = token.replace(/-/g, '');
      let s = score(source, match.index, token.length, code, 'letters');
      const strongContext = CODE_WORDS.test(text.slice(Math.max(0, match.index - 40), match.index)) && /([:：]|\bis)\s*$/i.test(text.slice(0, match.index));
      if (code.length > 8 && /\d/.test(code) && !strongContext && !(expectedLength && code.length === expectedLength)) s -= 1; // long IDs
      if (/^1Z[0-9A-Z]{16}$/.test(code) || /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(code)) s -= 8;    // parcel tracking numbers
      candidates.push({ code, score: s, kind: 'letters' });
    }
  }
  return candidates;
}

function extractCode(subject, body, expectedLength = 0, expectedCharset = null) {
  // The email must actually read like a verification email.
  if (!CODE_WORDS.test(`${subject}\n${body}`)) return null;
  const candidates = findCodeCandidates(subject, body, expectedLength, expectedCharset);
  candidates.sort((a, b) => b.score - a.score || (a.kind === 'digits' ? -1 : 1));
  const best = candidates[0];
  if (!best) return null;
  const threshold = best.kind === 'letters' ? 5 : 4;
  return best.score >= threshold ? best.code : null;
}

// Codes from a raw Gmail message (used by tests).
function extractCodes(emailData, expectedLength = 0, expectedCharset = null) {
  const texts = getMessageTexts(emailData.payload);
  const code = extractCodeFromTexts(getSubject(emailData), texts, expectedLength, expectedCharset);
  return code ? [code] : [];
}

// Plain text first; fall back to the HTML version when plain has no code.
function extractCodeFromTexts(subject, texts, expectedLength = 0, expectedCharset = null) {
  return extractCode(subject, texts.plain, expectedLength, expectedCharset)
    || (texts.html && texts.html !== texts.plain ? extractCode(subject, texts.html, expectedLength, expectedCharset) : null);
}

// ---------------------------------------------------------------------------
// Fetching with an in-memory cache

// Parsed messages keyed by Gmail message ID, so repeated polls don't
// re-download the same email. Entries expire after CACHE_TTL_MS and the cache
// disappears whenever the service worker stops. Nothing is persisted.
const CACHE_TTL_MS = 6 * 60 * 1000;
const messageCache = new Map();

function pruneMessageCache(now = Date.now()) {
  for (const [id, entry] of messageCache) {
    if (now - entry.cachedAt > CACHE_TTL_MS) messageCache.delete(id);
  }
}

let listCache = null; // { at, promise }

function listRecentMessageIds(token) {
  const now = Date.now();
  if (listCache && now - listCache.at < LIST_MIN_INTERVAL_MS) return listCache.promise;
  const promise = gmailGet(token, `messages?maxResults=${LIST_LIMIT}&fields=messages/id`).then(data => (data.messages || []).map(m => m.id));
  listCache = { at: now, promise };
  promise.catch(() => { if (listCache?.promise === promise) listCache = null; });
  return promise;
}

// Step 1 for every listed message: headers only (From) plus Gmail's received
// time and labels. No subject, snippet or body is downloaded at this stage.
async function getMessageMeta(token, messageId) {
  const cached = messageCache.get(messageId);
  if (cached) return cached;
  const emailData = await gmailGet(token, `messages/${messageId}?format=metadata&metadataHeaders=From&fields=labelIds,internalDate,payload/headers`);
  const labels = emailData.labelIds || [];
  const meta = {
    id: messageId,
    senderDomain: getSenderDomain(emailData),
    senderName: getHeader(emailData, 'from').replace(/<[^>]*>/g, '').replace(/"/g, '').trim(),
    outgoing: labels.includes('SENT') || labels.includes('DRAFT'),
    timestamp: parseInt(emailData.internalDate, 10),
    cachedAt: Date.now(),
    full: null
  };
  messageCache.set(messageId, meta);
  return meta;
}

// Step 2, only for messages inside the time window whose sender can match the
// current site: the full message, reduced to subject and text.
async function getFullText(token, meta) {
  if (meta.full) return meta.full;
  const emailData = await gmailGet(token, `messages/${meta.id}?format=full`);
  meta.full = { subject: getSubject(emailData), texts: getMessageTexts(emailData.payload) };
  return meta.full;
}

// ---------------------------------------------------------------------------
// Diagnostics (memory only; shown in the popup on request)

const MAX_DIAGNOSTICS = 10;
const diagnostics = [];

function recordDiagnostics(entry) {
  diagnostics.unshift(entry);
  diagnostics.length = Math.min(diagnostics.length, MAX_DIAGNOSTICS);
}

// Latest lookup summary, optionally for one site. Contains only counts, sender
// domains, match reasons and code lengths: never subjects, bodies or codes.
function getDiagnostics(domain) {
  const entry = domain ? diagnostics.find(d => d.site === domain) : diagnostics[0];
  return entry || null;
}
globalThis.fromgmailDiagnostics = getDiagnostics;

// ---------------------------------------------------------------------------
// Page fills for the popup's "Recent" list (memory only)

// When a click on the in-page suggestion has filled a code, the content script
// sends 'codeFilled'. Only the tab's hostname and the time are kept, in
// chrome.storage.session, which Chrome holds in memory and clears when the
// browser closes. Never the code, the email, its sender or subject.
const PAGE_FILLS_KEY = 'recentPageFills';
const PAGE_FILLS_LIMIT = 5;
let pageFillWrites = Promise.resolve();

function pageFillHost(sender) {
  try {
    const url = new URL(sender?.tab?.url || '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname : null;
  } catch {
    return null;
  }
}

function recordPageFill(host, now = Date.now()) {
  const write = pageFillWrites.then(async () => {
    const stored = (await chrome.storage.session.get(PAGE_FILLS_KEY))[PAGE_FILLS_KEY];
    const list = (Array.isArray(stored) ? stored : [])
      .filter(item => item && typeof item.domain === 'string' && Number.isFinite(item.timestamp))
      .map(({ domain, timestamp }) => ({ domain, timestamp }));
    list.unshift({ domain: host, timestamp: now });
    await chrome.storage.session.set({ [PAGE_FILLS_KEY]: list.slice(0, PAGE_FILLS_LIMIT) });
  });
  pageFillWrites = write.catch(() => {});
  return write;
}

// ---------------------------------------------------------------------------
// Lookup

// options (from the content script, describing the code field and page):
//   expectedLength   number of characters the field takes, when known
//   expectedCharset  'digits' when the field only accepts digits
//   pageProviders    sign-in provider ids whose code the page loads
const windowStartFor = (afterTimestamp, now = Date.now()) => Math.max(afterTimestamp || 0, now - LOOKBACK_MS);

async function findCodesForDomain(currentDomain, afterTimestamp = 0, options = {}) {
  if (typeof options === 'number') options = { expectedLength: options };
  const { expectedLength = 0, expectedCharset = null } = options;
  // 'field': the content script found an email-code field on the page. Fresh
  // codes are then offered unless a block rule applies (ranked: matching
  // sender first). Otherwise (the popup) only senders tied to the site count.
  const openMode = options.mode === 'field';
  // Unmatched codes must have arrived no earlier than this (the content script
  // sends the time the code field appeared, minus a minute).
  const unmatchedAfter = Math.max(windowStartFor(afterTimestamp), Number(options.unmatchedAfter) || 0);
  const pageProviders = (options.pageProviders || []).filter(p => Object.values(AUTH_PROVIDERS).includes(p));
  const now = Date.now();
  const windowStart = Math.max(afterTimestamp || 0, now - LOOKBACK_MS);
  const diag = {
    at: now,
    site: currentDomain,
    windowSeconds: Math.round((now - windowStart) / 1000),
    expectedLength: expectedLength || null,
    expectedCharset: expectedCharset || 'any',
    pageProviders,
    mode: openMode ? 'field' : 'site',
    stage: 'start',
    messagesListed: 0,
    messagesInWindow: 0,
    messages: [],
    result: 'none'
  };

  try {
    const results = await withToken(async (token) => {
      diag.stage = 'list';
      const ids = await listRecentMessageIds(token);
      diag.messagesListed = ids.length;
      pruneMessageCache(now);

      diag.stage = 'fetch';
      const found = [];
      for (const id of ids) {
        const meta = await getMessageMeta(token, id);
        if (meta.timestamp < windowStart) continue; // newest first, but don't rely on order
        if (meta.outgoing) continue;
        diag.messagesInWindow += 1;
        const entry = {
          sender: getBaseDomain(meta.senderDomain) || '?',
          ageSeconds: Math.round((now - meta.timestamp) / 1000),
          matched: 'no',
          codeLength: 0
        };
        diag.messages.push(entry);
        const context = { senderName: meta.senderName, pageProviders };
        const mayMatch = senderMayMatch(meta.senderDomain, currentDomain, context);
        const blocked = mayMatch ? null : (blockReason(meta.senderDomain, currentDomain)
          || (openMode && meta.timestamp < unmatchedAfter ? 'no: arrived before the code field appeared' : null));
        if (!mayMatch && (!openMode || blocked)) {
          entry.matched = blocked || providerMismatch(meta.senderDomain, context) || 'no';
          continue;
        }

        const { subject, texts } = await getFullText(token, meta);
        const reason = mayMatch ? matchReason(meta.senderDomain, currentDomain, subject, `${texts.plain}\n${texts.html}`, context) : null;
        // A sender that might have matched but did not: offer it unmatched
        // only in field mode and only if no block rule applies.
        const offerUnmatched = !reason && openMode && meta.timestamp >= unmatchedAfter && !blockReason(meta.senderDomain, currentDomain);
        const code = (reason || offerUnmatched) ? extractCodeFromTexts(subject, texts, expectedLength, expectedCharset) : null;
        entry.matched = reason || (offerUnmatched ? 'unmatched: offered with sender shown' : (providerMismatch(meta.senderDomain, context) || 'no'));
        entry.codeLength = code ? code.length : 0;
        if (code) {
          found.push({ codes: [code], senderDomain: meta.senderDomain, senderName: meta.senderName.slice(0, 60), subject, timestamp: meta.timestamp, matched: !!reason, site: getBaseDomain(currentDomain) || currentDomain });
        }
      }
      return found;
    });

    // A sender tied to the site wins; otherwise the newest code.
    results.sort((a, b) => (b.matched - a.matched) || (b.timestamp - a.timestamp));
    diag.stage = 'done';
    diag.result = results.length ? 'code-found'
      : diag.messagesInWindow === 0 ? 'no-recent-mail'
      : diag.messages.some(m => m.matched.startsWith('unmatched')) ? 'no-code-in-fresh-mail'
      : diag.messages.some(m => !m.matched.startsWith('no') && !m.matched.startsWith('blocked')) ? 'matched-but-no-code'
      : 'no-matching-sender';
    log('lookup', diag);
    return results;
  } catch (error) {
    diag.result = error instanceof GmailApiError ? `gmail-api-${error.status}` : 'not-connected';
    diag.error = error instanceof GmailApiError ? error.message : String(error?.message || error).slice(0, 120);
    log('lookup failed', diag);
    return [];
  } finally {
    recordDiagnostics(diag);
  }
}

// ---------------------------------------------------------------------------
// Messages from the content script and popup

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'findCodes') {
    findCodesForDomain(request.domain, request.afterTimestamp, {
      expectedLength: request.expectedLength,
      expectedCharset: request.expectedCharset,
      pageProviders: request.pageProviders,
      mode: request.mode === 'field' ? 'field' : 'site',
      unmatchedAfter: request.unmatchedAfter
    }).then(sendResponse);
    return true; // Keep channel open for async response
  }

  // The content script skipped a code field because the page says the code
  // was sent by text message or comes from an authenticator app. No Gmail
  // request is made; this only records why nothing was shown.
  if (request.action === 'fieldSkipped') {
    const channel = request.channel === 'authenticator' ? 'authenticator' : 'sms';
    recordDiagnostics({
      at: Date.now(),
      site: String(request.domain || '').slice(0, 253),
      result: `skipped-${channel}`,
      messages: []
    });
    sendResponse({ ok: true });
    return false;
  }

  if (request.action === 'codeFilled') {
    const host = pageFillHost(sender);
    if (!host) { sendResponse({ ok: false }); return false; }
    recordPageFill(host).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }

  if (request.action === 'getDiagnostics') {
    sendResponse(getDiagnostics(request.domain));
    return false;
  }

  if (request.action === 'checkAuth') {
    // Silent check — no interactive prompt
    chrome.identity.getAuthToken({ interactive: false }, (result) => {
      void chrome.runtime.lastError;
      const token = typeof result === 'string' ? result : result?.token;
      sendResponse({ authenticated: !!token });
    });
    return true;
  }

  if (request.action === 'disconnect') {
    chrome.identity.getAuthToken({ interactive: false }, (result) => {
      void chrome.runtime.lastError;
      const token = typeof result === 'string' ? result : result?.token;
      const finish = () => {
        messageCache.clear();
        listCache = null;
        diagnostics.length = 0;
        chrome.identity.clearAllCachedAuthTokens(() => {
          chrome.storage.local.remove(['authCached', 'recentFills']);
          Promise.resolve(chrome.storage.session.remove(PAGE_FILLS_KEY)).catch(() => {});
          sendResponse({ disconnected: true });
        });
      };
      if (!token) { finish(); return; }
      // Revoke the token with Google so the consent screen shows again
      fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `token=${encodeURIComponent(token)}`
      })
        .catch(() => {})
        .finally(() => chrome.identity.removeCachedAuthToken({ token }, finish));
    });
    return true;
  }

  if (request.action === 'authenticate') {
    // Interactive — opens OAuth consent flow
    getAuthToken(true)
      .then(() => sendResponse({ authenticated: true }))
      .catch((err) => {
        console.error('fromGmail: sign-in failed', err?.message || err);
        sendResponse({ authenticated: false });
      });
    return true;
  }
});
