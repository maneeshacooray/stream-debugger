import React, { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { useSession } from '@/features/session/store';

import { propertyRows } from './PropertiesPanel';
import { fmtBytes, mono } from './tokens';
import { Text } from './Text';

// mpv-style stats drawn over the video: plain outlined text, no panel.
// The buffer and bitrate history is the graph strip (LiveGraph); the
// longer history, throughput and latency are on the Timeline.

const shadow = { textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 };
const BAD = '#ff8a80';

export const StatsOverlay = memo(function StatsOverlay() {
  const session = useSession((s) => s);
  const rows = useMemo(() => propertyRows(session), [session]);
  const last = session.segments[session.segments.length - 1];

  return (
    <View style={styles.block} pointerEvents="none">
      {rows.map((r) => (
        <Text key={r.k} style={[styles.t, r.bad && { color: BAD }]}>
          <Text style={styles.k}>{r.k}: </Text>
          {r.v}
        </Text>
      ))}
      {last && (
        <Text style={styles.t}>
          <Text style={styles.k}>Last segment: </Text>
          {fmtBytes(last.bytes)} in {(last.loadMs / 1000).toFixed(2)} s
        </Text>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  block: { position: 'absolute', left: 16, top: 12, right: 56, maxWidth: 560 },
  t: { color: '#fff', fontFamily: mono, fontSize: 13, lineHeight: 18, ...shadow },
  k: { fontFamily: mono, fontWeight: '600' },
});
