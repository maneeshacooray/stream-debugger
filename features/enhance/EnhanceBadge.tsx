import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/features/tracks/Text';
import { mono } from '@/features/tracks/tokens';

import { ENHANCE_LABEL, type EnhanceLevel, useEnhanceStatus } from './store';

// Says on the picture itself that it has been processed, so a sharpened
// picture is never mistaken for what the encoder sent. Amber, like other
// warnings in the app.

const AMBER = '#ffd27a';
const shadow = { textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 };

export const EnhanceBadge = memo(function EnhanceBadge({ level }: { level: EnhanceLevel }) {
  const status = useEnhanceStatus();
  if (level === 'off') return null;
  return (
    <View style={styles.wrap} pointerEvents="none">
      <Text style={styles.t} numberOfLines={1}>
        {status.failed ? 'Enhance unavailable · raw picture' : `Enhanced ${ENHANCE_LABEL[level].toLowerCase()} · not source quality`}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 8, right: 8, maxWidth: '70%', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: AMBER, backgroundColor: 'rgba(0,0,0,0.55)' },
  t: { color: AMBER, fontFamily: mono, fontSize: 11, lineHeight: 15, ...shadow },
});
