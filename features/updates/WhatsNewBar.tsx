import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/features/tracks/Text';
import { useTokens } from '@/features/tracks/tokens';

import { useUpdater } from './store';
import { dismissWhatsNew, useWhatsNew } from './whatsNew';

/** Once-per-version "What's new" panel over the bottom of the screen. */
export function WhatsNewBar() {
  const tk = useTokens();
  const insets = useSafeAreaInsets();
  const info = useWhatsNew();
  const { status, dismissed } = useUpdater();
  const [closed, setClosed] = useState(false);
  if (!info || closed) return null;
  // Let an update prompt take the spot; this shows again next launch.
  const updatePromptUp = !dismissed && status.kind !== 'idle' && status.kind !== 'checking' && status.kind !== 'upToDate' && !(status.kind === 'error' && !status.release);
  if (updatePromptUp) return null;

  const close = () => {
    setClosed(true);
    dismissWhatsNew();
  };

  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', paddingHorizontal: 12 }]}>
      <View accessibilityRole="alert" style={[styles.panel, { marginBottom: insets.bottom + 12, backgroundColor: tk.surface, borderColor: tk.line }]}>
        <Text style={{ color: tk.text, fontSize: 14, fontWeight: '500' }}>{`What's new in ${info.version}`}</Text>
        <View style={{ gap: 6 }}>
          {info.notes.map((n, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
              <Text style={{ color: tk.text3, fontSize: 13 }}>·</Text>
              <Text style={{ color: tk.text2, fontSize: 13, flex: 1 }}>{n}</Text>
            </View>
          ))}
        </View>
        <Pressable onPress={close} accessibilityRole="button" hitSlop={6} style={[styles.primary, { backgroundColor: tk.invertBg }]}>
          <Text style={{ color: tk.invertText, fontSize: 13, fontWeight: '500' }}>Got it</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 12, gap: 10, borderWidth: 1, borderRadius: 6, maxWidth: 560, width: '100%', alignSelf: 'center' },
  primary: { height: 32, paddingHorizontal: 14, borderRadius: 6, justifyContent: 'center', alignSelf: 'flex-start' },
});
