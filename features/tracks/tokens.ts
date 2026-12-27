import { useColorScheme } from 'react-native';

import { useThemeMode } from '@/config/streams';

// Tracks UI tokens. Monochrome warm grays, hairlines instead of cards, and
// colour only where it means something: red for stalls and slow segments,
// amber for warnings, blue for the current selection.

export interface Tokens {
  isDark: boolean;
  bg: string;
  surface: string; // inputs, selected rows
  raised: string; // hover / active row
  line: string; // hairline between regions
  lineSoft: string; // hairline inside a region
  text: string;
  text2: string; // secondary
  text3: string; // labels, axis
  invertBg: string; // primary button
  invertText: string;
  select: string;
  selectFill: string;
  bad: string;
  warn: string;
  variant: [string, string, string]; // low, mid, high ladder rungs
  bar: string; // neutral data mark
  barSoft: string;
  video: string;
}

export const dark: Tokens = {
  isDark: true,
  bg: '#161514',
  surface: '#1c1b1a',
  raised: '#242321',
  line: '#2b2a28',
  lineSoft: '#242321',
  text: '#ecebe9',
  text2: '#a3a19d',
  text3: '#8c8a86',
  invertBg: '#ecebe9',
  invertText: '#161514',
  select: '#7aaef7',
  selectFill: 'rgba(122,174,247,0.10)',
  bad: '#f0706a',
  warn: '#e0a54b',
  variant: ['#26303b', '#34465e', '#3e5f8f'],
  bar: '#4a4946',
  barSoft: '#2e2d2b',
  video: '#0b0b0a',
};

export const light: Tokens = {
  isDark: false,
  bg: '#fbfaf9',
  surface: '#f3f2f0',
  raised: '#ebe9e6',
  line: '#e3e1de',
  lineSoft: '#ebe9e6',
  text: '#1f1e1c',
  text2: '#55534f',
  text3: '#6b6965',
  invertBg: '#1f1e1c',
  invertText: '#fbfaf9',
  select: '#2f6bd6',
  selectFill: 'rgba(47,107,214,0.10)',
  bad: '#b3261e',
  warn: '#9a5b00',
  variant: ['#d9e2ef', '#b5c8e3', '#88a8d6'],
  bar: '#a3a19d',
  barSoft: '#e3e1de',
  video: '#0b0b0a',
};

// Geist and Geist Mono, loaded in app/_layout.tsx. Custom fonts on Android
// ignore fontWeight, so each weight is its own family; the Text wrapper in
// ./Text.tsx picks the right one from fontWeight.
export const fonts = {
  sans: 'Geist_400Regular',
  sansMedium: 'Geist_500Medium',
  sansSemi: 'Geist_600SemiBold',
  mono: 'GeistMono_400Regular',
  monoMedium: 'GeistMono_500Medium',
  monoSemi: 'GeistMono_600SemiBold',
};
export const mono = fonts.mono;

/**
 * Base style for single-line TextInputs in a fixed-height box. Android adds
 * its own vertical padding and font padding, which clips the glyphs top and
 * bottom (seen with Geist Mono in the URL bar); zero them and centre the text.
 */
export const inputReset = {
  paddingVertical: 0,
  includeFontPadding: false,
  textAlignVertical: 'center',
} as const;

export const type = {
  body: 13,
  small: 12,
  tiny: 11,
};

export function useTokens(): Tokens {
  const mode = useThemeMode();
  const system = useColorScheme();
  const scheme = mode === 'system' ? system : mode;
  return scheme === 'light' ? light : dark;
}

// ---- formatting helpers shared by the Tracks screen ----

export const fmtMbps = (bps: number | null | undefined, digits = 2) => (bps ? `${(bps / 1e6).toFixed(digits)} Mbps` : '–');

export function fmtClock(sec: number, withTenths = false): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  const ss = withTenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${String(m).padStart(2, '0')}:${ss}`;
}

export const fmtBytes = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(2)} MB` : `${Math.round(b / 1e3)} kB`);
