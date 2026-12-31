import React, { memo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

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
  { key: 'cmcd', label: 'CMCD', w: 1.8 },
] as const;

// The CMCD keys worth reading at a glance; the full set shows when a row is opened.
function cmcdSummary(c: Record<string, string | true> | null | undefined): string {
  if (!c) return '–';
  const pick = ['br', 'bl', 'mtp', 'ot'].filter((k) => k in c).map((k) => `${k} ${c[k] === true ? '' : c[k]}`.trim());
  return pick.join(' · ') || `${Object.keys(c).length} keys`;
}

function fileName(url: string) {
  const clean = url.split('?')[0];
  return clean.slice(clean.lastIndexOf('/') + 1) || clean;
}

export const SelectionTable = memo(function SelectionTable({ tk, range }: { tk: Tokens; range: Range | null }) {
  const segments = useSession((s) => s.segments);
  const variants = useSession((s) => s.variants);
  const stalls = useSession((s) => s.stalls);
  const cmcdOn = useSession((s) => s.props.cmcd);
  const [open, setOpen] = useState<string | null>(null);

  const rows0 = range ? segments.filter((s) => s.t + s.loadMs / 1000 >= range[0] && s.t <= range[1]) : segments.slice(-8);
  const rows = rows0;
  // CMCD column only when CMCD is on or a request carried it.
  const showCmcd = cmcdOn || rows.some((r) => !!r.cmcd);
  const cols = showCmcd ? COLS : COLS.slice(0, 7);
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
          <View style={{ flex: 1, minWidth: showCmcd ? 720 : 560 }}>
            <View style={[styles.row, { borderBottomColor: tk.line }]}>
              {cols.map((c) => (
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
                <Pressable
                  key={`${s.sn}-${i}`}
                  onPress={() => setOpen(open === `${s.sn}-${i}` ? null : `${s.sn}-${i}`)}
                  accessibilityRole="button"
                  accessibilityLabel={`Details for ${fileName(s.url)}`}
                  style={[{ borderBottomWidth: 1, borderBottomColor: tk.lineSoft }, open === `${s.sn}-${i}` && { backgroundColor: tk.surface }]}
                >
                <View style={styles.row}>
                  <Text numberOfLines={1} style={[c(slow), { flex: COLS[0].w }]}>{fileName(s.url)}</Text>
                  <Text style={[c(), { flex: COLS[1].w }]}>{v?.height ? `${v.height}p` : (s.variant ?? '–')}</Text>
                  <Text style={[c(), { flex: COLS[2].w }]}>{fmtBytes(s.bytes)}</Text>
                  <Text style={[c((s.ttfbMs ?? 0) > 1000), { flex: COLS[3].w }]}>{s.ttfbMs == null ? '–' : `${Math.round(s.ttfbMs).toLocaleString()} ms`}</Text>
                  <Text style={[c(slow), { flex: COLS[4].w }]}>{(s.loadMs / 1000).toFixed(2)} s</Text>
                  <Text style={[c(), { flex: COLS[5].w }]}>{s.duration.toFixed(2)} s</Text>
                  <Text style={[c(slow), { flex: COLS[6].w }]}>{ratio.toFixed(2)}</Text>
                  {showCmcd && <Text numberOfLines={1} style={[c(), { flex: COLS[7].w, color: s.cmcd ? tk.text : tk.text3 }]}>{cmcdOn || s.cmcd ? cmcdSummary(s.cmcd) : 'off'}</Text>}
                </View>
                {open === `${s.sn}-${i}` && (
                  <View style={{ paddingBottom: 8, gap: 2 }}>
                    <Text selectable style={{ fontFamily: mono, fontSize: 11.5, color: tk.text2 }}>{s.url}</Text>
                    {s.cmcd ? (
                      <Text selectable style={{ fontFamily: mono, fontSize: 11.5, color: tk.text }}>
                        {Object.entries(s.cmcd).map(([k, v]) => (v === true ? k : `${k}=${v}`)).join('  ')}
                      </Text>
                    ) : (
                      <Text style={{ fontSize: 12, color: tk.text3 }}>No CMCD on this request{cmcdOn ? '' : '. Turn CMCD on in settings (web only).'}</Text>
                    )}
                  </View>
                )}
                </Pressable>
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
