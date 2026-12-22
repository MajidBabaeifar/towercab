// UI-10: the desktop window shows only tcb's own local address; anything else opens outside.

/** True when `url` is on the same origin as tcb's own address `base`. */
export function isOwnUrl(base, url) {
  try {
    const a = new URL(base);
    const b = new URL(url);
    return a.origin === b.origin && ['127.0.0.1', 'localhost'].includes(b.hostname);
  } catch {
    return false;
  }
}

/** Links worth handing to the system browser. */
export function isExternalLink(url) {
  return /^https?:\/\//i.test(url);
}
