# Chrome Web Store listing — fromGmail

> **Status 2026-12-23:** the Store listing tab of draft `jnefhllmmkkiedjpmnccccdmepefnjil` has been filled in from this file and saved: description, category Tools, language English (US), icon, 4 screenshots, small promo tile, Official URL `fromgmail.com`, homepage and support URL `https://www.fromgmail.com`. The Privacy, Distribution and Test instructions tabs are **not** filled in; those are the owner's declarations.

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

When a website emails you a verification code, fromGmail finds it in your Gmail inbox and offers it right under the code field. Click it and the code is filled in, including split six-box code inputs.

HOW IT WORKS
1. Connect your Gmail once from the toolbar popup (read-only access).
2. Sign in to a website that emails you a code.
3. When the code arrives, fromGmail shows it under the code field. Click to fill.

You can also open the popup to see the latest code for the site you're on and copy it.

PRIVATE BY DESIGN
• Read-only: fromGmail can't send, delete or change your email.
• Narrow: it only looks at mail from the last 5 minutes, and only while a code field is on screen or the popup is open.
• Matched: codes are only offered on the site that sent them (or whose name appears in an email from a common sign-in email service).
• Local: your browser talks directly to Google. There is no fromGmail server, and codes and email content are never stored or sent anywhere.
• No analytics, no tracking, no ads.
• Disconnect any time from the popup. This revokes access with Google.

Works with six-digit numeric codes, the most common format for email sign-in and two-factor codes.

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

**activeTab**

```
When the user clicks the fromGmail toolbar icon, activeTab gives the popup temporary access to the current tab. The popup reads that tab's address to look up the verification code for that site. Right after the user connects Gmail, it is also what lets the popup start code detection on a tab that was already open before installation (see the scripting justification). The content script's match pattern does not give the popup this access, so without activeTab the popup cannot tell which site the user is on.
```

**Host permission** (the dashboard asks for this because of the content script's `matches: ["<all_urls>"]`; `host_permissions` is empty)

```
The extension declares no host_permissions. This is the content script's <all_urls> match pattern. Verification-code fields appear on whatever website the user is signing in to, so the content script has to run on all sites to notice them. On each page it only looks at form inputs, their labels and nearby form text to decide whether a field is a code field. When one is present and Gmail is connected, it asks the extension for a code matching the current site's domain and shows it under the field. The code is filled in only when the user clicks it. Page content is not stored or sent anywhere.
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
chrome.storage.local holds two things on the user's device: a "connected" flag, so the popup and content scripts know whether Gmail is connected, and a "Recent" list of up to 5 entries (website hostname and time) recorded when the user copies a code from the popup. Verification codes and email content are never stored. Both values are deleted when the user clicks Disconnect.
```

Why `activeTab` stays: a test loading the package in Chromium showed that, without a user gesture, an extension page can neither read the tab URL nor inject into the tab. The `<all_urls>` content-script match doesn't grant either. The popup relies on the access `activeTab` grants when the toolbar icon is clicked. (Gmail API and token-revocation requests need no host permission because Google's endpoints allow CORS.)

### Remote code

> **No, I am not using remote code.** All JavaScript is bundled in the package. The popup's fonts are bundled too. The only network requests are to the Gmail API (`www.googleapis.com/gmail/v1`) and Google's OAuth revoke endpoint (`oauth2.googleapis.com/revoke`), and they fetch data, not code.

### Data usage: what the code actually does

| Data | Handled? | Details from the code |
|---|---|---|
| Personal communications (emails) | **Yes** | `background.js` lists Gmail messages from the last 5 minutes (max 10) and reads sender, subject, date and plain-text body to find a 6-digit code. Parsed sender, subject and codes are cached in service-worker memory for up to 6 minutes. Nothing is written to disk or sent anywhere except the request to Google. |
| Authentication information | **Yes** | The extracted one-time codes are verification codes. They are shown to the user and filled into the page only when the user clicks. They are never stored. The Google OAuth token is managed by Chrome's identity API. |
| Website content | Read locally, not collected | `content.js` looks at input attributes, labels and nearby form text on the current page to recognise code fields. Nothing is stored or transmitted. |
| Web history | Stored locally only | The popup's "Recent" list keeps up to 5 hostnames with timestamps in `chrome.storage.local`. It never leaves the device and is cleared on Disconnect. |
| PII, health, financial, location, user activity | No | Not accessed. |

**Owner decision needed:** the dashboard asks which data types the extension *collects*. Chrome's [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) says disclosure applies even when data is only processed on the device. The conservative, accurate answer is to tick **Personal communications** and **Authentication information**, and also **Website content** and **Web history** if the owner reads "handled locally" as collection. I have not ticked anything on the owner's behalf.

**Certifications** (all three are true of the current code; the owner must tick them):
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** `https://www.fromgmail.com/privacy`
(The updated policy in `landing/privacy/index.html` only goes live once this branch is merged and the landing site redeploys. Make sure it's live before submitting.)

---

## Distribution tab

- Visibility: **Public**
- Regions: All regions
- Pricing: Free

## Test instructions tab (for the reviewer)

Reviewers need a Google account that can complete OAuth. While the consent screen is unverified or in Testing, **add the reviewer's test account as a test user** (or give them a dedicated test account in the instructions). Suggested text:

```
1. Click the fromGmail toolbar icon → Connect Gmail, and sign in with the test Google account below.
2. Open any site that emails a 6-digit sign-in code to that account (for example github.com sign-in with email verification).
3. When the email arrives, a fromGmail suggestion appears under the code field; click it to fill.
4. Alternatively open the popup to see and copy the latest code.
Test account: <owner to provide>
```
