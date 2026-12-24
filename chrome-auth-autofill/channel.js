// fromGmail: decides from the words next to a code field whether the page
// clearly says the code was sent by text message (SMS) or comes from an
// authenticator app. In those two cases the code can't be in Gmail, so the
// content script shows nothing and asks Gmail for nothing.
//
// codeChannel(text) returns:
//   'email'          the text mentions email (an email address, "email",
//                    "inbox", ...). Email always wins, so pages that offer
//                    both channels keep working.
//   'authenticator'  no email words, and it names an authenticator app.
//   'sms'            no email words, and it says text message / SMS / phone,
//                    or shows a partly hidden phone number.
//   null             nothing clear either way; the field is treated as before.
//
// The caller passes only text a person can read near the field (headings,
// labels, paragraphs), not links or buttons, so "Send the code by SMS
// instead" on an email page doesn't count.
//
// Languages: English, Spanish, French, German, Portuguese, Italian, Dutch,
// Polish, Turkish and Japanese words below. On a page in any other language
// only "SMS", a partly hidden phone number or an email address can decide; otherwise the
// field is treated as before (fromGmail looks for an emailed code).

const CHANNEL_WORDS = {
  email: [
    /\be-?mail(s|ed|ing)?\b/i, /\binbox\b/i, /\bmailbox\b/i, /\bspam\b/i, /\bjunk\b/i, /\bgmail\b/i, /\bmail\b/i,
    /\bcorreo\b/i, /\bcourriel\b/i, /\bmessagerie\b/i, /\bposteingang\b/i,
    /\bposta\b/i, /\bpoczt/i, /\be-?posta\b/i, /メール/,
  ],
  authenticator: [
    /\bauthenticat(or|ion) app/i, /\bauthenticator\b/i, /\b(2fa|two-factor|mfa) app\b/i, /\btotp\b/i,
    /\bauthy\b/i, /\baplicaci[oó]n de autenticaci[oó]n\b/i, /\bapplication d'authentification\b/i,
    /\bauthentifizierungs-?app\b/i, /\baplicativo autenticador\b/i, /\bapp di autenticazione\b/i,
    /\baplikacj\S* uwierzytelniaj/i, /\bkimlik do[gğ]rulay[ıi]c[ıi]/i, /認証アプリ/,
  ],
  sms: [
    /\bsms\b/i, /\btext message/i, /\btexted\b/i, /\btext(ed)? (you|to)\b/i, /\bphone\b/i, /\bmobile\b/i,
    /\bmensaje de texto\b/i, /\btel[eé]fono\b/i, /\bm[oó]vil\b/i, /\bcelular\b/i,
    /\b(par|un|en) texto\b/i, /\bt[eé]l[eé]phone\b/i, /\bportable\b/i,
    /\btelefo(n|on|no|ne)/i, /\bhandy\b/i, /\btextnachricht\b/i,
    /\bmensagem de texto\b/i, /\bcellulare\b/i,
    /電話/, /携帯/, /ショートメッセージ/,
  ],
};

const EMAIL_ADDRESS = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;

// A partly hidden phone number, as sign-in pages show where a text went:
// "+44 7*** ***123", "(•••) •••-12 34", "+X XXXXXXXX34". A fully visible
// number doesn't count (it could be a support line).
function hasPhoneNumber(text) {
  const runs = text.match(/[+(]?[\d*•●·∙xX][\d*•●·∙xX ().-]{6,}\d/g) || [];
  return runs.some(run => {
    const digits = (run.match(/\d/g) || []).length;
    const masks = (run.match(/[*•●·∙]/g) || []).length + (run.match(/[xX]{2,}/g) || []).join('').length;
    return masks >= 3 && digits >= 2;
  });
}

function codeChannel(text) {
  const t = String(text || '').replace(/\s+/g, ' ').slice(0, 4000);
  if (!t.trim()) return null;
  if (EMAIL_ADDRESS.test(t) || CHANNEL_WORDS.email.some(re => re.test(t))) return 'email';
  if (CHANNEL_WORDS.authenticator.some(re => re.test(t))) return 'authenticator';
  if (CHANNEL_WORDS.sms.some(re => re.test(t)) || hasPhoneNumber(t)) return 'sms';
  return null;
}

globalThis.fromgmailCodeChannel = codeChannel;
