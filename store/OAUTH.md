# Google OAuth: getting fromGmail working for public users

The extension calls `chrome.identity.getAuthToken` with the OAuth client in
`chrome-auth-autofill/manifest.json` and the scope
`https://www.googleapis.com/auth/gmail.readonly`.

## What we know

| Item | State | How we know |
|---|---|---|
| Cloud project | `gmailauthcode` (number `18106671709`, "GmailAuthCode"), owned by the owner's Google account | `gcloud projects list`; the number matches the client ID prefix |
| Gmail API | Enabled on that project | `gcloud services list --enabled` |
| OAuth client | `18106671709-vhb3ugns8qe94bd21qjodnrc7o1ud5ua.apps.googleusercontent.com` | manifest |
| Scope | `gmail.readonly`, which Google classes as **restricted** | Google's scope classification |
| Client type and bound Item ID | **Unknown. Check in the Cloud Console.** | No public API for this |
| Consent screen publishing status (Testing / In production) and verification status | **Unknown. Check in the Cloud Console.** | No public API for this |
| Authorized domains, homepage and privacy-policy URLs on the consent screen | **Unknown. Check in the Cloud Console.** | |
| Manifest `key` | None, so an unpacked build gets a path-derived ID that differs from the store ID | manifest |
| Homepage / privacy / terms | `https://www.fromgmail.com`, `/privacy`, `/terms` all return 200 | curl |

## Why a public user can't sign in yet

`getAuthToken` only works when **all** of these hold:

1. **The client is a "Chrome extension" client whose Item ID is the store item ID.**
   Each store item gets its own ID. If the client was registered against an
   unpacked development ID, sign-in fails for every store install
   (`bad client id` / `OAuth2 request failed`). The store ID only exists after
   the first upload to the dashboard.
2. **The consent screen is "In production".** In "Testing" only listed test
   users can sign in, and their grants expire after 7 days.
3. **The app is verified for `gmail.readonly`.** An unverified production app
   that requests a restricted scope shows the "Google hasn't verified this app"
   warning and is held to a user cap. That isn't acceptable for a public launch.

## Can a narrower scope avoid verification?

No, not without changing the product.

- `gmail.metadata` is also restricted, can't search with `q`, and has no message body (many codes appear only in the body).
- `gmail.labels`, `gmail.send` and `gmail.compose` can't read messages.
- There is no non-restricted Google scope that can read message content.

The only way to avoid restricted-scope verification is to drop the Gmail API:
for example, a content script on `mail.google.com` that reads codes from an open
Gmail tab. That needs no OAuth at all, but it only works while Gmail is open in
a tab and it breaks whenever Gmail's page structure changes. That is a product
decision for the owner. Nothing was changed.

## Security assessment (CASA)

Google's [restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
page requires a third-party security assessment when an app "has the ability to
access data from or through a third-party server", or stores or transmits
restricted data on servers.

fromGmail has no server. All Gmail API calls go straight from the user's browser
to Google, and nothing is stored or sent elsewhere. Based on Google's wording,
**an assessment probably isn't required**, but Google decides this during
review. If it is required, it's an annual assessment by an authorized lab, and
the owner pays the lab's fee.

## Ordered steps to production

| # | Step | Who | Needs login | Typical time |
|---|---|---|---|---|
| 1 | Merge this PR so the updated privacy policy deploys to fromgmail.com | Owner | GitHub | minutes |
| 2 | Upload `dist/fromgmail-1.0.0.zip` to the CWS dashboard as a **draft** (don't submit yet). Note the **Item ID** and copy **Package → View public key** | Agent, once logged in | CWS dashboard | minutes |
| 3 | Add `"key": "<public key>"` to `chrome-auth-autofill/manifest.json` so unpacked builds share the store ID. The build strips it from the upload | Agent | none | minutes |
| 4 | In Cloud Console → Google Auth Platform → Clients: make sure the client in the manifest is type **Chrome extension** with **Item ID = store item ID**. If it's a different type or bound to another ID, create a new Chrome extension client and update `oauth2.client_id` | Agent, once logged in | Cloud Console | minutes |
| 5 | Branding: app name, support email, logo, homepage `https://www.fromgmail.com`, privacy `https://www.fromgmail.com/privacy`, terms `https://www.fromgmail.com/terms`, authorized domain `fromgmail.com` | Agent, once logged in | Cloud Console | minutes |
| 6 | Verify ownership of `fromgmail.com` in Google Search Console (DNS TXT record) | Owner, or agent with DNS access | Search Console + DNS | minutes to hours |
| 7 | Data access: only `.../auth/gmail.readonly`. Audience: External, **Publish app** (Testing → In production) | Agent, once logged in | Cloud Console | minutes |
| 8 | Record the demo video and upload it to YouTube as Unlisted (see below) | Owner | YouTube | about 1 hour |
| 9 | **Submit for verification** with the answers below | **Owner** (this is a statement to Google) | Cloud Console | brand review 2–3 business days; restricted-scope review "can potentially take several weeks" (Google) |
| 10 | If Google asks for a security assessment: complete CASA with an authorized lab | Owner | lab portal | weeks; fee paid to lab |
| 11 | CWS: complete Privacy practices (see `listing.md`), then **Submit for review** with Public visibility | **Owner** (declarations to Google) | CWS dashboard | review is usually a few days; extensions with broad host access can take longer |

The store listing can be approved before OAuth verification finishes. Until
step 9 completes, though, public users will hit the unverified-app warning or
won't be able to sign in. The owner may prefer to publish only after
verification, or to publish as **Unlisted** for testers first.

## Draft answers for the verification form (owner to review and submit)

**App name concern.** Google requires the app name to uniquely identify your
brand. "fromGmail" contains the Google trademark "Gmail", and Google could
reject that during brand review. Be ready to explain that the name describes
compatibility, or to rename. The consent-screen name must also match the name
on the homepage.

**Scope justification: `gmail.readonly`**

> fromGmail is a Chrome extension with one feature: when a user is signing in to a website that has emailed them a one-time verification code, it finds that code in the user's Gmail and offers to fill it into the website's code field. To do this it must search recent messages (the last 5 minutes, at most 10) and read their sender, subject and plain-text body, because most services put the code only in the message body. `gmail.metadata` is insufficient because it doesn't expose message bodies and doesn't allow search queries. No other narrower scope gives read access to message content. The extension never modifies, sends or deletes email. All processing happens in the user's browser. There is no fromGmail server, and Gmail data is never stored or transmitted anywhere other than the direct HTTPS request to the Gmail API.

**Data handling / storage / sharing**

> Gmail data is accessed only from the user's own browser through the Gmail API and is processed in memory. Parsed sender, subject and codes are kept in the extension's service-worker memory for at most 6 minutes to avoid re-downloading the same message, and are never written to disk. No Gmail data is sent to the developer or any third party. There are no analytics. The only locally stored values are a "connected" flag and a list of up to 5 website hostnames where the user copied a code, and neither contains Gmail data. Users can revoke access from the popup (Disconnect) or their Google Account.

**Demo video script** (Google requires the OAuth consent screen to be shown in English with the client ID visible in the URL):

1. Show chrome://extensions with fromGmail installed from the store (Item ID visible).
2. Click the toolbar icon → **Connect Gmail**. Show the Google consent screen, expand the URL bar so the `client_id=18106671709-...` is visible, and grant `gmail.readonly`.
3. Go to a site that emails a 6-digit code (e.g., GitHub sign-in with email verification). Trigger the email.
4. Show the code arriving in Gmail and the fromGmail suggestion under the code field. Click it and the code fills in. Complete sign-in.
5. Open the popup: show the latest code and "Copy code".
6. Click **Connected → Disconnect** to show access being revoked.
