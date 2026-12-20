// Invitation helpers for TaskPair. Pure functions, no imports. Version 2: link carries code and inviter name only.

export const PAGES_URL = 'https://alialeem01.github.io/taskpair/join/';
export const APK_URL =
  'https://github.com/alialeem01/taskpair/releases/latest/download/app-release.apk';

const CODE_RE = /^[A-Za-z0-9_-]{8,64}$/;

// https link that is clickable in WhatsApp/SMS. The page then opens the app.
export function buildInviteLink(space, from) {
  return PAGES_URL + '?c=' + encodeURIComponent(space) + '&f=' + encodeURIComponent(from);
}

export function buildInviteMessage(space, from) {
  return (
    from + ' invited you to share tasks in TaskPair.\n\n' +
    'Tap this link on your Android phone: ' + buildInviteLink(space, from) + '\n\n' +
    'If the app is not installed, the page lets you download it. Install it, then tap the link again.'
  );
}

// Reads an invitation from taskpair://join?... or from the https invitation link
// (also works when a whole pasted message contains the link).
// Returns { space, from } or null.
export function parseInvite(url) {
  try {
    if (!url || typeof url !== 'string') return null;
    const m = url.match(/(?:taskpair:\/\/join\/?|https?:\/\/[^\s?#]+\/join\/?)\?([^#\s]*)/i);
    if (!m) return null;
    const params = {};
    m[1].split('&').forEach((pair) => {
      const i = pair.indexOf('=');
      if (i < 0) return;
      const k = decodeURIComponent(pair.slice(0, i));
      const v = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
      params[k] = v;
    });
    const space = (params.c || '').trim();
    const from = (params.f || '').trim();
    if (!CODE_RE.test(space) || !from || from.length > 40) return null;
    return { space, from };
  } catch (e) {
    return null;
  }
}
