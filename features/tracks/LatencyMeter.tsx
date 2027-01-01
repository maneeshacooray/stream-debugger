import React, { memo, useMemo } from 'react';
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';

import { canGoLive, fmtDrift, goLive, latencyLevel, latencyStats, type LatencyLevel } from '@/features/latency/stats';
import { sessionStore, useSession } from '@/features/session/store';
import type { Sample } from '@/features/session/types';

import { mono } from './tokens';
import { Text } from './Text';

// Live latency meter on the video: seconds behind the live edge now, the
// last two minutes as a strip with the player's target as a line, and
// whether the gap is growing. Only shows for live streams. Drawn from Views
// like the graph strip, in the same overlay colours: white in range, amber
// past the target, red when far behind.

const WINDOW = 120; // seconds shown
const W = 136; // plot width
const H = 22; // plot height
const AMBER = '#ffd27a';
const BAD = '#ff8a80';
const shadow = { textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 };

const COLOR: Record<LatencyLevel, string> = { ok: '#ffffff', warn: AMBER, bad: BAD };

function lastLatency(samples: Sample[]): number | null {
  for (let i = samples.length - 1; i >= 0; i--) if (samples[i].latency !== null) return samples[i].latency;
  return null;
}

function recent(samples: Sample[], seconds: number): Sample[] {
  if (samples.length === 0) return samples;
  const from = samples[samples.length - 1].t - seconds;
  let i = samples.length;
  while (i > 0 && samples[i - 1].t >= from) i--;
  return samples.slice(i);
}

export const LatencyMeter = memo(function LatencyMeter() {
  const samples = useSession((s) => s.samples);
  const target = useSession((s) => s.props.latencyTarget ?? null);
  const shown = useMemo(() => recent(samples, WINDOW), [samples]);
  const stats = useMemo(() => latencyStats(shown, target), [shown, target]);
  if (!stats) return null;

  const level = latencyLevel(stats.now, target);
  const t1 = shown[shown.length - 1].t;
  const t0 = t1 - WINDOW;
  let max = Math.max(4, (target ?? 0) * 1.5);
  for (const s of shown) if (s.latency !== null) max = Math.max(max, s.latency);
  const y = (v: number) => Math.min(H, (v / max) * H);

  // One bar per 2 px, keeping the worst value in each.
  const buckets = new Map<number, number>();
  for (const s of shown) {
    if (s.latency === null) continue;
    const k = Math.floor((((s.t - t0) / WINDOW) * W) / 2);
    buckets.set(k, Math.max(buckets.get(k) ?? 0, s.latency));
  }
  const drift = fmtDrift(stats.driftPerMin);

  return (
    <View pointerEvents="none" style={styles.wrap} accessibilityLabel={`${stats.now.toFixed(1)} seconds behind live`}>
      <View style={styles.head}>
        <View style={[styles.dot, { backgroundColor: COLOR[level] }]} />
        <Text style={[styles.t, { color: COLOR[level] }]}>{stats.now.toFixed(1)} s behind live</Text>
      </View>
      <View style={styles.plot}>
        {[...buckets.entries()].map(([k, v]) => (
          <View
            key={k}
            style={{ position: 'absolute', left: k * 2, bottom: 0, width: 2, height: Math.max(1, y(v)), backgroundColor: COLOR[latencyLevel(v, target)], opacity: 0.8 }}
          />
        ))}
        {target ? <View style={[styles.target, { bottom: y(target) }]} /> : null}
      </View>
      <Text style={[styles.t, styles.dim]} numberOfLines={1}>
        {[target ? `target ${target.toFixed(1)} s` : null, drift].filter(Boolean).join(' · ') || `last ${WINDOW / 60} min`}
      </Text>
    </View>
  );
});

/** "Go live" in the player controls, shown once the player has drifted well past its target. */
export const GoLiveButton = memo(function GoLiveButton({ player, style }: { player: any; style: StyleProp<ViewStyle> }) {
  const behind = useSession((s) => canGoLive(lastLatency(s.samples), s.props.latencyTarget));
  if (!behind) return null;
  const onPress = () => {
    const s = sessionStore.get();
    goLive(player, lastLatency(s.samples), s.props.latencyTarget);
    sessionStore.log('status', 'Jumped to live edge');
  };
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Jump to the live edge" style={style}>
      <Text style={{ color: '#fff', fontFamily: mono, fontSize: 11 }}>Go live</Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 8, left: 8, width: W + 12, padding: 6, borderRadius: 4, backgroundColor: 'rgba(0,0,0,0.45)' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  t: { color: '#fff', fontFamily: mono, fontSize: 11, lineHeight: 14, ...shadow },
  dim: { color: 'rgba(255,255,255,0.7)', paddingTop: 3 },
  plot: { width: W, height: H, overflow: 'hidden' },
  target: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,255,255,0.55)' },
});
