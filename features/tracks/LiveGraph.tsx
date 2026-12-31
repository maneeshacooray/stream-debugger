import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { memo, useEffect, useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native';

import { useSession } from '@/features/session/store';
import type { Sample } from '@/features/session/types';

import { mono } from './tokens';
import { Text } from './Text';

// A strip over the video with the last minute of buffer level (bars) and
// the playing bitrate (line), on one time axis, with stalls shaded red.
// A stall shows up as the bars running down to nothing just before the
// red band. Views only, like the timeline, so it draws the same on web
// and native.

const WINDOW = 60; // seconds shown
const H = 40; // plot height
const AMBER = '#ffd27a';
const BAD = '#ff8a80';
const shadow = { textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 };

function firstIndexAfter(samples: Sample[], t: number) {
  let i = samples.length;
  while (i > 0 && samples[i - 1].t >= t) i--;
  return i;
}

export const LiveGraph = memo(function LiveGraph() {
  const samples = useSession((s) => s.samples);
  const stalls = useSession((s) => s.stalls);
  const variants = useSession((s) => s.variants);
  const [w, setW] = useState(0);

  const end = samples.length ? samples[samples.length - 1].t : 0;
  const t0 = Math.max(0, end - WINDOW);
  const shown = samples.slice(firstIndexAfter(samples, t0));
  const x = (t: number) => ((t - t0) / WINDOW) * w;
  const barW = Math.max(1, w / (WINDOW * 2));

  let bufMax = 10;
  let brMax = 1;
  for (const v of variants) brMax = Math.max(brMax, v.bandwidth);
  for (const s of shown) {
    bufMax = Math.max(bufMax, s.buffer);
    if (s.bitrate) brMax = Math.max(brMax, s.bitrate);
  }
  bufMax = Math.ceil(bufMax / 5) * 5;

  const last = shown[shown.length - 1];
  const stalled = stalls.length > 0 && stalls[stalls.length - 1].end === null;

  return (
    <View pointerEvents="none" style={styles.wrap}>
      <View style={styles.legend}>
        <Text style={[styles.t, { color: stalled || (last && last.buffer < 0.5) ? BAD : AMBER }]}>
          Buffer {last ? `${last.buffer.toFixed(1)} s` : '–'}
          {stalled ? ' · stalled' : ''}
        </Text>
        <Text style={styles.t}>Bitrate {last?.bitrate ? `${(last.bitrate / 1e6).toFixed(2)} Mbps` : '–'}</Text>
        <Text style={[styles.t, styles.dim, { marginLeft: 'auto' }]}>last {WINDOW} s · max {bufMax} s</Text>
      </View>
      <View style={styles.plot} onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}>
        {w > 0 &&
          stalls.map((st, i) => {
            const a = Math.max(st.start, t0);
            const b = Math.min(st.end ?? end, end);
            if (b < t0 || a > end) return null;
            return <View key={`s${i}`} style={[styles.stall, { left: x(a), width: Math.max(2, x(b) - x(a)) }]} />;
          })}
        {w > 0 &&
          shown.map((s, i) => (
            <View
              key={`b${i}`}
              style={{
                position: 'absolute',
                left: x(s.t),
                bottom: 0,
                width: barW,
                height: Math.max(1, (s.buffer / bufMax) * H),
                backgroundColor: s.buffer < 0.5 ? BAD : AMBER,
                opacity: 0.75,
              }}
            />
          ))}
        {w > 0 &&
          shown.map((s, i) =>
            s.bitrate ? (
              <View
                key={`r${i}`}
                style={{ position: 'absolute', left: x(s.t), top: Math.min(H - 2, H - (s.bitrate / brMax) * H), width: barW + 0.5, height: 2, backgroundColor: '#ffffff' }}
              />
            ) : null,
          )}
      </View>
    </View>
  );
});

// Whether the strip is shown, remembered across launches. On by default.
const PREF_KEY = '@stream_debugger/player_graph_v1';
let pref: boolean | null = null;
const prefListeners = new Set<(v: boolean) => void>();

export function useLiveGraphPref(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(pref ?? true);
  useEffect(() => {
    prefListeners.add(setOn);
    if (pref === null) {
      AsyncStorage.getItem(PREF_KEY)
        .then((v) => {
          pref = v !== 'off';
          prefListeners.forEach((l) => l(pref as boolean));
        })
        .catch(() => {});
    }
    return () => {
      prefListeners.delete(setOn);
    };
  }, []);
  const set = (v: boolean) => {
    pref = v;
    prefListeners.forEach((l) => l(v));
    AsyncStorage.setItem(PREF_KEY, v ? 'on' : 'off').catch(() => {});
  };
  return [on, set];
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 8, right: 48, bottom: 56, padding: 6, borderRadius: 4, backgroundColor: 'rgba(0,0,0,0.45)' },
  legend: { flexDirection: 'row', gap: 12, paddingBottom: 4 },
  t: { color: '#fff', fontFamily: mono, fontSize: 11, lineHeight: 14, ...shadow },
  dim: { color: 'rgba(255,255,255,0.7)' },
  plot: { height: H, overflow: 'hidden' },
  stall: { position: 'absolute', top: 0, bottom: 0, backgroundColor: 'rgba(255,138,128,0.35)' },
});
