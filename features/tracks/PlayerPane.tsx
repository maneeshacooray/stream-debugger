import { Ionicons } from '@expo/vector-icons';
import React, { memo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { EnhanceBadge } from '@/features/enhance/EnhanceBadge';
import { enhanceSupported, toggleEnhance, useEnhanceLevel } from '@/features/enhance/store';
import { ThrottleBadge, ThrottleMenu } from '@/features/throttle/ThrottleControls';
import { throttleSupported, useThrottle } from '@/features/throttle/store';

import { GoLiveButton, LatencyMeter } from './LatencyMeter';
import { LiveGraph, useLiveGraphPref } from './LiveGraph';
import { StatsOverlay } from './StatsOverlay';
import { Text } from './Text';
import { mono, type Tokens } from './tokens';
import { ZoomableVideo, type ZoomHandle } from './ZoomableVideo';

interface Props {
  tk: Tokens;
  player: any;
  immersive: boolean;
  onToggleImmersive: () => void;
}

// The video plus small controls: stats overlay, enhance on/off (the level
// is set in Settings > Display), network throttle presets (Custom is set in
// Settings > Debugging), the live buffer/bitrate graph, zoom reset
// (while zoomed) and fullscreen. On live streams the graph toggle also shows
// the latency meter (hidden under the stats overlay, which lists latency
// itself), and Go live appears once playback drifts behind. In fullscreen
// the stats overlay is on by default. The screen keeps this pane mounted when
// fullscreen toggles, so the player view is never torn down and rebuilt.
export const PlayerPane = memo(function PlayerPane({ tk, player, immersive, onToggleImmersive }: Props) {
  const [overlay, setOverlay] = useState<boolean | null>(null);
  const [graph, setGraph] = useLiveGraphPref();
  const [scale, setScale] = useState(1);
  const zoom = useRef<ZoomHandle>(null);
  const enhance = useEnhanceLevel();
  const throttle = useThrottle().current;
  const [netMenu, setNetMenu] = useState(false);
  const showOverlay = overlay ?? immersive;

  return (
    <View style={[immersive ? styles.fill : styles.frame, { backgroundColor: tk.video }]}>
      <ZoomableVideo ref={zoom} player={player} onZoomChange={setScale} />
      {showOverlay && <StatsOverlay />}
      {graph && player && <LiveGraph />}
      {graph && player && !showOverlay && <LatencyMeter />}
      {player && <EnhanceBadge level={enhance} />}
      {player && throttleSupported && <ThrottleBadge top={enhance === 'off' ? 8 : 34} />}
      <View style={styles.controls} pointerEvents="box-none">
        {player && <GoLiveButton player={player} style={[styles.btn, styles.zoomBtn]} />}
        {scale > 1.01 && (
          <Pressable onPress={() => zoom.current?.reset()} accessibilityRole="button" accessibilityLabel="Reset zoom" style={[styles.btn, styles.zoomBtn]}>
            <Text style={{ color: '#fff', fontFamily: mono, fontSize: 11 }}>{scale.toFixed(1)}×</Text>
          </Pressable>
        )}
        <Pressable onPress={() => setOverlay(!showOverlay)} accessibilityRole="button" accessibilityLabel={showOverlay ? 'Hide stats overlay' : 'Show stats overlay'} style={styles.btn}>
          <Ionicons name={showOverlay ? 'stats-chart' : 'stats-chart-outline'} size={16} color="#fff" />
        </Pressable>
        {enhanceSupported && (
          <Pressable onPress={toggleEnhance} accessibilityRole="button" accessibilityLabel={enhance === 'off' ? 'Enhance the picture' : 'Show the raw picture'} style={styles.btn}>
            <Ionicons name={enhance === 'off' ? 'sparkles-outline' : 'sparkles'} size={16} color="#fff" />
          </Pressable>
        )}
        {throttleSupported && (
          <Pressable onPress={() => setNetMenu(!netMenu)} accessibilityRole="button" accessibilityLabel={throttle ? `Network throttle ${throttle.label}` : 'Network throttle off'} style={styles.btn}>
            <Ionicons name={throttle ? 'cellular' : 'cellular-outline'} size={16} color={throttle ? '#ffd27a' : '#fff'} />
          </Pressable>
        )}
        <Pressable onPress={() => setGraph(!graph)} accessibilityRole="button" accessibilityLabel={graph ? 'Hide buffer and bitrate graph' : 'Show buffer and bitrate graph'} style={styles.btn}>
          <Ionicons name={graph ? 'pulse' : 'pulse-outline'} size={16} color="#fff" />
        </Pressable>
        <Pressable onPress={onToggleImmersive} accessibilityRole="button" accessibilityLabel={immersive ? 'Exit fullscreen' : 'Fullscreen'} style={styles.btn}>
          <Ionicons name={immersive ? 'contract' : 'expand'} size={16} color="#fff" />
        </Pressable>
      </View>
      {netMenu && <ThrottleMenu onClose={() => setNetMenu(false)} />}
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { width: '100%', aspectRatio: 16 / 9, borderRadius: 4, overflow: 'hidden' },
  fill: { flex: 1, width: '100%', overflow: 'hidden' },
  controls: { position: 'absolute', right: 8, bottom: 56, flexDirection: 'column', alignItems: 'flex-end', gap: 6 },
  btn: { width: 32, height: 32, borderRadius: 6, backgroundColor: 'rgba(11,11,10,0.6)', alignItems: 'center', justifyContent: 'center' },
  zoomBtn: { width: undefined, minWidth: 32, paddingHorizontal: 6 },
});
