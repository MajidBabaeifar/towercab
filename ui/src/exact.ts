// The text of an artifact (UI-54). No browser here, so tests can read it.

/** A file's text with nothing taken off, also not a byte order mark, so Copy gives exactly the file. */
export const exactText = (data: ArrayBuffer | Uint8Array): string => new TextDecoder('utf-8', { ignoreBOM: true }).decode(data);

/** The start of a long text: at most `lines` lines and about `most` characters, up to the end of a line when
 * there is one near. */
export function startOf(text: string, most: number, lines = Number.POSITIVE_INFINITY): string {
  let at = -1;
  for (let n = 0; n < lines; n++) {
    at = text.indexOf('\n', at + 1);
    if (at < 0 || at >= most) break;
    if (n === lines - 1) return text.slice(0, at + 1);
  }
  if (text.length <= most) return text;
  const end = text.lastIndexOf('\n', most);
  if (end > most / 2) return text.slice(0, end + 1);
  // never between the two halves of one character
  const half = text.charCodeAt(most - 1);
  return text.slice(0, half >= 0xd800 && half <= 0xdbff ? most - 1 : most);
}
