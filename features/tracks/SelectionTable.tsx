import React, { memo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { useSession } from '@/features/session/store';

import type { Range } from './Timeline';
import { fmtBytes, fmtClock, mono, type Tokens } from './tokens';
import { Text } from './Text';

// Segment requests inside the selected range, one row each. A request that
// took longer than the media it carried is marked in red: that's the row
// that explains a stall.

const COLS = [
  { key: 'seg', label: 'Segment', w: 2.2 },
  { key: 'var', label: 'Variant', w: 1.2 },
  { key: 'size', label: 'Size', w: 1.2 },
  { key: 'ttfb', label: 'TTFB', w: 1.1 },
  { key: 'dl', label: 'Download', w: 1.2 },
  { key: 'dur', label: 'Duration', w: 1.1 },
  { key: 'ratio', label: 'Ratio', w: 0.9 },
] as const;

function fileName(url: string) {
  const clean = url.split('?')[0];
  return clean.slice(clean.lastIndexOf('/') + 1) || clean;
}

export const SelectionTable = memo(function SelectionTable({ tk, range }: { tk: Tokens; range: Range | null }) {
  const segments = useSession((s) => s.segments);
  const variants = useSession((s) => s.variants);
  const stalls = useSession((s) => s.stalls);

  const rows = range ? segments.filter((s) => s.t + s.loadMs / 1000 >= range[0] && s.t <= range[1]) : segments.slice(-8);
  const stallsIn = range ? stalls.filter((s) => (s.end ?? Infinity) >= range[0] && s.start <= range[1]) : [];

  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 16 }}>
      <View style={{ flexDirection: 'row', gap: 16, alignItems: 'baseline', marginBottom: 6, flexWrap: 'wrap' }}>
        <Text style={{ color: tk.text, fontWeight: '500', fontSize: 13 }}>{range ? 'Selection' : 'Latest requests'}</Text>
        {range && (
          <Text style={{ color: tk.text2, fontFamily: mono, fontSize: 12 }}>
            {fmtClock(range[0], true)} – {fmtClock(range[1], true)} · {(range[1] - range[0]).toFixed(1)} s · {rows.length} segments
            {stallsIn.length ? ` · ${stallsIn.length} stall${stallsIn.length > 1 ? 's' : ''}` : ''}
          </Text>
        )}
      </View>
      {rows.length === 0 ? (
        <Text style={{ color: tk.text3, fontSize: 13, paddingVertical: 8 }}>
          {segments.length === 0 ? 'No segment requests recorded. Per-request timing comes from hls.js on web and ExoPlayer on Android; on iOS the timeline shows throughput estimated from buffer growth.' : 'No requests in this range.'}
        </Text>
      ) : (
        <ScrollView horizontal contentContainerStyle={{ minWidth: '100%' }}>
          <View style={{ flex: 1, minWidth: 560 }}>
            <View style={[styles.row, { borderBottomColor: tk.line }]}>
              {COLS.map((c) => (
                <Text key={c.key} style={[styles.cell, { flex: c.w, color: tk.text3 }]}>
                  {c.label}
                </Text>
              ))}
            </View>
            {rows.map((s, i) => {
              const ratio = s.duration > 0 ? s.loadMs / 1000 / s.duration : 0;
              const slow = ratio > 1;
              const v = s.variant !== null ? variants[s.variant] : undefined;
              const c = (bad?: boolean) => [styles.cell, { color: bad ? tk.bad : tk.text, fontFamily: mono }];
              return (
                <View key={`${s.sn}-${i}`} style={[styles.row, { borderBottomColor: tk.lineSoft }]}>
                  <Text numberOfLines={1} style={[c(slow), { flex: COLS[0].w }]}>{fileName(s.url)}</Text>
                  <Text style={[c(), { flex: COLS[1].w }]}>{v?.height ? `${v.height}p` : (s.variant ?? '–')}</Text>
                  <Text style={[c(), { flex: COLS[2].w }]}>{fmtBytes(s.bytes)}</Text>
                  <Text style={[c((s.ttfbMs ?? 0) > 1000), { flex: COLS[3].w }]}>{s.ttfbMs == null ? '–' : `${Math.round(s.ttfbMs).toLocaleString()} ms`}</Text>
                  <Text style={[c(slow), { flex: COLS[4].w }]}>{(s.loadMs / 1000).toFixed(2)} s</Text>
                  <Text style={[c(), { flex: COLS[5].w }]}>{s.duration.toFixed(2)} s</Text>
                  <Text style={[c(slow), { flex: COLS[6].w }]}>{ratio.toFixed(2)}</Text>
                </View>
              );
            })}
          </View>
        </ScrollView>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', borderBottomWidth: 1 },
  cell: { fontSize: 12.5, paddingVertical: 6, paddingRight: 10 },
});
