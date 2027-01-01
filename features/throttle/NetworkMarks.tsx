import React from 'react';
import { View } from 'react-native';

import type { NetworkChange } from '@/features/session/types';
import { Text } from '@/features/tracks/Text';
import { mono, type Tokens } from '@/features/tracks/tokens';

import { fmtKbps } from './store';

// Timeline marks for the network throttle: a Network track with one band
// per throttled stretch, and the bandwidth cap drawn as an amber line
// on the Bitrate track, so a down-switch can be read against the link it
// reacted to.

type Props = { tk: Tokens; changes: NetworkChange[]; x: (t: number) => number; t0: number; t1: number };

/** Stretches of constant bandwidth, splitting up-and-down links into their phases. */
function stretches(changes: NetworkChange[], t1: number) {
  const out: { a: number; b: number; kbps: number; change: NetworkChange; low: boolean }[] = [];
  changes.forEach((c, i) => {
    const end = i + 1 < changes.length ? changes[i + 1].t : t1;
    if (c.kbps <= 0 || end <= c.t) return;
    if (c.lowKbps && c.periodS) {
      for (let a = c.t, n = 0; a < end && n < 2000; a += c.periodS, n++) {
        const low = n % 2 === 1;
        out.push({ a, b: Math.min(end, a + c.periodS), kbps: low ? c.lowKbps : c.kbps, change: c, low });
      }
    } else {
      out.push({ a: c.t, b: end, kbps: c.kbps, change: c, low: false });
    }
  });
  return out;
}

export function NetworkMarks({ tk, changes, x, t0, t1 }: Props) {
  const fill = tk.isDark ? 'rgba(224,165,75,0.22)' : 'rgba(154,91,0,0.16)';
  const fillLow = tk.isDark ? 'rgba(224,165,75,0.4)' : 'rgba(154,91,0,0.3)';
  return (
    <>
      {stretches(changes, t1).map((s, i) => {
        if (s.b < t0 || s.a > t1) return null;
        const left = Math.max(0, x(s.a));
        const w = Math.max(2, x(Math.min(s.b, t1)) - left);
        const text = s.change.periodS ? fmtKbps(s.kbps) : `${s.change.label} · ${fmtKbps(s.kbps)} · ${s.change.rttMs} ms`;
        return (
          <View key={i} style={{ position: 'absolute', left, width: w, top: 5, bottom: 5, backgroundColor: s.low ? fillLow : fill, borderLeftWidth: 1, borderLeftColor: tk.warn, justifyContent: 'center' }}>
            {w > 56 ? <Text numberOfLines={1} style={{ fontFamily: mono, fontSize: 10, color: tk.text, paddingLeft: 4 }}>{text}</Text> : null}
          </View>
        );
      })}
    </>
  );
}

/** The cap on the Bitrate track. `y` maps bits per second to a pixel row. */
export function CapLine({ tk, changes, x, t0, t1, y }: Props & { y: (bps: number) => number }) {
  return (
    <>
      {stretches(changes, t1).map((s, i) => {
        if (s.b < t0 || s.a > t1) return null;
        const left = Math.max(0, x(s.a));
        const w = Math.max(1, x(Math.min(s.b, t1)) - left);
        return <View key={i} pointerEvents="none" style={{ position: 'absolute', left, width: w, top: Math.max(0, y(s.kbps * 1000) - 1), height: 1.5, backgroundColor: tk.warn }} />;
      })}
    </>
  );
}

/** Whether the session has had the throttle on at any point. */
export const wasThrottled = (changes: NetworkChange[] | undefined) => !!changes?.some((c) => c.kbps > 0);
