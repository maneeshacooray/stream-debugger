import { Ionicons } from '@expo/vector-icons';
import React, { memo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { StreamVideoView } from '@/components/StreamVideoView';

import { StatsOverlay } from './StatsOverlay';
import type { Tokens } from './tokens';

const FULLSCREEN_OPTIONS = { enable: false };

interface Props {
  tk: Tokens;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  player: any;
  immersive: boolean;
  onToggleImmersive: () => void;
}

// The video plus two small controls: the stats overlay toggle and the
// fullscreen toggle. In fullscreen the overlay is on by default.
export const PlayerPane = memo(function PlayerPane({ tk, player, immersive, onToggleImmersive }: Props) {
  const [overlay, setOverlay] = useState<boolean | null>(null);
  const [page, setPage] = useState<1 | 2>(1);
  const showOverlay = overlay ?? immersive;

  return (
    <View style={[immersive ? StyleSheet.absoluteFill : styles.frame, { backgroundColor: tk.video }]}>
      {player ? (
        <StreamVideoView style={StyleSheet.absoluteFill} player={player} allowsPictureInPicture fullscreenOptions={FULLSCREEN_OPTIONS} contentFit="contain" nativeControls />
      ) : null}
      {showOverlay && <StatsOverlay page={page} onPage={setPage} />}
      <View style={styles.controls} pointerEvents="box-none">
        <Pressable onPress={() => setOverlay(!showOverlay)} accessibilityRole="button" accessibilityLabel={showOverlay ? 'Hide stats overlay' : 'Show stats overlay'} style={styles.btn}>
          <Ionicons name={showOverlay ? 'stats-chart' : 'stats-chart-outline'} size={16} color="#fff" />
        </Pressable>
        <Pressable onPress={onToggleImmersive} accessibilityRole="button" accessibilityLabel={immersive ? 'Exit fullscreen' : 'Fullscreen'} style={styles.btn}>
          <Ionicons name={immersive ? 'contract' : 'expand'} size={16} color="#fff" />
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { width: '100%', aspectRatio: 16 / 9, borderRadius: 4, overflow: 'hidden' },
  controls: { position: 'absolute', right: 8, bottom: 56, flexDirection: 'column', gap: 6 },
  btn: { width: 32, height: 32, borderRadius: 6, backgroundColor: 'rgba(11,11,10,0.6)', alignItems: 'center', justifyContent: 'center' },
});
