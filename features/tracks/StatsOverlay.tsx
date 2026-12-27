import React, { memo, useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useSession } from '@/features/session/store';

import { propertyRows } from './PropertiesPanel';
import { fmtBytes, fmtMbps, mono } from './tokens';
import { Text } from './Text';

// mpv-style stats drawn over the video: plain outlined text, no panel.
// Page 1 is the numbers, page 2 is small buffer and throughput graphs.

const shadow = { textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 };
const BAD = '#ff8a80';
const AMBER = '#ffd27a';

export const StatsOverlay = memo(function StatsOverlay({ page, onPage }: { page: 1 | 2; onPage: (p: 1 | 2) => void }) {
  const session = useSession((s) => s);
  const rows = useMemo(() => propertyRows(session), [session]);
  const last = session.segments[session.segments.length - 1];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={styles.pages} pointerEvents="box-none">
        {([1, 2] as const).map((p) => (
          <Pressable key={p} onPress={() => onPage(p)} accessibilityRole="button" accessibilityLabel={p === 1 ? 'Show stats' : 'Show graphs'} hitSlop={10}>
            <Text style={[styles.t, { textDecorationLine: page === p ? 'underline' : 'none' }]}>{p} {p === 1 ? 'stats' : 'graphs'}</Text>
          </Pressable>
        ))}
      </View>

      {page === 1 ? (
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
      ) : (
        <View style={styles.block} pointerEvents="none">
          <MiniGraph label="Buffer ahead (s)" values={session.samples.slice(-120).map((s) => s.buffer)} color={AMBER} />
          {session.samples.some((s) => s.latency !== null) && (
            <MiniGraph label="Latency behind live (s)" values={session.samples.slice(-120).filter((s) => s.latency !== null).map((s) => s.latency as number)} color="#ffffff" />
          )}
          <MiniGraph
            label="Throughput (Mbps)"
            values={
              session.segments.length > 0
                ? session.segments.slice(-60).filter((s) => s.loadMs > 0).map((s) => (s.bytes * 8) / (s.loadMs / 1000) / 1e6)
                : session.samples.slice(-120).filter((s) => s.estThroughput).map((s) => (s.estThroughput as number) / 1e6)
            }
            color="#ffffff"
            note={`${session.segments.length === 0 ? 'estimated · ' : ''}${fmtMbps(session.props.bitrate)} selected`}
          />
        </View>
      )}
    </View>
  );
});

function MiniGraph({ label, values, color, note }: { label: string; values: number[]; color: string; note?: string }) {
  const max = Math.max(1, ...values);
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={[styles.t, { fontSize: 12 }]}>{label}{note ? `  ·  ${note}` : ''}</Text>
      <View style={{ width: 300, height: 48, backgroundColor: 'rgba(0,0,0,0.45)', flexDirection: 'row', alignItems: 'flex-end' }}>
        {values.map((v, i) => (
          <View key={i} style={{ flex: 1, height: Math.max(1, (v / max) * 46), backgroundColor: v < 0.5 && color === AMBER ? BAD : color, opacity: 0.85 }} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { position: 'absolute', left: 20, top: 16, maxWidth: 560 },
  pages: { position: 'absolute', right: 20, top: 16, flexDirection: 'row', gap: 14 },
  t: { color: '#fff', fontFamily: mono, fontSize: 14, lineHeight: 20, ...shadow },
  k: { fontFamily: mono, fontWeight: '600' },
});
