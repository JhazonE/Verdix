// Turns a printer byte stream back into the text it prints, so the e-journal's
// copy of a document comes from the same generator as the paper one.

const ESC = 0x1b;
const GS = 0x1d;
const FS = 0x1c;
const DOTS_PER_COLUMN = 12; // font A

// Code page 437, bytes 0x80-0xFF — the code page every generator selects.
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

/** Bytes taken by an ESC or GS command, its two lead bytes included. */
function commandLength(bytes: Uint8Array, i: number): number {
  const lead = bytes[i];
  const op = bytes[i + 1];
  if (lead === FS) return 2;
  if (lead === ESC) {
    if (op === 0x40 || op === 0x32) return 2;            // @  2
    if (op === 0x70) return 5;                           // p m t1 t2
    if (op === 0x24) return 4;                           // $ nL nH
    return 3;                                            // a E M t - G ! 3 d J R
  }
  // GS V m [n]
  if (op === 0x56) return bytes[i + 2] === 65 || bytes[i + 2] === 66 ? 4 : 3;
  return 3;
}

export function escposToText(bytes: Uint8Array, cols: number): string {
  const lines: string[] = [];
  let line = '';
  let align = 0;      // 0 left, 1 centre, 2 right
  let lineAlign = 0;  // the alignment in force when the line's first character arrived

  const put = (text: string) => {
    if (!line) lineAlign = align;
    line += text;
  };
  const flush = () => {
    const text = line.replace(/\s+$/, '');
    const spare = Math.max(0, cols - text.length);
    const indent = !text ? 0 : lineAlign === 1 ? Math.floor(spare / 2) : lineAlign === 2 ? spare : 0;
    lines.push(' '.repeat(indent) + text);
    line = '';
  };

  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === ESC || b === GS || b === FS) {
      const op = bytes[i + 1];
      if (b === ESC && op === 0x61) align = bytes[i + 2] & 3;
      if (b === ESC && op === 0x24) {
        const column = Math.floor((bytes[i + 2] + bytes[i + 3] * 256) / DOTS_PER_COLUMN);
        if (column > line.length) put(' '.repeat(column - line.length));
      }
      i += commandLength(bytes, i) - 1;
    } else if (b === 0x0a) {
      flush();
    } else if (b >= 0x80) {
      put(CP437_HIGH[b - 0x80]);
    } else if (b >= 0x20) {
      put(String.fromCharCode(b));
    }
  }
  if (line) flush();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.join('\n');
}
