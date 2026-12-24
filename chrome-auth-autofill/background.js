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

// Second-level public suffixes common enough to matter, so that
// "accounts.example.co.uk" is treated as example.co.uk, not co.uk.
const MULTI_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'ltd.uk', 'plc.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'org.nz', 'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'or.kr',
  'com.br', 'com.mx', 'com.ar', 'com.co', 'com.tr', 'com.sg', 'com.my', 'com.hk', 'com.tw', 'com.cn',
  'co.in', 'net.in', 'org.in', 'co.za', 'co.id', 'co.il', 'com.ph', 'com.vn', 'com.pk', 'com.ng', 'com.eg',
  'com.sa', 'com.ua', 'co.th', 'com.pe', 'com.ec',
]);

function getBaseDomain(domain) {
  if (!domain) return null;
  const parts = domain.toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  return MULTI_PART_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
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
  ['amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.ca', 'amazon.fr', 'amazon.es', 'amazon.it', 'amazon.co.jp', 'amazon.com.au', 'amazon.in', 'aws.amazon.com', 'amazonaws.com'],
  ['notion.so', 'notion.com', 'makenotion.com'],
  ['atlassian.com', 'atlassian.net', 'bitbucket.org', 'trello.com'],
  ['discord.com', 'discordapp.com', 'discord.gg'],
  ['dropbox.com', 'dropboxmail.com'],
  ['zoom.us', 'zoom.com'],
  ['paypal.com', 'paypal.co.uk', 'paypal.de'],
  ['steampowered.com', 'steamcommunity.com'],
  ['epicgames.com', 'unrealengine.com'],
  ['github.com', 'githubusercontent.com'],
  ['adobe.com', 'adobelogin.com'],
  ['shopify.com', 'myshopify.com'],
];
const PERSONAL_MAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'live.com', 'hotmail.com', 'icloud.com', 'me.com']);
const DOMAIN_GROUP_INDEX = new Map();
DOMAIN_GROUPS.forEach((group, i) => group.forEach(d => DOMAIN_GROUP_INDEX.set(getBaseDomain(d), i)));

// Email delivery services that send on behalf of many companies. Mail from
// these only matches when the email itself names the site's brand.
const SENDING_SERVICES = [
  'dynamic.xyz', 'dynamicauth.com', 'privy.io', 'sendgrid.net', 'mailgun.org', 'amazonses.com',
  'postmarkapp.com', 'mailchimp.com', 'mandrill.com', 'mandrillapp.com', 'sparkpostmail.com',
  'mailjet.com', 'sendinblue.com', 'brevo.com', 'customer.io', 'auth0.com', 'clerk.dev',
  'clerk.com', 'stytch.com', 'workos.com', 'magic.link', 'supabase.io', 'firebaseapp.com',
];

// Returns the reason the sender matches the site, or null.
function matchReason(emailDomain, currentDomain, emailSubject = '', emailBody = '') {
  if (!emailDomain || !currentDomain) return null;
  const senderBase = getBaseDomain(emailDomain);
  const siteBase = getBaseDomain(currentDomain);

  if (senderBase === siteBase) return 'same-domain';

  // Personal mailboxes (anyone@gmail.com, anyone@outlook.com) never count as
  // the company: only the company's own sending domains do.
  const senderGroup = PERSONAL_MAIL_DOMAINS.has(senderBase) ? undefined : DOMAIN_GROUP_INDEX.get(senderBase);
  if (senderGroup !== undefined && senderGroup === DOMAIN_GROUP_INDEX.get(siteBase)) return 'same-company';

  if (isSendingService(emailDomain)) {
    const fullEmailText = `${emailSubject} ${emailBody}`.toLowerCase();
    if (fullEmailText.includes(siteBase)) return 'sending-service-names-domain';
    if (extractBrandKeywords(currentDomain).some(keyword => fullEmailText.includes(keyword))) {
      return 'sending-service-names-brand';
    }
  }
  return null;
}

// Decided from the From header alone: could this sender's mail be for this
// site? Only then is the full message downloaded.
function senderMayMatch(emailDomain, currentDomain) {
  if (!emailDomain || !currentDomain) return false;
  if (matchReason(emailDomain, currentDomain) !== null) return true;
  return isSendingService(emailDomain);
}

function isSendingService(emailDomain) {
  return SENDING_SERVICES.some(service => emailDomain === service || emailDomain.endsWith(`.${service}`));
}

function domainsMatch(emailDomain, currentDomain, emailSubject = '', emailBody = '') {
  return matchReason(emailDomain, currentDomain, emailSubject, emailBody) !== null;
}

// Extract brand-specific keywords from domain (not generic words)
// e.g., "app.usetapestry.dev" -> ["usetapestry", "tapestry"]
function extractBrandKeywords(domain) {
  if (!domain) return [];
  const keywords = new Set();
  const genericPrefixes = ['use', 'get', 'try', 'go', 'my', 'the', 'app'];
  const genericSuffixes = ['app', 'hq', 'io', 'co', 'inc', 'labs', 'tech'];
  const genericWords = new Set([
    'app', 'www', 'api', 'auth', 'login', 'mail', 'email', 'account', 'accounts', 'secure', 'id', 'sso',
    'dev', 'staging', 'prod', 'test', 'beta', 'admin', 'signin', 'verify',
    'dashboard', 'portal', 'web', 'mobile', 'cloud'
  ]);

  const base = getBaseDomain(domain) || domain;
  const label = base.split('.')[0].toLowerCase();
  for (const part of label.split('-')) {
    if (genericWords.has(part)) continue;
    if (part.length >= 5) keywords.add(part);
    for (const prefix of genericPrefixes) {
      if (part.startsWith(prefix) && part.length > prefix.length + 3) {
        const core = part.slice(prefix.length);
        if (core.length >= 4 && !genericWords.has(core)) keywords.add(core);
      }
    }
    for (const suffix of genericSuffixes) {
      if (part.endsWith(suffix) && part.length > suffix.length + 3) {
        const core = part.slice(0, -suffix.length);
        if (core.length >= 4 && !genericWords.has(core)) keywords.add(core);
      }
    }
  }
  return Array.from(keywords);
}

// ---------------------------------------------------------------------------
// Code extraction

const CODE_WORDS = /\b(code|codes|verification|verify|verifying|otp|one[- ]time|passcode|pass code|pin|security|login|log in|log-in|sign(?:ing)?[- ]?in|signin|log(?:ging)?[- ]?in|confirm|confirmation|authenticat\w*|2fa|mfa|two[- ]factor|token|temporary|c[oó]digo|code de|bestätigungscode|kod)\b/i;

// Finds the most likely one-time code in subject + body.
// Candidates are 4–8 digit runs, plus "123 456" / "123-456" split codes.
// Each is scored by where it appears and what surrounds it; numbers that look
// like years, prices, phone numbers, colours, dates or URLs lose points.
// expectedLength (from the code field, when known) breaks ties.
function findCodeCandidates(subject, body, expectedLength = 0) {
  const candidates = [];
  const sources = [{ text: subject || '', inSubject: true }, { text: body || '', inSubject: false }];
  const pattern = /(?<![\w#$€£¥.,:/=-])(\d{3,4})[ \u00a0-](\d{3,4})(?![\w.,-]?\d)|(?<![\w#$€£¥.,:/=-])(\d{4,8})(?![\w%]|[.,]\d)/g;

  for (const { text, inSubject } of sources) {
    for (const match of text.matchAll(pattern)) {
      const code = match[3] || `${match[1]}${match[2]}`;
      const split = !match[3];
      if (code.length < 4 || code.length > 8) continue;
      const start = match.index;
      const before = text.slice(Math.max(0, start - 80), start);
      const after = text.slice(start + match[0].length, start + match[0].length + 40);
      let score = 0;

      if (inSubject) score += 3;
      if (CODE_WORDS.test(before.slice(-60))) score += 4;
      else if (CODE_WORDS.test(after)) score += 2;
      if (/[:：]\s*$/.test(before) || /\bis\s*$/i.test(before)) score += 2;
      if (/^\s*$/.test(text.slice(Math.max(0, start - 2), start)) && /^\s*(\n|$)/.test(after)) score += 1; // on its own line
      if (code.length === 6) score += 2;
      if (expectedLength && code.length === expectedLength) score += 3;
      else if (expectedLength && code.length !== expectedLength) score -= 3;
      if (split) score -= 1;

      if (code.length === 4 && /^(19|20)\d{2}$/.test(code)) score -= 6;                    // year
      if (/[$€£¥]\s*$|\b(usd|eur|gbp)\s*$/i.test(before)) score -= 6;                         // price
      if (/(\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]*$/.test(before) && /^[\s.-]*\d{3,4}/.test(after)) score -= 6; // phone
      if (/\b(ref|reference|order|invoice|ticket|case|account|acct|id|no\.?|number|#)\s*[:#]?\s*$/i.test(before)) score -= 4;
      if (/^\s*(px|em|pt|%|ms|kb|mb)\b/i.test(after)) score -= 6;                              // css / sizes
      if (/(https?:\/\/|www\.)\S*$/i.test(before)) score -= 6;                                 // inside a URL
      if (/^(\d)\1+$/.test(code)) score -= 2;                                                  // 000000
      if ('0123456789'.includes(code) || '9876543210'.includes(code)) score -= 2;             // 123456

      candidates.push({ code, score });
    }
  }
  return candidates;
}

function extractCode(subject, body, expectedLength = 0) {
  const candidates = findCodeCandidates(subject, body, expectedLength);
  // The email must actually read like a verification email.
  if (!CODE_WORDS.test(`${subject}\n${body}`)) return null;
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best && best.score >= 4 ? best.code : null;
}

// Backwards-compatible helper used by tests: codes from a raw Gmail message.
function extractCodes(emailData, expectedLength = 0) {
  const texts = getMessageTexts(emailData.payload);
  const code = extractCodeFromTexts(getSubject(emailData), texts, expectedLength);
  return code ? [code] : [];
}

// Plain text first; fall back to the HTML version when plain has no code.
function extractCodeFromTexts(subject, texts, expectedLength = 0) {
  return extractCode(subject, texts.plain, expectedLength)
    || (texts.html && texts.html !== texts.plain ? extractCode(subject, texts.html, expectedLength) : null);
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
// Lookup

async function findCodesForDomain(currentDomain, afterTimestamp = 0, expectedLength = 0) {
  const now = Date.now();
  const windowStart = Math.max(afterTimestamp || 0, now - LOOKBACK_MS);
  const diag = {
    at: now,
    site: currentDomain,
    windowSeconds: Math.round((now - windowStart) / 1000),
    expectedLength: expectedLength || null,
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
        if (!senderMayMatch(meta.senderDomain, currentDomain)) continue;

        const { subject, texts } = await getFullText(token, meta);
        const reason = matchReason(meta.senderDomain, currentDomain, subject, `${texts.plain}\n${texts.html}`);
        const code = reason ? extractCodeFromTexts(subject, texts, expectedLength) : null;
        entry.matched = reason || 'no';
        entry.codeLength = code ? code.length : 0;
        if (code) {
          found.push({ codes: [code], senderDomain: meta.senderDomain, subject, timestamp: meta.timestamp });
        }
      }
      return found;
    });

    results.sort((a, b) => b.timestamp - a.timestamp);
    diag.stage = 'done';
    diag.result = results.length ? 'code-found'
      : diag.messagesInWindow === 0 ? 'no-recent-mail'
      : diag.messages.some(m => m.matched !== 'no') ? 'matched-but-no-code'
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
    findCodesForDomain(request.domain, request.afterTimestamp, request.expectedLength).then(sendResponse);
    return true; // Keep channel open for async response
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
