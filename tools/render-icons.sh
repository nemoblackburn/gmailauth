#!/usr/bin/env bash
# Renders chrome-auth-autofill/icons/icon{16,32,48,128}.png from icons/icon.svg
# using headless Google Chrome (transparent background). macOS path by default;
# override with CHROME=/path/to/chrome.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ICONS="$ROOT/chrome-auth-autofill/icons"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
for size in 16 32 48 128; do
  # Chrome Web Store guideline: the 128px icon is 96px of art with transparent padding.
  # Smaller toolbar sizes stay full-bleed so they remain legible.
  pad=0; [ "$size" = 128 ] && pad=16
  art=$((size - 2 * pad))
  cat > "$TMP/i$size.html" <<HTML
<!doctype html><html><head><style>html,body{margin:0;background:transparent}
img{display:block;margin:${pad}px;width:${art}px;height:${art}px}</style></head>
<body><img src="file://$ICONS/icon.svg"></body></html>
HTML
  "$CHROME" --headless --disable-gpu --hide-scrollbars --allow-file-access-from-files \
    --default-background-color=00000000 --force-device-scale-factor=1 \
    --window-size=$size,$size --screenshot="$ICONS/icon$size.png" "file://$TMP/i$size.html" >/dev/null 2>&1
  echo "icon$size.png"
done
