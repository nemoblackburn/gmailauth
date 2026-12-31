// Hand-written Gmail API message fixtures (users.messages.get?format=full shape).
// Every address, subject, body and code here is made up. They mirror the
// structures real sign-in emails use: plain text, HTML only, nested
// multipart, codes split across groups, and sending services.

export const b64url = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const part = (mimeType, text) => ({ mimeType, filename: '', body: { size: text.length, data: b64url(text) } });

export function message({ id, from, subject, plain, html, minutesAgo = 1, labels = ['INBOX', 'UNREAD'], layout = 'alternative' }) {
  const headers = [
    { name: 'From', value: from },
    { name: 'To', value: 'someone@example.test' },
    { name: 'Subject', value: subject },
  ];
  let payload;
  if (plain != null && html == null) payload = { mimeType: 'text/plain', headers, body: { data: b64url(plain) } };
  else if (html != null && plain == null) payload = { mimeType: 'text/html', headers, body: { data: b64url(html) } };
  else {
    const alternative = { mimeType: 'multipart/alternative', body: { size: 0 }, parts: [part('text/plain', plain), part('text/html', html)] };
    payload = layout === 'nested'
      ? { mimeType: 'multipart/mixed', headers, body: { size: 0 }, parts: [alternative, { mimeType: 'image/png', filename: 'logo.png', body: { attachmentId: 'att1', size: 900 } }] }
      : { ...alternative, headers };
  }
  return { id, threadId: id, labelIds: labels, internalDate: String(Date.now() - minutesAgo * 60000), payload };
}

const emailCss = '<style>body{color:#333333;font-size:16px} .btn{background:#10a37f;padding:12px 24px}</style>';

export const FIXTURES = {
  // OpenAI-style: code in the subject and body, sent from a subdomain of openai.com.
  openai: () => message({
    id: 'openai1', from: 'ChatGPT <noreply@tm.openai.com>',
    subject: 'Your ChatGPT code is 417382',
    plain: 'Your ChatGPT code is 417382\n\nEnter this temporary verification code to continue:\n\n417382\n\nIf you were not trying to log in, you can ignore this email.',
    html: `<html><head>${emailCss}</head><body><p>Enter this temporary verification code to continue:</p><h1 style="letter-spacing:4px">417382</h1></body></html>`,
  }),

  // HTML-only email (no text/plain part); CSS colours and sizes must be ignored.
  htmlOnly: () => message({
    id: 'html1', from: 'Acme <no-reply@acme-example.com>',
    subject: 'Sign in to Acme',
    html: `<!doctype html><html><head>${emailCss}</head><body><table width="600"><tr><td style="color:#222222">Your sign-in code:</td></tr><tr><td><b>5&#8203;8&#8203;2&#8203;9&#8203;1&#8203;6</b></td></tr><tr><td>Acme Inc, 1200 Example Street, Suite 400. Call 1 800 555 0199.</td></tr></table></body></html>`,
  }),

  // multipart/mixed > multipart/alternative > text/plain + text/html, plus an attachment.
  nested: () => message({
    id: 'nested1', from: 'Example Bank <security@mail.examplebank.co.uk>', layout: 'nested',
    subject: 'Your one-time passcode',
    plain: 'Hello,\n\nYour one-time passcode is: 30 61 75\n',
    html: '<p>Your one-time passcode is: <b>306175</b></p>',
  }),

  // Code split in two groups, plus a year, a price and an order number.
  split: () => message({
    id: 'split1', from: 'Shop <hello@shop-example.io>',
    subject: 'Confirm your login',
    plain: 'Order #448812 total $1299.00 (c) 2026\n\nYour verification code is 731 904. It expires in 10 minutes.',
  }),

  // Sent through an email delivery service, naming the brand in the subject.
  esp: () => message({
    id: 'esp1', from: 'Tapestry <notifications@mail.dynamicauth.com>',
    subject: 'Your Tapestry verification code',
    plain: 'Use 662190 to finish signing in to Tapestry.',
  }),

  // Same delivery service, but for a different brand.
  espOther: () => message({
    id: 'esp2', from: 'Otherbrand <notifications@mail.dynamicauth.com>',
    subject: 'Your Otherbrand verification code',
    plain: 'Use 551208 to finish signing in.',
  }),

  // A personal mailbox sending a code-looking number.
  personal: () => message({
    id: 'personal1', from: 'A Friend <friend.example@gmail.com>',
    subject: 'Google verification code',
    plain: 'Here is the code: 909182',
  }),

  // Newsletter from the right domain with numbers but no code.
  newsletter: () => message({
    id: 'news1', from: 'Acme <news@acme-example.com>',
    subject: 'Our 2026 roadmap',
    plain: 'We grew to 120000 users. Visit https://acme-example.com/p/882931 for details.',
  }),

  // The user's own sent email containing a code.
  sent: () => message({
    id: 'sent1', from: 'Me <someone@acme-example.com>', labels: ['SENT'],
    subject: 'code', plain: 'my code is 123987',
  }),

  // An 8-digit code (for fields that expect 8).
  eight: () => message({
    id: 'eight1', from: 'Cloud <account@cloud-example.dev>',
    subject: 'Your security code',
    plain: 'Your security code is 40718259. Reference 2026-0412.',
  }),

  // Letter code on its own line, Notion-style (six mixed-case letters).
  notionLike: () => message({
    id: 'letters1', from: 'Notion Team <notify@updates.notion.com>',
    subject: 'Your temporary Notion login code',
    plain: 'QwertZ\n\nEnter this temporary login code to sign in. If you didn’t request this code, you can safely ignore it.',
    html: '<p>Login to Notion</p><p style="font-size:24px">QwertZ</p><p>Enter this temporary login code to sign in.</p><p>Notion Labs, Inc., 2300 Harrison St</p>',
  }),

  // Ten-character mixed code after "manually:", Linear-style.
  linearLike: () => message({
    id: 'letters2', from: 'Linear <notifications@linear.app>',
    subject: 'Login for Linear',
    plain: 'To login to Linear, please click this link <https://linear.app/auth/x>\nIf you can\'t click the link, you can also enter this verification code manually: KQPV7RHMWD',
  }),

  // Embedded sign-in provider sending for a site (Dynamic-style); the email
  // names only the project ("Tapestry"), never a domain.
  providerForSite: () => message({
    id: 'prov1', from: 'Tapestry <noreply@notifications.dynamicauth.com>',
    subject: 'Tapestry login code',
    plain: 'Tapestry\nEnter the code below on the login screen to continue:\n\n604217\n\nPowered by Dynamic',
  }),

  // Shipping notice: tracking ID, order reference, names. No code.
  shipping: () => message({
    id: 'ship1', from: 'Shop <orders@shop-example.io>',
    subject: 'Your order has shipped',
    plain: 'Hi Jordan Smith,\nOrder Reference: AB12CD34EF\nTracking: 1Z999AA10123456784\nCarrier: UPS. Confirmation number: XK29PL. Thanks for shopping with ACME!',
  }),

  // Ordinary sign-in notice with capitalised words and acronyms but no code.
  noticeOnly: () => message({
    id: 'notice1', from: 'Security <security@acme-example.com>',
    subject: 'New sign-in to your account',
    plain: 'IMPORTANT: A new login to your ACME account was detected from Chrome on macOS. If this was you, no ACTION is REQUIRED. Visit Security Settings to review.',
  }),

  // UTF-8 subject/body (non-ASCII text around the code).
  utf8: () => message({
    id: 'utf8', from: 'Tienda <hola@tienda-example.es>',
    subject: 'Tu código de verificación',
    plain: 'Tu código de verificación es: 284615 — válido durante 10 minutos.',
  }),

  // Hosted sign-in service sending for a customer whose name is not the site's
  // domain label (WorkOS-style: shared sender domain, "on behalf of").
  hostedShared: () => message({
    id: 'hosted1', from: 'Northwind Fellows <access@workos-mail.com>',
    subject: 'Sign up for Northwind Fellows',
    plain: 'Sign up for Northwind Fellows\n\nYou requested to sign up for Northwind Fellows. Your one-time code is:\n\n730418\n\nThis code expires in 10 minutes.\nEmail sent by WorkOS on behalf of Northwind Fellows.',
  }),

  // A small site emailing from its own domain, which is not the page's domain
  // and is on no list.
  ownDomainOther: () => message({
    id: 'own1', from: 'Kestrel <hello@kestrel-mail.test>',
    subject: 'Your Kestrel code', minutesAgo: 2,
    plain: 'Your Kestrel verification code is 518230.',
  }),

  // An old code (outside the 5-minute window) from a hosted sign-in service.
  hostedOld: () => message({
    id: 'hosted2', from: 'Northwind Fellows <access@workos-mail.com>', minutesAgo: 12,
    subject: 'Sign up for Northwind Fellows',
    plain: 'Your one-time code is:\n\n402917\n',
  }),
};
