# Google OAuth: getting fromGmail working for public users

The extension calls `chrome.identity.getAuthToken` with the OAuth client in
`chrome-auth-autofill/manifest.json` and the scope
`https://www.googleapis.com/auth/gmail.readonly`.

## Current state (checked in the Cloud Console on 2026-12-24)

| Item | State |
|---|---|
| Account | `nehemiah.blackburn@gmail.com`: `roles/owner` on `gmailauthcode` and owner of the Web Store publisher "nemoblackburn.com" |
| Cloud project | `gmailauthcode` (number `18106671709`). Gmail API enabled |
| Store item | **`jnefhllmmkkiedjpmnccccdmepefnjil`**, version 1.0.0 submitted to the Chrome Web Store on 2026-12-23 and pending review. [Dashboard](https://chrome.google.com/webstore/devconsole/3efe5a03-4a5a-416c-9b69-cb31432fd3fd/jnefhllmmkkiedjpmnccccdmepefnjil/edit) |
| Manifest `key` | Added. An unpacked load of `chrome-auth-autofill/` gets ID `jnefhllmmkkiedjpmnccccdmepefnjil` (tested). `npm run build` strips it from the upload |
| OAuth client used by the extension | **New:** "fromGmail (Chrome Web Store)", `18106671709-pbam1m9ospfhiqb8edupm09bcts4sk2g`, type Chrome Extension, Item ID `jnefhllmmkkiedjpmnccccdmepefnjil`. The manifest now uses it |
| Old OAuth client | "fromGmail", `18106671709-vhb3ugns8qe94bd21qjodnrc7o1ud5ua` (Item ID `eicdgijbbhhagjnakmgnagjpnapbgolm`). **Deleted on 2026-12-23** after its full ID was matched on its page. It can be restored for 30 days. Only the `pbam1…` client remains for fromGmail |
| Other client in the project | "Desktop client 1Shorts Hook Uploader" (Desktop). Belongs to the YouTube tool in `takewise/shorts-growth`, which requests `youtube.readonly` and `yt-analytics.readonly`. Untouched |
| Publishing status | **In production**, User type External. It was already like this before any change |
| User cap | **2 / 100** used (lifetime, cannot be reset) |
| Data access | Now **only** `gmail.readonly` (restricted). `userinfo.email` was removed, since the extension never requests it |
| Branding | App name "fromGmail", support email set, logo uploaded, homepage `https://fromgmail.com`, privacy `https://www.fromgmail.com/privacy`, terms `https://www.fromgmail.com/terms`, authorized domain `fromgmail.com`. **Verified and published on 2026-12-23** ("Your branding has been verified and is being shown to users.") |
| Verification Center | Data access: **"Your app's data access is under review."** Submitted on 2026-12-24 (see [What was submitted](#what-was-submitted-2026-12-24)) |

### Verification blockers found in the console

1. **The previous submission was rejected.** The reasons are in Google's email to the owner, and they have to be addressed first.
2. **Another app shares the project.** The YouTube "Shorts Hook Uploader" client lives in `gmailauthcode`. Google requires the demo video to cover *every* OAuth client in the project, and its YouTube scopes aren't declared. Move that tool to its own Cloud project, or delete its client, before resubmitting. Owner decision; I didn't touch it.
3. **The name contains "Gmail"** (see below). This is a plausible cause of the branding rejection.

## Why a public user can't sign in yet

> Status as of 2026-12-23: condition 1 is now met (new client bound to the store ID), and condition 2 already was (In production). **Condition 3 (verification) is what's left.**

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
| 1b | Read Google's rejection email for the earlier verification attempt; move the YouTube client out of `gmailauthcode` | Owner | Gmail / Cloud Console | — |
| 1c | Test sign-in end to end: in Google Chrome, chrome://extensions → Developer mode → Load unpacked → `chrome-auth-autofill/` (ID must read `jnefhllmmkkiedjpmnccccdmepefnjil`) → popup → Connect Gmail. The new client can take from 5 minutes to a few hours to start working. Expect the "unverified app" screen, and note that this uses one of the remaining 98 user-cap slots | Owner | Google Chrome | minutes |
| 2 | ~~Upload as a draft, record the Item ID and public key~~ **Done**: `jnefhllmmkkiedjpmnccccdmepefnjil` | Agent | CWS dashboard | done |
| 3 | ~~Add `key` to the manifest~~ **Done** | Agent | none | done |
| 4 | ~~Chrome Extension client bound to the store ID~~ **Done**: new client `…pbam1m9o…`; manifest and draft package updated | Agent | Cloud Console | done |
| 5 | Branding: already complete, no change made. May need a rename depending on the rejection email | Owner | Cloud Console | — |
| 6 | ~~Verify `fromgmail.com` in Search Console~~ **Already verified** (Domain property, "Domain name provider" method; existing Cloudflare TXT `google-site-verification=Dr3On6o3…`). No DNS change made | — | — | done |
| 7 | ~~Data access only `gmail.readonly`~~ **Done**. Audience was already In production | Agent | Cloud Console | done |
| 8 | ~~Record the demo video~~ **Done**: https://youtu.be/U064SoyNo_0 (Unlisted, 2:05) | Agent | YouTube | done |
| 9 | ~~**Submit for verification**~~ **Submitted 2026-12-24**, approved by the owner (see below) | **Owner** (this is a statement to Google) | Cloud Console | brand review 2–3 business days; restricted-scope review "can potentially take several weeks" (Google) |
| 10 | If Google asks for a security assessment: complete CASA with an authorized lab | Owner | lab portal | weeks; fee paid to lab |
| 11 | CWS: complete Privacy practices (see `listing.md`), then **Submit for review** with Public visibility | **Owner** (declarations to Google) | CWS dashboard | review is usually a few days; extensions with broad host access can take longer |

The store listing can be approved before OAuth verification finishes. Until
step 9 completes, though, public users will hit the unverified-app warning or
won't be able to sign in. The owner may prefer to publish only after
verification, or to publish as **Unlisted** for testers first.

## What was submitted (2026-12-24)

Submitted in Google Auth Platform → Verification Center → Prepare for
verification, project `gmailauthcode`. The owner approved the answers and both
acknowledgements. Copied exactly as entered.

**Data Access → "What features will you use?"**: Email productivity (the other
options were Email backup/takeout, Email client, Email reporting and monitoring).

**Data Access → "How will the scopes be used?"** (`gmail.readonly`)

> fromGmail is a Chrome extension with one feature: when a user is signing in to a website that has emailed them a one-time verification code, it finds that code in the user's Gmail and offers to fill it into the website's code field when the user clicks. To do this it reads the user's newest messages: it lists the 15 most recent message IDs, reads only the From header, date and labels of each, and downloads a message only if it arrived in the last 5 minutes and its sender can belong to the website being signed in to. It then reads that message's subject and body, because most services put the code only in the body. gmail.metadata is not sufficient because it does not expose message bodies; no narrower scope gives read access to message content. The extension never sends, modifies, labels or deletes email.

**Data Access → Demo video**: https://youtu.be/U064SoyNo_0

**Additional info**

> Google's restricted-scope guidance says: "If you store or transmit restricted scope data on servers, then you need to complete a security assessment." fromGmail does neither. It has no backend server: the extension's only network requests are to gmail.googleapis.com and to oauth2.googleapis.com/revoke, made directly from the user's browser with the user's own token. Gmail data is not stored (only held in memory for up to 6 minutes) and is not transmitted anywhere other than from Google to the user's own browser. The full source is public at https://github.com/nemoblackburn/gmailauth, and the Chrome Web Store package can be inspected to confirm these are the only endpoints. We therefore ask that the assessment requirement from the March 2026 review be reconsidered for this resubmission.

The form has no separate question about data handling, and "Additional info" is
limited to 1000 characters, so the drafted data-handling answer was **not**
submitted. It is kept here in case Google asks:

> Gmail data is accessed only from the user's own browser, directly from the Gmail API, and processed in memory in the extension. What it reads is kept in the extension's service-worker memory for at most 6 minutes to avoid downloading the same message twice, and is never written to disk. A troubleshooting summary of the last 10 checks (website, sender domains, match result, code length; never codes, subjects or message text) is kept in memory too. No Gmail data is sent to the developer or to any third party, there are no analytics, and there is no fromGmail server. On the device, the extension stores only a "connected" flag and a list of up to 5 website hostnames where the user copied a code; neither contains Gmail data. Users can revoke access from the popup (Disconnect, which revokes the token with Google) or from their Google Account.

**Verification Questionnaire**

| Question | Answer |
|---|---|
| Is your application for personal use only? | No |
| Is your application for Internal use only? | No |
| Is your application for Development/Testing/Staging use only? | No |
| Is your application a Gmail SMTP Plugin only for use by WordPress Site Admin(s)? | No |

**Acknowledgements (both ticked)**

> I acknowledge that I have read through the verification requirements for submission and my application meets all requirements.

> I understand that if I am requesting restricted scopes, I am required to complete the Cloud App Security Assessment (CASA) before access to the restricted APIs can be approved. An independent assessment is required for every individual OAuth project, and this assessment must be recertified annually.

The second acknowledgement is mandatory to submit. The request to reconsider the
assessment is the "Additional info" text above.

**What the console showed after submitting**

> Your app's data access is under review.
>
> The Trust and Safety team has received your form. They will reach out to you via your contact email if needed. The review process can take up to 4-6 weeks. Expect the first email from our Trust and Safety team within 3-5 days. Your last approved consent screen is still in use.

No case or reference number was shown. Google's emails go to the project's
contact email and must be answered in the same thread before their stated
deadline; the earlier submission lapsed because an email went unanswered.

## Earlier drafts (superseded by the section above)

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
2. Click the toolbar icon → **Connect Gmail**. Show the Google consent screen, expand the URL bar so the `client_id=18106671709-pbam1m9ospfhiqb8edupm09bcts4sk2g...` is visible, and grant `gmail.readonly`.
3. Go to a site that emails a 6-digit code (e.g., GitHub sign-in with email verification). Trigger the email.
4. Show the code arriving in Gmail and the fromGmail suggestion under the code field. Click it and the code fills in. Complete sign-in.
5. Open the popup: show the latest code and "Copy code".
6. Click **Connected → Disconnect** to show access being revoked.
