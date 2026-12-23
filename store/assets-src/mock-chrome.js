// Minimal chrome.* mock so the real extension UI (content.js, popup.html/js)
// can be rendered with demo data for store screenshots. Never shipped.
(function () {
  const params = new URLSearchParams(location.search);
  const state = params.get('state') || 'code'; // connect | code | idle
  const now = Date.now();
  const demo = [{
    codes: ['482913'],
    senderDomain: 'northwind.app',
    subject: 'Your Northwind sign-in code',
    timestamp: now - 12000,
  }];
  const store = {
    authCached: state !== 'connect',
    recentFills: [
      { domain: 'github.com', timestamp: now - 3 * 60000 },
      { domain: 'app.linear.app', timestamp: now - 9 * 60000 },
    ],
  };
  function respond(msg) {
    if (msg.action === 'checkAuth') return { authenticated: state !== 'connect' };
    if (msg.action === 'findCodes') return state === 'code' ? demo : [];
    return {};
  }
  const listeners = { addListener() {}, removeListener() {} };
  window.chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        const r = respond(msg);
        if (typeof cb === 'function') setTimeout(() => cb(r), 0);
        return new Promise((res) => setTimeout(() => res(r), 150));
      },
      onMessage: listeners,
    },
    storage: {
      onChanged: listeners,
      local: {
        get(key, cb) {
          const out = {}; [].concat(key).forEach((k) => { if (k in store) out[k] = store[k]; });
          if (cb) setTimeout(() => cb(out), 0);
          return Promise.resolve(out);
        },
        set() { return Promise.resolve(); },
        remove() { return Promise.resolve(); },
      },
    },
    tabs: {
      query: () => Promise.resolve([{ id: 1, url: 'https://northwind.app/login/verify' }]),
      sendMessage: () => Promise.resolve({ ok: true }),
    },
    scripting: { insertCSS: () => Promise.resolve(), executeScript: () => Promise.resolve() },
  };
})();
