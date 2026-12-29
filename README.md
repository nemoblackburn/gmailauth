# fromGmail

Chrome extension that auto-fills verification codes from your Gmail inbox. No tab switching, no copy-pasting.

## How it works

1. A verification code arrives in Gmail
2. fromGmail detects it instantly
3. The code fills automatically on the page

## Install

Get it from the [Chrome Web Store](#) or load it unpacked:

```
git clone https://github.com/nemoblackburn/gmailauth.git
```

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select the `chrome-auth-autofill` folder

## Privacy

- Codes are read locally and never stored
- Checks only while a code field is on screen (or the popup is open); reads only the sender, time and labels of your newest messages, and opens a message only if it arrived in the last 5 minutes from the site you're on
- Your browser talks directly to Google; there is no fromGmail server
- Requires `gmail.readonly` — never sends or modifies emails

Full policy: [fromgmail.com/privacy](https://www.fromgmail.com/privacy)

## Build & publish

```
npm test          # unit tests for the background worker
npm run build     # validates and writes dist/fromgmail-<version>.zip for the Chrome Web Store
npm run icons     # re-render icons/icon{16,32,48,128}.png from icons/icon.svg (needs Google Chrome)
```

Store listing copy, permission justifications and data-use answers: [`store/listing.md`](store/listing.md).
Google OAuth production / verification checklist: [`store/OAUTH.md`](store/OAUTH.md).

## Structure

```
chrome-auth-autofill/   # Chrome extension
landing/                # Marketing site (fromgmail.com)
store/                  # Web Store listing copy, OAuth checklist, screenshots
tools/                  # build, validation, tests, icon rendering
```

## License

MIT
