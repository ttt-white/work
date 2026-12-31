export const REPO_COLORS = [
  '#737373', // neutral
  '#ef4444', // red
  '#f97316', // orange
  '#eab308', // yellow
  '#22c55e', // green
  '#14b8a6', // teal
  '#8b5cf6', // purple
  '#ec4899', // pink
] as const;

export const DEFAULT_REPO_BADGE_COLOR = REPO_COLORS[0];

const FIRST_AUTO_REPO_COLOR = '#8b5cf6';
const firstAutoIndex = REPO_COLORS.indexOf(FIRST_AUTO_REPO_COLOR);

/** Order Auto hands out colors in: purple first (Orca's accent), then pink, red, orange, yellow, green, teal. */
export const AUTO_REPO_COLORS: readonly string[] = [
  ...REPO_COLORS.slice(firstAutoIndex),
  ...REPO_COLORS.slice(1, firstAutoIndex),
];

const FILLER_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'and',
  'js',
  'ts',
  'jsx',
  'tsx',
  'py',
  'rb',
  'rs',
  'io',
  'com',
  'org',
  'net',
  'dev',
  'git',
]);

function nameWords(displayName: string): string[] {
  const words = displayName
    .normalize('NFC')
    .replace(/([\p{Ll}\p{N}]\p{M}*)(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{L}\p{M}*)(\p{N})|(\p{N})(\p{L})/gu, '$1$3 $2$4')
    .split(/[^\p{L}\p{N}\p{M}\u200C\u200D]+/u)
    .filter(Boolean);
  const meaningful = words.filter((word) => !FILLER_WORDS.has(word.toLowerCase()));
  return meaningful.length > 0 ? meaningful : words;
}

const isConsonant = (character: string): boolean => /\p{L}/u.test(character) && !/[AEIOUY]/.test(character);
const isFullWidth = (grapheme: string): boolean => /[\uFF01-\uFF60]/u.test(grapheme);
const isSingleCharGlyph = (grapheme: string): boolean =>
  isFullWidth(grapheme) || (/\p{L}/u.test(grapheme) && !/\p{Script=Latin}/u.test(grapheme));

export function suggestRepoMonogram(displayName: string, taken: Iterable<string> = []): string {
  const used = new Set(Array.from(taken, (text) => text.toUpperCase()));
  const words = nameWords(displayName)
    .map((word) => Array.from(word.toUpperCase()).filter((ch) => /^[\p{L}\p{N}]/u.test(ch)))
    .filter((word) => word.length > 0);
  if (words.length === 0) return '?';
  const [first, ...rest] = words;
  const lead = first?.[0];
  if (!lead) return '?';
  if (isSingleCharGlyph(lead)) return lead;
  const later = first.slice(1);
  const candidates = [
    ...(rest.length > 0 ? rest.map((word) => lead + (word[0] ?? '')) : []),
    lead + (later[0] ?? ''),
    ...later.filter(isConsonant).map((ch) => lead + ch),
    ...later.map((ch) => lead + ch),
    ...rest.map((word) => (word[0] ?? '') + (word[1] ?? '')),
    lead,
  ].filter((candidate) => {
    const parts = Array.from(candidate);
    return parts.length === 1 || !parts.some(isSingleCharGlyph);
  });
  for (const candidate of candidates) {
    if (candidate && !used.has(candidate)) return candidate;
  }
  return candidates[0] ?? lead;
}

export type SoftMarkColors = { background: string; foreground: string };

const SOFT_FILL_ALPHA = 0.2;
const SOFT_TEXT_SHIFT = 0.6;
const MIN_SOFT_TEXT_CONTRAST = 6;
const SOFT_SURFACE = { dark: [53, 53, 53], light: [234, 234, 234] } as const;

function hexChannels(hex: string): [number, number, number] {
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

function toHex(channels: readonly number[]): string {
  return `#${channels.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

function compositeOver(fg: readonly number[], bg: readonly number[], alpha: number): number[] {
  return fg.map((value, index) => Math.round(value * alpha + (bg[index] ?? 0) * (1 - alpha)));
}

function channelsLuminance(channels: readonly number[]): number {
  const [r = 0, g = 0, b = 0] = channels.map((value) => {
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: readonly number[], b: readonly number[]): number {
  const [light, dark] = [channelsLuminance(a), channelsLuminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

export function softMarkColors(hexColor: string, scheme: 'light' | 'dark'): SoftMarkColors {
  const channels = hexChannels(hexColor);
  const target = scheme === 'dark' ? 255 : 0;
  const shiftBy = (amount: number): number[] => channels.map((value) => Math.round(value + (target - value) * amount));
  const baseLuminance = channelsLuminance(channels);
  const washBlends = (scheme === 'dark' && baseLuminance < 0.06) || (scheme === 'light' && baseLuminance > 0.85);
  const wash = washBlends ? shiftBy(SOFT_TEXT_SHIFT) : channels;
  const compositedBackground = compositeOver(wash, SOFT_SURFACE[scheme], SOFT_FILL_ALPHA);
  let shift = SOFT_TEXT_SHIFT;
  while (shift < 1 && contrastRatio(shiftBy(shift), compositedBackground) < MIN_SOFT_TEXT_CONTRAST) {
    shift = Math.min(1, shift + 0.05);
  }
  return {
    background: `rgba(${wash.join(', ')}, ${SOFT_FILL_ALPHA})`,
    foreground: toHex(shiftBy(shift)),
  };
}

export type ProjectMark = {
  monogram: string;
  color: string;
};

export function resolveProjectMarks(projects: readonly { path: string; name: string }[]): Map<string, ProjectMark> {
  const result = new Map<string, ProjectMark>();
  const taken = new Set<string>();
  projects.forEach((project, index) => {
    const monogram = suggestRepoMonogram(project.name, taken);
    taken.add(monogram);
    const color = AUTO_REPO_COLORS[index % AUTO_REPO_COLORS.length] ?? DEFAULT_REPO_BADGE_COLOR;
    result.set(project.path, { monogram, color });
  });
  return result;
}

const graphemeSegmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export const segmentMonogramGraphemes = (text: string): string[] =>
  graphemeSegmenter ? Array.from(graphemeSegmenter.segment(text), (part) => part.segment) : Array.from(text);

export const MAX_REPO_MONOGRAM_CHARACTERS = 2;

/** Letters and digits only, at most two grapheme clusters, so the mark stays legible at 16px. */
export function sanitizeRepoMonogramText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const graphemes = segmentMonogramGraphemes(value.trim().normalize('NFC')).filter(
    (g) => g.length <= 16 && /^[\p{L}\p{N}][\p{L}\p{N}\p{M}\u200C\u200D]*$/u.test(g),
  );
  return graphemes.length > 0 ? graphemes.slice(0, MAX_REPO_MONOGRAM_CHARACTERS).join('') : null;
}

// Approximate semibold advance widths (em) for the app font, so wide pairs like `WW` can shrink
// to fit while narrow ones like `OI` stay large. Anything unlisted (digits, CJK) uses a default.
const GLYPH_WIDTHS_EM: Record<string, number> = {
  I: 0.3,
  J: 0.52,
  L: 0.56,
  F: 0.58,
  E: 0.6,
  T: 0.62,
  Z: 0.62,
  S: 0.63,
  P: 0.64,
  Y: 0.64,
  B: 0.66,
  R: 0.66,
  X: 0.66,
  K: 0.67,
  V: 0.67,
  A: 0.68,
  C: 0.7,
  D: 0.72,
  U: 0.72,
  G: 0.73,
  H: 0.73,
  N: 0.74,
  O: 0.76,
  Q: 0.76,
  M: 0.86,
  W: 0.96,
};
const DIGIT_WIDTH_EM = 0.62;
const OTHER_WIDTH_EM = 1;

export function monogramWidthEm(text: string): number {
  return segmentMonogramGraphemes(text.toUpperCase()).reduce(
    (total, grapheme) =>
      total +
      (GLYPH_WIDTHS_EM[grapheme] ?? (!isFullWidth(grapheme) && /^\p{N}$/u.test(grapheme) ? DIGIT_WIDTH_EM : OTHER_WIDTH_EM)),
    0,
  );
}

// Letters fill this much of the mark's height, unless that would be too wide for its width.
const MONOGRAM_HEIGHT_FILL = { one: 0.72, two: 0.8 };
const MONOGRAM_WIDTH_FILL = 0.8;

/** Font size as a fraction of the mark's side, sized so every pair fits inside the tile. */
export function monogramFontScale(text: string): number {
  const heightFill = segmentMonogramGraphemes(text).length > 1 ? MONOGRAM_HEIGHT_FILL.two : MONOGRAM_HEIGHT_FILL.one;
  return Math.min(heightFill, MONOGRAM_WIDTH_FILL / Math.max(monogramWidthEm(text), 0.01));
}

const HEX_COLOR_PATTERN = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function normalizeRepoBadgeColor(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const match = value.trim().match(HEX_COLOR_PATTERN);
  if (!match) {
    return null;
  }

  const rawHex = match[1]!.toLowerCase();
  const hex =
    rawHex.length === 3
      ? rawHex
          .split('')
          .map((part) => part + part)
          .join('')
      : rawHex;
  const normalized = `#${hex}`;
  return REPO_COLORS.find((repoColor) => repoColor === normalized) ?? normalized;
}

export function resolveRepoBadgeColor(value: unknown): string {
  return normalizeRepoBadgeColor(value) ?? DEFAULT_REPO_BADGE_COLOR;
}
