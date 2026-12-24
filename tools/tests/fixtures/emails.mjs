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

  // UTF-8 subject/body (non-ASCII text around the code).
  utf8: () => message({
    id: 'utf8', from: 'Tienda <hola@tienda-example.es>',
    subject: 'Tu código de verificación',
    plain: 'Tu código de verificación es: 284615 — válido durante 10 minutos.',
  }),
};
