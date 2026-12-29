# Google OAuth: getting fromGmail working for public users

The extension calls `chrome.identity.getAuthToken` with the OAuth client in
`chrome-auth-autofill/manifest.json` and the scope
`https://www.googleapis.com/auth/gmail.readonly`.

## Current state (checked in the Cloud Console on 2026-12-24)

| Item | State |
|---|---|
| Account | `nehemiah.blackburn@gmail.com`: `roles/owner` on `gmailauthcode` and owner of the Web Store publisher "nemoblackburn.com" |
| Cloud project | `gmailauthcode` (number `18106671709`). Gmail API enabled |
| Store item | **`jnefhllmmkkiedjpmnccccdmepefnjil`**, version 1.0.0 published. 1.0.1 submitted on 2026-12-29, pending review, auto-publish on (see `listing.md`). [Dashboard](https://chrome.google.com/webstore/devconsole/3efe5a03-4a5a-416c-9b69-cb31432fd3fd/jnefhllmmkkiedjpmnccccdmepefnjil/edit) |
| Manifest `key` | Added. An unpacked load of `chrome-auth-autofill/` gets ID `jnefhllmmkkiedjpmnccccdmepefnjil` (tested). `npm run build` strips it from the upload |
| OAuth client used by the extension | **New:** "fromGmail (Chrome Web Store)", `18106671709-pbam1m9ospfhiqb8edupm09bcts4sk2g`, type Chrome Extension, Item ID `jnefhllmmkkiedjpmnccccdmepefnjil`. The manifest now uses it |
| Old OAuth client | "fromGmail", `18106671709-vhb3ugns8qe94bd21qjodnrc7o1ud5ua` (Item ID `eicdgijbbhhagjnakmgnagjpnapbgolm`). **Deleted on 2026-12-23** after its full ID was matched on its page. It can be restored for 30 days. Only the `pbam1…` client remains for fromGmail |
| Other client in the project | "Desktop client 1Shorts Hook Uploader" (Desktop). Belongs to the YouTube tool in `takewise/shorts-growth`, which requests `youtube.readonly` and `yt-analytics.readonly`. Untouched |
| Publishing status | **In production**, User type External. It was already like this before any change |
| User cap | **2 / 100** used (lifetime, cannot be reset) |
| Data access | Now **only** `gmail.readonly` (restricted). `userinfo.email` was removed, since the extension never requests it |
| Branding | App name "fromGmail", support email set, logo uploaded, homepage `https://fromgmail.com`, privacy `https://www.fromgmail.com/privacy`, terms `https://www.fromgmail.com/terms`, authorized domain `fromgmail.com`. **Verified and published on 2026-12-23** ("Your branding has been verified and is being shown to users.") |
| Verification Center | Data access: **"Your app's data access is under review."** Submitted on 2026-12-24 (see [What was submitted](#what-was-submitted-2026-12-24)). Demo video replaced and Google's 28 Dec email answered on 2026-12-29 (see [Reply to Google](#reply-to-googles-28-dec-email-2026-12-29)) |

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

**Data Access → Demo video**: https://youtu.be/U064SoyNo_0 (replaced on 2026-12-29, see below; this video stays up, Unlisted, because the 24 Dec submission referenced it)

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

## Reply to Google's 28 Dec email (2026-12-29)

Google's email of 28 Dec 2026 on the thread "[Action Needed] OAuth Verification
Request Acknowledgement" asked for a new demo video. On 29 Dec 2026:

1. **New demo video**: https://youtu.be/aJSX-7PKHBw (Unlisted, 3:39). It shows
   scope matching (store item ID, manifest, the Clients page and the Data access
   page with only `gmail.readonly`), the consent screen with the access details
   expanded, a Substack code offered and filled, a Dynamic code that is only in
   the message body, and the extension's details view. The end card says the
   extension reads only the sender, date and labels of the 15 newest messages:
   labels are read because messages labelled `SENT` or `DRAFT` are skipped
   (`getMessageMeta` and `findCodesForDomain` in `background.js`).
2. **Console link changed**: Google Auth Platform → Data access → demo video,
   from `https://youtu.be/U064SoyNo_0` to `https://youtu.be/aJSX-7PKHBw`, then
   Save. The console asked only "Saving will update your verification request …
   Are you sure you want to make these changes?" (Confirm). No new questions or
   acknowledgements, the scope justification was unchanged, and Verification
   Center still says "Your app's data access is under review."
3. **Reply sent** at 14:35 on 29 Dec 2026 (Gmail's time), from the owner's Gmail,
   as a reply on that thread to the reply-to address on Google's 28 Dec email,
   with nobody else added. Plain text, no attachments, signed with the account's
   display name under "Kind regards". Text:

> Hello,
>
> Thank you for the review. Here is a new demonstration video: https://youtu.be/aJSX-7PKHBw
>
> It shows, in order:
>
> 1. Scope matching: the fromGmail Chrome extension (Chrome Web Store item jnefhllmmkkiedjpmnccccdmepefnjil; build 1.0.1, which has the same item ID, OAuth client and scope as the published 1.0.0), its manifest with OAuth client 18106671709-pbam1m9ospfhiqb8edupm09bcts4sk2g.apps.googleusercontent.com and the single scope https://www.googleapis.com/auth/gmail.readonly, that client on the Clients page of project gmailauthcode, and the project's Data access page, where gmail.readonly is the only scope requested.
>
> 2. The OAuth consent flow started from the extension: the account chooser, the unverified-app notice, and the consent screen requesting only "View your email messages and settings", with the access details expanded.
>
> 3. In-app functionality: a website (Substack) emails a sign-in code; fromGmail finds that email in Gmail, offers the code under the code boxes, and fills it when the user clicks the suggestion.
>
> 4. Why a narrower scope is not enough: a second site (Dynamic's demo login) sends its code from its login provider's address with the subject "Dynamic Demo login code"; the code appears only in the message body. gmail.metadata gives access to headers only, not the body, so fromGmail could not read this code with it. The video also shows that Substack's subject does contain its code, so for some senders the headers alone would suffice, but not for all.
>
> 5. Data minimisation: fromGmail checks only the sender, date and labels of the 15 newest messages, and opens a message only when it is under 5 minutes old and from a sender matching the site being signed in to; the extension's details view in the video shows this check. fromGmail runs entirely in the user's browser, with no server.
>
> 6. Source account impact: fromGmail requests only the read-only scope gmail.readonly. It never sends, deletes, labels or modifies email, so there is no write or delete action to show.
>
> Kind regards

The video uploaded earlier the same day (`ua2sKyQ9YiE`) was deleted before the
link change. Its end card said "sender and date", which left out labels.

## Privacy policy change (2026-12-29)

While the review is open, the privacy policy at `https://www.fromgmail.com/privacy`
changed on 29 Dec 2026 (new effective date: December 29, 2026). The popup's
"Recent" list now also shows sites where a click on the in-page suggestion filled
a code. For that, the extension keeps the site's hostname and the time of the fill,
up to 5 entries, in `chrome.storage.session`. That storage is kept in memory, never
written to disk, and cleared when the browser closes or on Disconnect. No code, email
content or sender is kept.

- No new scope, permission or host access. No change to how Gmail data is read.
- Policy lines added or changed: a new in-memory bullet in "How Google user data is
  processed", a note under "Data stored on your device", the "Website content"
  paragraph (the fill notice passed to the background worker), "Your rights and
  controls" (Disconnect also clears session storage) and "Data retention".
- This ships with 1.0.1, which is not uploaded yet. The published 1.0.0 doesn't
  record page fills.
- Store texts to re-enter at upload: the Host permission and storage justifications
  in `store/listing.md`.

## Earlier drafts (superseded by the sections above)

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
