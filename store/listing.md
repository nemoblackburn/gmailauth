# Chrome Web Store listing — fromGmail

> **Status 2026-12-23:** the Store listing tab of draft `jnefhllmmkkiedjpmnccccdmepefnjil` has been filled in from this file and saved: description, category Tools, language English (US), icon, 4 screenshots, small promo tile, Official URL `fromgmail.com`, homepage and support URL `https://www.fromgmail.com`. The Privacy, Distribution and Test instructions tabs are **not** filled in; those are the owner's declarations.

> **Submitted 1.0.1 on 2026-12-29 (15:12 local time).**
> - Package: `dist/fromgmail-1.0.1.zip`, built from `main` 050c2a9, sha256 `93563e4f2f9f821fed0580da9ea0cfad180a1294df3df27620e299202e40962b`.
> - Draft check: the draft CRX was downloaded from the dashboard and unpacked. It matched the build except for what the store adds (`_metadata/` and `update_url` in the manifest). The draft showed version 1.0.1 with the same permissions as 1.0.0 (identity, storage, activeTab, scripting, host permission).
> - Privacy tab: only the two justifications were changed. The dashboard asked nothing new. The remote-code question is no longer shown on the Privacy tab.
> - **Not yet in the dashboard; enter with the next store submission:** the corrected "Narrow:" sentence in the detailed description below. It now says the extension reads the sender, time and labels, not "just the sender". The dashboard still has the old wording, which can't change while 1.0.1 is pending review.
> - Store listing, distribution and test instructions were left unchanged.
> - Submitted with "Publish automatically after it has passed review" ticked. The dashboard then showed "Status: Pending review" and "This draft is pending review", and the public listing still showed 1.0.0.

Everything to paste into the [Developer Dashboard](https://chrome.google.com/webstore/devconsole).
The data-use answers below come from reading the code (`chrome-auth-autofill/`) as of this commit.
If the code changes, re-check them before resubmitting.

Upload: `npm run build` → `dist/fromgmail-<version>.zip`

---

## Store listing tab

**Name** (from manifest): `fromGmail`

**Summary** (from manifest `description`, 132 chars max):

> Autofill sign-in verification codes from your Gmail inbox. Read-only access, processed locally in your browser.

**Category:** Productivity → Tools

**Language:** English (United States)

**Detailed description:**

```
Stop switching tabs to find sign-in codes.

When a website emails you a verification code, fromGmail finds it in your Gmail inbox and offers it right under the code field. Click it and the code is filled in, including code inputs with one box per character.

HOW IT WORKS
1. Connect your Gmail once from the toolbar popup (read-only access).
2. Sign in to a website that emails you a code.
3. When the code arrives, fromGmail shows it under the code field. Click to fill.

You can also open the popup to see the latest code for the site you're on and copy it.

PRIVATE BY DESIGN
• Read-only: fromGmail can't send, delete or change your email.
• Narrow: it checks only while a code field is on screen or the popup is open. It reads only the sender, time and labels of your newest messages, and opens a message only if it arrived in the last 5 minutes from the site you're on.
• Matched: codes are only offered on the site that sent them, another site of the same company (for example microsoft.com and live.com), or a site that uses a sign-in service (such as Dynamic or Privy) and is named in that service's email.
• Local: your browser talks directly to Google. There is no fromGmail server, and codes and email content are never stored or sent anywhere.
• No analytics, no tracking, no ads.
• Disconnect any time from the popup. This revokes access with Google.

Works with number codes (4 to 8 digits) and letter or mixed codes (4 to 12 characters), as used for email sign-in and two-factor codes.

Not working on a site? Open the popup and click "Not working? Show details" to see what fromGmail found.

Privacy policy: https://www.fromgmail.com/privacy
```

**Graphic assets** (all in `store/assets/`, rendered by `store/assets-src/render.cjs`):

| Field | File | Size |
|---|---|---|
| Store icon | `chrome-auth-autofill/icons/icon128.png` | 128×128 |
| Screenshot 1 | `screenshot-1-suggestion.png` | 1280×800 |
| Screenshot 2 | `screenshot-2-filled.png` | 1280×800 |
| Screenshot 3 | `screenshot-3-popup.png` | 1280×800 |
| Screenshot 4 | `screenshot-4-privacy.png` | 1280×800 |
| Small promo tile | `promo-small-440x280.png` | 440×280 |

The screenshots show the extension's real UI (the actual `content.js`, `autofill.css` and `popup.html`) with demo data on a fictional "Northwind" sign-in page.

**Official URL:** `fromgmail.com` (verified Search Console domain)
**Homepage URL:** `https://www.fromgmail.com`
**Support URL:** `https://www.fromgmail.com`

---

## Privacy practices tab

### Single purpose

```
fromGmail has one purpose: when a website emails you a sign-in verification code, it finds that code in your Gmail inbox and fills it into that website's code field.
```

### Permission justifications

These are the exact texts saved in the dashboard draft (Privacy tab), in the dashboard's order.

> **Entered in the dashboard on 2026-12-29 for 1.0.1:** the **Host permission** and **storage** justifications below now match the dashboard exactly. They cover page fills listed in the popup's "Recent" list (hostname and time, in `chrome.storage.session`). The other justifications, the single purpose, the data types ticked, the three certifications and the privacy policy URL were checked against the dashboard and left unchanged.

**activeTab**

```
When the user clicks the fromGmail toolbar icon, activeTab gives the popup temporary access to the current tab. The popup reads that tab's address to look up the verification code for that site. Right after the user connects Gmail, it is also what lets the popup start code detection on a tab that was already open before installation (see the scripting justification). The content script's match pattern does not give the popup this access, so without activeTab the popup cannot tell which site the user is on.
```

**Host permission** (the dashboard asks for this because of the content script's `matches: ["<all_urls>"]`; `host_permissions` is empty)

```
The extension declares no host_permissions. This is the content script's <all_urls> match pattern. Code fields appear on whatever site the user is signing in to, so the content script runs on all sites to notice them. On each page it only looks at form inputs, their labels and nearby text to decide whether a field is a code field, and at the page's markup (addresses of scripts, stylesheets, images and frames, and sign-in widget elements) to recognise embedded sign-in services (such as Dynamic or Privy) that email codes from their own domain. It does not look at network activity. It passes the background only the service's name, why a field was skipped (code sent by SMS or an authenticator app), and that a click filled a code (never the code). The code is filled in only when the user clicks it. Page content is not stored or sent anywhere; after a fill, only the site's hostname and the time are kept in memory for the popup's "Recent" list.
```

**identity**

```
Used to sign the user in to their Google account with chrome.identity.getAuthToken and obtain a read-only Gmail (gmail.readonly) token. The interactive Google sign-in only opens when the user clicks "Connect Gmail" in the popup. Background code-lookups and connection checks request the token non-interactively. Disconnect revokes the token with Google and clears Chrome's cached tokens.
```

**scripting**

```
Used only right after the user clicks "Connect Gmail": if the active tab was opened before the extension was installed, it has no content script yet, so the popup injects the extension's own bundled content.js and autofill.css into that tab (chrome.scripting.executeScript / insertCSS with packaged files). No remote or dynamically generated code is ever injected.
```

**storage**

```
chrome.storage.local holds two things on the user's device: a "connected" flag, so the popup and content scripts know whether Gmail is connected, and a "Recent" list of up to 5 entries (website hostname and time) recorded when the user copies a code from the popup. chrome.storage.session, which Chrome keeps in memory and clears when the browser closes, holds up to 5 more entries (website hostname and time) recorded when the user's click on the in-page suggestion fills a code; the popup's "Recent" list shows both. Verification codes and email content are never stored. All of these are deleted when the user clicks Disconnect.
```

Why `activeTab` stays: a test loading the package in Chromium showed that, without a user gesture, an extension page can neither read the tab URL nor inject into the tab. The `<all_urls>` content-script match doesn't grant either. The popup relies on the access `activeTab` grants when the toolbar icon is clicked. (Gmail API and token-revocation requests need no host permission because Google's endpoints allow CORS.)

### Remote code

> **No, I am not using remote code.** All JavaScript is bundled in the package. The popup's fonts are bundled too. The only network requests are to the Gmail API (`gmail.googleapis.com/gmail/v1`) and Google's OAuth revoke endpoint (`oauth2.googleapis.com/revoke`), and they fetch data, not code.

### Data usage: what the code actually does

| Data | Handled? | Details from the code |
|---|---|---|
| Personal communications (emails) | **Yes** | `background.js` lists the 15 newest message IDs and reads only the From header, received time and labels of each (`format=metadata`, `fields` restricted). For messages from the last 5 minutes whose sender can belong to the current site (same domain, same company, a sign-in service the page loads, or an email-delivery service), it downloads the message and reads subject and text (plain and HTML-as-text) to find a code (4–8 digits, or 4–12 letters/mixed). What it read is cached in service-worker memory for up to 6 minutes. A troubleshooting summary of the last 10 checks (site, sender domains, match results, code lengths; no codes or text) is kept in memory too. Nothing is written to disk or sent anywhere except the requests to Google. |
| Authentication information | **Yes** | The extracted one-time codes are verification codes. They are shown to the user and filled into the page only when the user clicks. They are never stored. The Google OAuth token is managed by Chrome's identity API. |
| Website content | Read locally, not collected | `content.js` looks at input attributes, labels and nearby form text on the current page to recognise code fields, and at the page's markup (addresses in script/link/iframe/img elements and sign-in widget markers) to recognise embedded sign-in services; network activity is not read, and only the service name, e.g. "dynamic", the reason a field was skipped, and a notice that the user's click filled a code (no code) are passed to the background. No page content is stored or transmitted. |
| Web history | Stored locally only | The popup's "Recent" list: up to 5 hostnames with timestamps in `chrome.storage.local` (sites where the user copied a code from the popup) and up to 5 in `chrome.storage.session` (sites where a click on the in-page suggestion filled a code; in memory only, cleared when the browser closes). It never leaves the device and is cleared on Disconnect. |
| PII, health, financial, location, user activity | No | Not accessed. |

**Owner decision (2026-12-23):** tick **Personal communications**, **Authentication information**, **Website content** and **Web history**. Chrome's [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) says disclosure applies even when data is only processed on the device.

**Certifications** (all three are true of the current code; the owner must tick them):
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** `https://www.fromgmail.com/privacy`
(Live at that URL since PR #7 deployed. Effective date December 29, 2026, after page fills were added to the "Recent" list in memory.)

---

## Distribution tab

- Visibility: **Public**
- Regions: All regions
- Pricing: Free

## Test instructions tab (for the reviewer)

The dashboard's "Additional instructions" box allows 500 characters. Username and password are left empty: no test account is needed. Exact text saved in the dashboard:

```
Any Google account with Gmail works; no test account needed.
1. Click the toolbar icon, "Connect Gmail", sign in. While OAuth verification is pending, Google shows "hasn't verified this app": click Advanced, Go to fromGmail, allow read-only access.
2. Go to substack.com/sign-in, enter that Gmail address, press Enter.
3. Within ~15 s of the email arriving, a box under the code field shows the code. Click to fill.
4. If nothing appears, popup > "Not working? Show details".
```
