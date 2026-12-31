// Popup UI logic — manages 3 states: connect, code, idle

const stateConnect = document.getElementById('stateConnect');
const stateCode = document.getElementById('stateCode');
const stateIdle = document.getElementById('stateIdle');
const statusBadge = document.getElementById('statusBadge');
const trustFooter = document.getElementById('trustFooter');
const authButton = document.getElementById('authButton');
const codeDigits = document.getElementById('codeDigits');
const codeSource = document.getElementById('codeSource');
const codeTime = document.getElementById('codeTime');
const codeEmailFrom = document.getElementById('codeEmailFrom');
const codeEmailSnippet = document.getElementById('codeEmailSnippet');
const btnAutofill = document.getElementById('btnAutofill');
const recentList = document.getElementById('recentList');
const diagToggle = document.getElementById('diagToggle');
const diagPanel = document.getElementById('diagPanel');

let currentCode = null;
let currentDomain = null;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

// Drop any entries saved by older versions that included the code itself.
chrome.storage.local.get('recentFills', (result) => {
  const fills = result.recentFills || [];
  if (fills.some(item => 'code' in item)) {
    chrome.storage.local.set({ recentFills: fills.map(({ domain, timestamp }) => ({ domain, timestamp })) });
  }
});

function showState(name) {
  stateConnect.classList.remove('active');
  stateCode.classList.remove('active');
  stateIdle.classList.remove('active');

  diagToggle.classList.toggle('visible', name !== 'connect');
  if (name === 'connect') diagPanel.classList.remove('active');
  if (name === 'connect') {
    stateConnect.classList.add('active');
    statusBadge.classList.remove('visible');
    trustFooter.style.display = '';
  } else if (name === 'code') {
    stateCode.classList.add('active');
    statusBadge.classList.add('visible');
    trustFooter.style.display = 'none';
  } else {
    stateIdle.classList.add('active');
    statusBadge.classList.add('visible');
    trustFooter.style.display = 'none';
  }
}

function renderCodeDigits(code) {
  codeDigits.classList.toggle('long', code.length > 7);
  codeDigits.innerHTML = code.split('').map(d =>
    `<div class="code-digit">${escapeHtml(d)}</div>`
  ).join('');
}

function timeAgo(timestamp) {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes === 1) return '1 min ago';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

function renderRecent(history) {
  if (!history || history.length === 0) {
    recentList.innerHTML = '<div class="no-recent">No recent codes</div>';
    return;
  }

  recentList.innerHTML = history.map(item => `
    <div class="recent-item" data-source="${escapeHtml(item.source)}">
      <div class="recent-item-left">
        <span class="recent-item-name">${escapeHtml(item.domain || 'Unknown')}</span>
        <span class="recent-item-time">${timeAgo(item.timestamp)}</span>
      </div>
      <div class="recent-item-done">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M2 6L5 9L10 3" stroke="#2DD4A8" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        ${recentLabel(item)}
      </div>
    </div>
  `).join('');
}

async function checkStatus() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'checkAuth' });

    if (!response.authenticated) {
      chrome.storage.local.remove('authCached');
      showState('connect');
      return;
    }

    chrome.storage.local.set({ authCached: true });

    // Authenticated — check for active tab codes
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url) {
      const url = new URL(tab.url);
      const domain = url.hostname;
      currentDomain = domain;

      const codes = await chrome.runtime.sendMessage({
        action: 'findCodes',
        domain: domain,
        afterTimestamp: Date.now() - 5 * 60 * 1000
      });

      if (codes && codes.length > 0) {
        const latest = codes[0];
        currentCode = { code: latest.codes[0], tabId: tab.id };

        renderCodeDigits(latest.codes[0]);
        codeSource.textContent = `Code from ${[latest.senderName, latest.senderDomain].filter(Boolean).join(' · ') || 'Gmail'}`;
        codeTime.textContent = timeAgo(latest.timestamp);
        codeEmailFrom.textContent = latest.senderDomain || '';
        codeEmailSnippet.textContent = latest.subject || '';
        showState('code');
        return;
      }
    }

    // Connected but no active code
    const history = await getRecentHistory();
    renderRecent(history);
    showState('idle');

  } catch (error) {
    console.error('Status check error:', error);
    showState('connect');
  }
}

// Sites where the user pressed "Copy code" here (chrome.storage.local).
async function getCopiedHistory() {
  try {
    const result = await chrome.storage.local.get('recentFills');
    return result.recentFills || [];
  } catch {
    return [];
  }
}

// Sites where the suggestion on the page filled a code (chrome.storage.session,
// written by the background; memory only).
async function getPageFillHistory() {
  try {
    const result = await chrome.storage.session.get('recentPageFills');
    return result.recentPageFills || [];
  } catch {
    return [];
  }
}

async function getRecentHistory() {
  const [copied, filled] = await Promise.all([getCopiedHistory(), getPageFillHistory()]);
  return mergeRecent(copied, filled);
}

const confirmOverlay = document.getElementById('confirmOverlay');
const btnCancel = document.getElementById('btnCancel');
const btnConfirmDisconnect = document.getElementById('btnConfirmDisconnect');

// Disconnect flow
statusBadge.addEventListener('click', () => {
  if (!statusBadge.classList.contains('visible')) return;
  confirmOverlay.classList.add('active');
});

btnCancel.addEventListener('click', () => {
  confirmOverlay.classList.remove('active');
});

btnConfirmDisconnect.addEventListener('click', async () => {
  btnConfirmDisconnect.textContent = 'Disconnecting…';
  btnConfirmDisconnect.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ action: 'disconnect' });
    if (!response?.disconnected) {
      throw new Error('Disconnect failed');
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      try {
        await chrome.tabs.sendMessage(tab.id, { action: 'authChanged', authenticated: false });
      } catch {
        // Ignore tabs where the content script is not present.
      }
    }

    currentCode = null;
    showState('connect');
  } catch (e) {
    console.error('Disconnect error:', e);
  } finally {
    confirmOverlay.classList.remove('active');
    btnConfirmDisconnect.textContent = 'Disconnect';
    btnConfirmDisconnect.disabled = false;
  }
});

// Auth button
const authButtonDefaultHTML = authButton.innerHTML;

authButton.addEventListener('click', async () => {
  console.log('🔑 Connect Gmail clicked');
  authButton.disabled = true;
  authButton.innerHTML = 'Connecting…';

  try {
    // This triggers the interactive OAuth consent flow.
    // Note: Chrome may close the popup when the OAuth window opens.
    // If that happens, the next popup open will detect auth via checkStatus().
    console.log('🔑 Sending authenticate message to background...');
    const response = await chrome.runtime.sendMessage({ action: 'authenticate' });
    console.log('🔑 Auth response:', response);
    if (response && response.authenticated) {
      // Ensure content script is loaded (may not be on tabs opened before install)
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id && tab.url && !tab.url.startsWith('chrome://')) {
        try {
          // Try sending a message first — if it fails, the content script isn't loaded
          await chrome.tabs.sendMessage(tab.id, { action: 'authChanged', authenticated: true });
        } catch {
          // Content script not loaded — inject it
          await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['styles/autofill.css'] });
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
        }
      }
      await checkStatus();
    } else {
      console.log('🔑 Auth failed or cancelled');
      authButton.innerHTML = authButtonDefaultHTML;
    }
  } catch (error) {
    console.error('🔑 Auth error:', error);
    authButton.innerHTML = authButtonDefaultHTML;
  } finally {
    authButton.disabled = false;
  }
});

// Copy code button
btnAutofill.addEventListener('click', async () => {
  if (!currentCode) return;

  try {
    await navigator.clipboard.writeText(currentCode.code);
    btnAutofill.textContent = 'Copied!';
    setTimeout(() => { btnAutofill.textContent = 'Copy code'; }, 1500);

    // Save to recent history
    const history = await getCopiedHistory();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const domain = tab?.url ? new URL(tab.url).hostname : 'Unknown';

    // Only the site and time are kept for the "recent" list; the code itself is never stored.
    history.unshift({ domain, timestamp: Date.now() });
    if (history.length > 5) history.pop();
    await chrome.storage.local.set({ recentFills: history });

  } catch (error) {
    console.error('Copy error:', error);
  }
});

// Init — show cached state instantly, then verify with real check
chrome.storage.local.get('authCached', (result) => {
  if (result.authCached) {
    // Show idle immediately while we check for codes
    showState('idle');
  } else {
    showState('connect');
  }
  checkStatus();
});

// Diagnostics — shows what the last lookup for this site saw. Read from the
// background worker's memory; contains no codes, subjects or addresses.
const DIAG_HINTS = {
  'not-connected': "Gmail isn't connected, or Google's sign-in expired. Click Connected → Disconnect, then Connect Gmail again.",
  'no-recent-mail': 'No email has arrived in the last 5 minutes. Request a new code on the site, then open this again.',
  'no-matching-sender': "Emails arrived, but none is from this site's domain. If the code email is listed below under another domain, fromGmail doesn't know that domain belongs to this site. For sign-in services such as Dynamic, the email must name this site's exact name; that rule protects you from look-alike sites. Copy the details and report it.",
  'matched-but-no-code': 'An email from this site arrived, but no code could be found in it. Copy the details and report it.',
  'no-code-in-fresh-mail': 'Emails arrived in the last 5 minutes, but no code could be found in them. Copy the details and report it.',
  'code-found': 'A code was found. If it did not appear under the field, click into the code field once.',
  'skipped-sms': "Skipped: this page says the code was sent by text message, so fromGmail didn't look in Gmail and showed nothing. If the code was actually emailed, copy the details and report it.",
  'skipped-authenticator': "Skipped: this page says the code comes from an authenticator app, so fromGmail didn't look in Gmail and showed nothing. If the code was actually emailed, copy the details and report it.",
};

function renderDiagnostics(d) {
  diagPanel.textContent = '';
  const add = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; el.textContent = text; diagPanel.appendChild(el); return el; };
  add('div', 'diag-title', `Last check for ${currentDomain || 'this tab'}`);
  if (!d) {
    add('div', 'diag-hint', 'No check has run for this site yet. Open the page with the code field, wait a few seconds, then open this again.');
    return '';
  }
  if (d.result.startsWith('skipped-')) {
    const lines = [`site: ${d.site}`, `checked: ${Math.round((Date.now() - d.at) / 1000)}s ago`, `result: ${d.result}`];
    lines.forEach(line => add('div', 'diag-row', line));
    add('div', 'diag-hint', DIAG_HINTS[d.result]);
    const text = ['fromGmail diagnostics', ...lines].join('\n');
    const copy = add('button', '', 'Copy details');
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(text);
      copy.textContent = 'Copied';
    });
    return text;
  }
  const lines = [
    `site: ${d.site}`,
    `checked: ${Math.round((Date.now() - d.at) / 1000)}s ago`,
    `result: ${d.result}${d.error ? ` (${d.error})` : ''}`,
    `emails in last ${Math.round(d.windowSeconds / 60)} min: ${d.messagesInWindow} of ${d.messagesListed} newest`,
    `expected code length: ${d.expectedLength || 'unknown'}`,
  ];
  lines.forEach(line => add('div', 'diag-row', line));
  const list = add('ul', 'diag-msgs', '');
  d.messages.forEach(m => {
    const li = document.createElement('li');
    li.textContent = `${m.sender} · ${m.ageSeconds}s ago · match: ${m.matched} · code: ${m.codeLength ? `${m.codeLength} characters` : 'none'}`;
    list.appendChild(li);
  });
  add('div', 'diag-hint', DIAG_HINTS[d.result] || "Google returned an error. Click Connected → Disconnect, then Connect Gmail again.");
  const text = ['fromGmail diagnostics', ...lines, ...d.messages.map(m => `- ${m.sender} ${m.ageSeconds}s match=${m.matched} code=${m.codeLength}`)].join('\n');
  const copy = add('button', '', 'Copy details');
  copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(text);
    copy.textContent = 'Copied';
  });
  return text;
}

diagToggle.addEventListener('click', async () => {
  if (diagPanel.classList.contains('active')) {
    diagPanel.classList.remove('active');
    return;
  }
  const d = await chrome.runtime.sendMessage({ action: 'getDiagnostics', domain: currentDomain });
  renderDiagnostics(d);
  diagPanel.classList.add('active');
});
