import React, { forwardRef } from 'react';
import { Text as RNText, StyleSheet, type TextProps } from 'react-native';

import { fonts } from './tokens';

// Drop-in Text that applies Geist and maps fontWeight to the matching
// family, since custom fonts don't synthesise weights on Android.
export const Text = forwardRef<RNText, TextProps>(function Text({ style, ...rest }, ref) {
  const flat = StyleSheet.flatten(style) ?? {};
  const w = String(flat.fontWeight ?? '400');
  const heavy = w === '600' || w === '700' || w === 'bold';
  const medium = w === '500';
  const isMono = typeof flat.fontFamily === 'string' && flat.fontFamily.startsWith('GeistMono');
  const fontFamily = isMono
    ? heavy ? fonts.monoSemi : medium ? fonts.monoMedium : fonts.mono
    : heavy ? fonts.sansSemi : medium ? fonts.sansMedium : fonts.sans;
  return <RNText ref={ref} {...rest} style={[style, { fontFamily, fontWeight: 'normal' }]} />;
});
