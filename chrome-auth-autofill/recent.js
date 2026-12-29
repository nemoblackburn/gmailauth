// The popup's "Recent" list. Two sources, neither holds a code:
//   recentFills      chrome.storage.local    site + time when the user pressed
//                                            "Copy code" in the popup
//   recentPageFills  chrome.storage.session  site + time when the suggestion on
//                                            the page filled a code (in memory;
//                                            gone when the browser closes)
const RECENT_LIMIT = 5;

const validEntry = (item) => item && typeof item.domain === 'string' && Number.isFinite(item.timestamp);

// Both lists merged, newest first, each entry tagged with where it came from.
function mergeRecent(copied, filled, limit = RECENT_LIMIT) {
  const tag = (list, source) => (Array.isArray(list) ? list : [])
    .filter(validEntry)
    .map(({ domain, timestamp }) => ({ domain, timestamp, source }));
  return [...tag(copied, 'copied'), ...tag(filled, 'filled')]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, limit);
}

function recentLabel(entry) {
  return entry.source === 'filled' ? 'Filled' : 'Copied';
}
