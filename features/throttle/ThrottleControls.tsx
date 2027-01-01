import React, { memo, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Text } from '@/features/tracks/Text';
import { mono } from '@/features/tracks/tokens';

import { describeProfile, fmtKbps, kbpsNow, setThrottle, THROTTLE_PRESETS, type ThrottleProfile, useThrottle, useThrottleStatus } from './store';

// On-picture parts of the network throttle: an amber badge while a slow
// link is on, so a low-quality picture is never mistaken for the stream's
// fault, and a menu to switch presets mid-playback and watch the player react.

const AMBER = '#ffd27a';
const shadow = { textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 };

/** The time, updated every second while the link goes up and down, to show the phase. */
function useNow(on: boolean): number {
  const [now, set] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const tick = () => set(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export const ThrottleBadge = memo(function ThrottleBadge({ top }: { top: number }) {
  const { current } = useThrottle();
  const status = useThrottleStatus();
  const now = useNow(!!current?.periodS);
  if (!current) return null;
  const text = !status.applied
    ? `Throttle not applied · ${status.reason}`
    : current.periodS
      ? `${current.label} · now ${fmtKbps(kbpsNow(current, now))}`
      : `${current.label} · ${describeProfile(current)}`;
  return (
    <View style={[styles.badge, { top }]} pointerEvents="none">
      <Text style={styles.badgeText} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
});

export function ThrottleMenu({ onClose }: { onClose: () => void }) {
  const { current, custom } = useThrottle();
  const pick = (id: string | null) => {
    setThrottle(id);
    onClose();
  };
  const item = (id: string | null, label: string, sub: string | null) => {
    const on = (current?.id ?? null) === id;
    return (
      <Pressable
        key={id ?? 'off'}
        onPress={() => pick(id)}
        accessibilityRole="radio"
        accessibilityState={{ selected: on }}
        accessibilityLabel={`Network ${label}`}
        style={({ pressed }) => [styles.item, pressed && { backgroundColor: 'rgba(255,255,255,0.08)' }]}
      >
        <Text style={[styles.itemText, on && { color: AMBER, textDecorationLine: 'underline' }]}>{label}</Text>
        {sub ? <Text style={styles.itemSub} numberOfLines={1}>{sub}</Text> : null}
      </Pressable>
    );
  };
  return (
    <>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close network menu" />
      <View style={styles.menu} accessibilityRole="menu">
        <Text style={styles.heading}>Network</Text>
        <ScrollView>
          {item(null, 'Off', 'full speed')}
          {THROTTLE_PRESETS.map((p: ThrottleProfile) => item(p.id, p.label, describeProfile(p)))}
          {item('custom', 'Custom', `${describeProfile(custom)} · Settings`)}
        </ScrollView>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  badge: { position: 'absolute', right: 8, maxWidth: '70%', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: AMBER, backgroundColor: 'rgba(0,0,0,0.55)' },
  badgeText: { color: AMBER, fontFamily: mono, fontSize: 11, lineHeight: 15, ...shadow },
  menu: { position: 'absolute', right: 48, top: 8, bottom: 8, width: 236, paddingVertical: 4, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.25)', backgroundColor: 'rgba(11,11,10,0.92)' },
  heading: { color: 'rgba(255,255,255,0.6)', fontSize: 11, paddingHorizontal: 10, paddingVertical: 4 },
  item: { paddingHorizontal: 10, paddingVertical: 5 },
  itemText: { color: '#fff', fontSize: 13 },
  itemSub: { color: 'rgba(255,255,255,0.6)', fontFamily: mono, fontSize: 10 },
});
