// fromGmail: decides from the words next to a code field whether the page
// clearly says the code was sent by text message (SMS) or comes from an
// authenticator app. In those two cases the code can't be in Gmail, so the
// content script shows nothing and asks Gmail for nothing.
//
// codeChannel(text) returns:
//   'email'          the text mentions email (an email address, "email",
//                    "inbox", ...). Email always wins, so pages that offer
//                    both channels keep working.
//   'sms'            no email words, and it says SMS / text message, or shows
//                    a partly hidden phone number, or says "your phone" with
//                    no computer, device or app mentioned beside it.
//   'authenticator'  no email words, no SMS words, it names an authenticator
//                    app and doesn't say a code was sent.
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
    /\bauthenticat(or|ion)[- ]app/i, /\bauthenticator uygulama/i, /\b(2fa|two-factor|mfa) app\b/i, /\btotp\b/i,
    /\bauthy\b/i, /\baplicaci[oó]n de autenticaci[oó]n\b/i, /\bapplication d'authentification\b/i,
    /\bauthentifizierungs-?app\b/i, /\baplicativo autenticador\b/i, /\bapp di autenticazione\b/i,
    /\baplikacj\S* uwierzytelniaj/i, /\bkimlik do[gğ]rulay[ıi]c[ıi]/i, /認証アプリ/,
  ],
  // Words that only ever mean a text message.
  sms: [
    /\bsms\b/i, /\btext message/i, /\btexted\b/i, /\btext you\b/i,
    /\bmensaje de texto\b/i, /\b(par|un) texto\b/i, /\btextnachricht\b/i,
    /\bmensagem de texto\b/i, /\btekstbericht\b/i, /ショートメッセージ/,
  ],
  // "Your phone" and the like: they count only when nothing else on the page
  // could be what the code went to (see OTHER_PLACES), because "phone" also
  // turns up in support lines, "Open the app on your phone", and so on.
  phone: [
    /\byour (mobile )?(phone|mobile)( number)?\b/i, /\bphone ending in\b/i, /\bmobile number\b/i,
    /\b(tu|su) (tel[eé]fono|m[oó]vil|celular)\b/i, /\b(votre|ton) (t[eé]l[eé]phone|portable|mobile)\b/i,
    /\b(ihr|dein)(e|em|en)? (telefon|mobiltelefon|telefonnummer|handy)/i,
    /\bseu (telefone|celular)\b/i, /\b(tuo|suo) (telefono|cellulare)\b/i, /\b(je|uw) telefoon\b/i,
    /\b(sw[oó]j|tw[oó]j) telefon/i, /\btelefonunuz/i, /携帯電話/, /電話に/, /電話を確認/,
  ],
};

// When the page also mentions one of these, "your phone" isn't clear:
// "Check your phone or computer", "Open the app on your phone".
const OTHER_PLACES = [
  /\b(computer|laptop|tablet|device|browser|app)\b/i, /\b(ordinateur|appareil|application)\b/i,
  /\b(ordenador|computadora|dispositivo|aplicaci[oó]n|aplicativo|computador)\b/i,
  /\b(computer|ger[aä]t|app)\b/i, /パソコン|デバイス|アプリ/,
];

// "We sent you a code" next to an authenticator mention means the page may be
// offering both; only an app code on its own is clear.
const SENT_WORDS = /\b(sent|send|envoy|envi|gesendet|geschickt|enviado|inviato|verzonden|wys[lł]an|g[oö]nder)|送信/i;

const EMAIL_ADDRESS = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;

// A partly hidden phone number, as sign-in pages show where a text went:
// "+44 7*** ***123", "(•••) •••-12 34", "+X XXXXXXXX34". A fully visible
// number doesn't count (it could be a support line), and X-masks count only
// after a "+", so a code format such as "XXX-123" doesn't.
function hasPhoneNumber(text) {
  const runs = text.match(/[+(]?[\d*•●·∙xX][\d*•●·∙xX ().-]{6,}\d/g) || [];
  return runs.some(run => {
    const digits = (run.match(/\d/g) || []).length;
    let masks = (run.match(/[*•●·∙]/g) || []).length;
    if (run.startsWith('+')) masks += (run.match(/[xX]{2,}/g) || []).join('').length;
    return masks >= 3 && digits >= 2;
  });
}

function codeChannel(text) {
  const t = String(text || '').replace(/\s+/g, ' ').slice(0, 4000);
  if (!t.trim()) return null;
  if (EMAIL_ADDRESS.test(t) || CHANNEL_WORDS.email.some(re => re.test(t))) return 'email';
  const sms = CHANNEL_WORDS.sms.some(re => re.test(t)) || hasPhoneNumber(t);
  if (sms) return 'sms';
  if (CHANNEL_WORDS.authenticator.some(re => re.test(t))) return SENT_WORDS.test(t) ? null : 'authenticator';
  const phone = CHANNEL_WORDS.phone.some(re => re.test(t));
  if (phone && !OTHER_PLACES.some(re => re.test(t))) return 'sms';
  return null;
}

globalThis.fromgmailCodeChannel = codeChannel;
