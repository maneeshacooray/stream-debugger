import { useColorScheme } from 'react-native';

/**
 * Centralized theme configuration for Stream Debugger
 * Used across all components for consistent styling
 */
export interface Theme {
  isDark: boolean;
  bg: {
    primary: string;
    secondary: string;
    tertiary: string;
    card: string;
    elevated: string;
  };
  accent: {
    primary: string;
    success: string;
    warning: string;
    error: string;
    info: string;
  };
  text: {
    primary: string;
    secondary: string;
    muted: string;
  };
  border: string;
}

export const darkTheme: Theme = {
  isDark: true,
  // Matches features/tracks/tokens.ts (dark).
  bg: {
    primary: '#161514',
    secondary: '#1c1b1a',
    tertiary: '#242321',
    card: '#1c1b1a',
    elevated: '#242321',
  },
  accent: {
    primary: '#7aaef7',
    success: '#a3a19d',
    warning: '#e0a54b',
    error: '#f0706a',
    info: '#7aaef7',
  },
  text: {
    primary: '#ecebe9',
    secondary: '#a3a19d',
    muted: '#8c8a86',
  },
  border: '#2b2a28',
};

export const lightTheme: Theme = {
  isDark: false,
  // Matches features/tracks/tokens.ts (light).
  bg: {
    primary: '#fbfaf9',
    secondary: '#f3f2f0',
    tertiary: '#ebe9e6',
    card: '#fbfaf9',
    elevated: '#f3f2f0',
  },
  accent: {
    primary: '#2f6bd6',
    success: '#55534f',
    warning: '#9a5b00',
    error: '#b3261e',
    info: '#2f6bd6',
  },
  text: {
    primary: '#1f1e1c',
    secondary: '#55534f',
    muted: '#6b6965',
  },
  border: '#e3e1de',
};

/**
 * Hook to get the current app theme.
 * Returns stable theme constants to prevent unnecessary re-renders of components
 * that depend on the theme object for styles or other memoized calculations.
 */
export function useAppTheme(mode?: 'system' | 'light' | 'dark'): Theme {
  const systemColorScheme = useColorScheme();

  // Determine effective color scheme
  const isSystem = !mode || mode === 'system';
  const effectiveScheme = isSystem ? systemColorScheme : mode;
  const isDark = effectiveScheme === 'dark';

  return isDark ? darkTheme : lightTheme;
}
