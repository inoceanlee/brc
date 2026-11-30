const HANGUL_JAMO_START = 0x1100;
const HANGUL_JAMO_END = 0x115f;
const CJK_RADICALS_START = 0x2e80;
const CJK_RADICALS_END = 0xa4cf;
const EXCLUDED_CJK_SYMBOL = 0x303f;
const HANGUL_SYLLABLES_START = 0xac00;
const HANGUL_SYLLABLES_END = 0xd7a3;
const CJK_COMPATIBILITY_START = 0xf900;
const CJK_COMPATIBILITY_END = 0xfaff;
const VERTICAL_FORMS_START = 0xfe10;
const VERTICAL_FORMS_END = 0xfe19;
const CJK_FORMS_START = 0xfe30;
const CJK_FORMS_END = 0xfe6f;
const FULLWIDTH_FORMS_START = 0xff00;
const FULLWIDTH_FORMS_END = 0xff60;
const FULLWIDTH_SIGNS_START = 0xffe0;
const FULLWIDTH_SIGNS_END = 0xffe6;
const KANA_EXTENDED_START = 0x1b000;
const KANA_EXTENDED_END = 0x1b2ff;
const ENCLOSED_IDEOGRAPHS_START = 0x1f200;
const ENCLOSED_IDEOGRAPHS_END = 0x1f2ff;
const CJK_EXTENSION_START = 0x20000;
const CJK_EXTENSION_END = 0x3fffd;

const COMBINING_MARKS = [
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
] as const;

const ZERO_WIDTH_CODE_POINTS = [
  [0x200b, 0x200f],
  [0xfe00, 0xfe0f],
  [0xe0100, 0xe01ef],
] as const;

function inRange(codePoint: number, start: number, end: number): boolean {
  return codePoint >= start && codePoint <= end;
}

function isWide(codePoint: number): boolean {
  return (
    inRange(codePoint, HANGUL_JAMO_START, HANGUL_JAMO_END)
    || codePoint === 0x2329
    || codePoint === 0x232a
    || (inRange(codePoint, CJK_RADICALS_START, CJK_RADICALS_END) && codePoint !== EXCLUDED_CJK_SYMBOL)
    || inRange(codePoint, HANGUL_SYLLABLES_START, HANGUL_SYLLABLES_END)
    || inRange(codePoint, CJK_COMPATIBILITY_START, CJK_COMPATIBILITY_END)
    || inRange(codePoint, VERTICAL_FORMS_START, VERTICAL_FORMS_END)
    || inRange(codePoint, CJK_FORMS_START, CJK_FORMS_END)
    || inRange(codePoint, FULLWIDTH_FORMS_START, FULLWIDTH_FORMS_END)
    || inRange(codePoint, FULLWIDTH_SIGNS_START, FULLWIDTH_SIGNS_END)
    || inRange(codePoint, KANA_EXTENDED_START, KANA_EXTENDED_END)
    || inRange(codePoint, ENCLOSED_IDEOGRAPHS_START, ENCLOSED_IDEOGRAPHS_END)
    || inRange(codePoint, CJK_EXTENSION_START, CJK_EXTENSION_END)
  );
}

function isZeroWidth(codePoint: number): boolean {
  return COMBINING_MARKS.some(([start, end]) => inRange(codePoint, start, end))
    || ZERO_WIDTH_CODE_POINTS.some(([start, end]) => inRange(codePoint, start, end));
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (isZeroWidth(codePoint)) continue;
    width += isWide(codePoint) ? 2 : 1;
  }
  return width;
}
