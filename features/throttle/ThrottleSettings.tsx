import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Text } from '@/features/tracks/Text';
import { inputReset, mono, type Tokens } from '@/features/tracks/tokens';

import { describeProfile, setCustomThrottle, setThrottle, THROTTLE_PRESETS, useThrottle } from './store';

// Settings › Debugging › Network throttle: the presets, plus the numbers
// for Custom. Same look as the Enhance video row: text radios, underlined
// when on.

const NOTE =
  Platform.OS === 'web'
    ? "Slows the player's own requests (playlists, segments, keys) to a link like this, so you can watch how it switches quality. It can only slow your real network down. It needs hls.js, so streams that fall back to the browser's own HLS player aren't covered. Off each time the app starts."
    : "Slows the player's own requests (playlists, segments, keys) to a link like this, so you can watch how it switches quality. Other apps and the rest of the device aren't affected, and it can only slow your real network down. Off each time the app starts.";

export function ThrottleSettingsRow({ tk }: { tk: Tokens }) {
  const { current, custom } = useThrottle();
  const opts: { id: string | null; label: string }[] = [{ id: null, label: 'Off' }, ...THROTTLE_PRESETS.map((p) => ({ id: p.id, label: p.label })), { id: 'custom', label: 'Custom' }];
  return (
    <View style={[styles.row, { borderBottomColor: tk.lineSoft }]}>
      <View style={{ gap: 2 }}>
        <Text style={{ color: tk.text, fontSize: 14 }}>Network throttle</Text>
        <Text style={{ color: tk.text3, fontSize: 12, lineHeight: 17 }}>{NOTE}</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 8 }}>
        {opts.map((o) => {
          const on = (current?.id ?? null) === o.id;
          return (
            <Pressable key={o.id ?? 'off'} onPress={() => setThrottle(o.id)} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`Network throttle ${o.label}`} hitSlop={8}>
              <Text style={[{ fontSize: 14, color: on ? tk.text : tk.text2 }, on && { textDecorationLine: 'underline' }]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {current && <Text style={{ color: tk.text3, fontFamily: mono, fontSize: 12 }}>{describeProfile(current)}</Text>}
      {current?.id === 'custom' && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <NumField tk={tk} label="Download, kbps" value={custom.kbps} min={16} max={1_000_000} onCommit={(kbps) => setCustomThrottle({ kbps })} />
          <NumField tk={tk} label="Round trip, ms" value={custom.rttMs} min={0} max={10_000} onCommit={(rttMs) => setCustomThrottle({ rttMs })} />
          <NumField tk={tk} label="Loss, %" value={custom.lossPct} min={0} max={50} onCommit={(lossPct) => setCustomThrottle({ lossPct })} />
        </View>
      )}
    </View>
  );
}

function NumField({ tk, label, value, min, max, onCommit }: { tk: Tokens; label: string; value: number; min: number; max: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft.replace(',', '.'));
    if (!Number.isFinite(n) || draft.trim() === '') {
      setDraft(String(value));
      return;
    }
    const v = Math.min(max, Math.max(min, n));
    setDraft(String(v));
    if (v !== value) onCommit(v);
  };
  return (
    <View style={{ width: 132 }}>
      <Text style={{ color: tk.text2, fontSize: 12, paddingBottom: 4 }}>{label}</Text>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onEndEditing={commit}
        onSubmitEditing={commit}
        onBlur={commit}
        keyboardType="numeric"
        returnKeyType="done"
        accessibilityLabel={label}
        style={[styles.input, { borderColor: tk.line, backgroundColor: tk.surface, color: tk.text }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { borderBottomWidth: 1, gap: 8, paddingVertical: 12 },
  input: { ...inputReset, height: 34, borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, fontFamily: mono, fontSize: 13, lineHeight: 17 },
});
