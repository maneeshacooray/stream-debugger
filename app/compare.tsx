import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StatusBar, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useStreamConfig } from '@/config/streams';
import { removeSummary, saveSummary, useSavedSessions } from '@/features/compare/store';
import { compareMetric, METRICS, parseSessionFile, type SessionSummary, summarize } from '@/features/compare/summary';
import { useSession } from '@/features/session/store';
import { Text } from '@/features/tracks/Text';
import { fonts, inputReset, mono, type Tokens, useTokens } from '@/features/tracks/tokens';

// Compare mode: two sessions side by side with the difference for each
// number. A is the baseline (a saved or imported session), B is usually the
// session playing now, so "did startup get faster after the encoder
// change?" is: save, change, play again, look at Startup.

const LIVE = 'live';

function notify(title: string, message: string) {
  if (Platform.OS === 'web') window.alert(`${title}\n\n${message}`);
  else Alert.alert(title, message);
}

function host(url: string) {
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return m ? m[1] : url;
}

function when(ts: number) {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Web only: pick an exported session (.json or report .html) and return its text. */
function pickFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json,text/html,.html';
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      f.text().then(resolve, () => resolve(null));
    };
    input.click();
  });
}

export default function Compare() {
  const tk = useTokens();
  const insets = useSafeAreaInsets();
  const { streams } = useStreamConfig();
  const { sessions: saved, loaded } = useSavedSessions();
  const session = useSession((s) => s);

  const liveName = streams.find((s) => s.url === session.url)?.name ?? (session.url ? host(session.url) : 'No stream');
  const live = useMemo(
    () => summarize(session, { id: LIVE, name: liveName, platform: Platform.OS, appVersion: Constants.expoConfig?.version ?? null }),
    [session, liveName],
  );

  const [aId, setAId] = useState<string | null>(null);
  const [bId, setBId] = useState<string>(LIVE);
  const [picking, setPicking] = useState<'a' | 'b' | null>(null);

  const byId = (id: string | null): SessionSummary | null => (id === LIVE ? live : (saved.find((s) => s.id === id) ?? null));
  // Default baseline: the newest saved session.
  const a = byId(aId) ?? saved[0] ?? null;
  const b = byId(bId) ?? live;

  const saveLive = async () => {
    if (live.watchedSec < 1) return notify('Nothing to save yet', 'Play a stream for a few seconds first.');
    const copy: SessionSummary = { ...live, id: `${live.recordedAt}-${Math.random().toString(36).slice(2, 8)}`, name: `${liveName} · ${when(live.recordedAt)}` };
    await saveSummary(copy);
    notify('Saved', `"${copy.name}" is saved. Change the stream or encoder, play again, and compare it with this one.`);
  };

  const importText = async (text: string, side: 'a' | 'b') => {
    const r = parseSessionFile(text);
    if ('error' in r) return notify('Could not read that session', r.error);
    const s = { ...r.summary, name: `${host(r.summary.url) || 'Imported'} · ${when(r.summary.recordedAt)}` };
    await saveSummary(s);
    if (side === 'a') setAId(s.id);
    else setBId(s.id);
    setPicking(null);
  };

  const rows = a && b ? METRICS.map((m) => ({ m, ...compareMetric(m, a, b) })).filter((r) => r.a !== null || r.b !== null) : [];
  const better = rows.filter((r) => r.verdict === 'better').length;
  const worse = rows.filter((r) => r.verdict === 'worse').length;

  return (
    <View style={{ flex: 1, backgroundColor: tk.bg, paddingTop: insets.top }}>
      <StatusBar barStyle={tk.isDark ? 'light-content' : 'dark-content'} />
      <View style={[styles.toolbar, { borderBottomColor: tk.line }]}>
        <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} accessibilityRole="button" accessibilityLabel="Back" style={styles.icon} hitSlop={6}>
          <Ionicons name="chevron-back" size={18} color={tk.text2} />
        </Pressable>
        <Text style={{ color: tk.text, fontWeight: '500', fontSize: 13 }}>Compare</Text>
        <View style={{ flex: 1 }} />
        <Pressable onPress={saveLive} accessibilityRole="button" style={[styles.secondary, { borderColor: tk.line }]}>
          <Text style={{ color: tk.text, fontSize: 13 }}>Save this session</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <View style={{ width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: 16 }}>
          <Side tk={tk} label="A" role="baseline" s={a} onChange={() => setPicking(picking === 'a' ? null : 'a')} open={picking === 'a'} />
          {picking === 'a' && <Picker tk={tk} live={live} saved={saved} current={a?.id ?? null} onPick={(id) => { setAId(id); setPicking(null); }} onImport={(t) => importText(t, 'a')} />}
          <Side tk={tk} label="B" role={b.id === LIVE ? 'playing now' : 'compared'} s={b} onChange={() => setPicking(picking === 'b' ? null : 'b')} open={picking === 'b'} />
          {picking === 'b' && <Picker tk={tk} live={live} saved={saved} current={b.id} onPick={(id) => { setBId(id); setPicking(null); }} onImport={(t) => importText(t, 'b')} />}

          {!a ? (
            loaded && (
              <View style={{ paddingVertical: 20, gap: 8 }}>
                <Text style={{ color: tk.text, fontSize: 14 }}>No saved session to compare with yet.</Text>
                <Text style={{ color: tk.text2, fontSize: 13, lineHeight: 19 }}>
                  Play a stream, tap Save this session, then change what you are testing (an encoder setting, a CDN, another stream) and play again. Or pick A and paste or open a session you exported.
                </Text>
              </View>
            )
          ) : (
            <>
              <Text style={{ color: tk.text2, fontSize: 13, paddingTop: 18, paddingBottom: 8 }}>
                {a.id === b.id ? 'A and B are the same session.' : `B is better on ${better} and worse on ${worse} of ${rows.filter((r) => r.verdict).length} measures.`}
              </Text>
              <View style={[styles.head, { borderBottomColor: tk.line }]}>
                <Text style={[styles.cLabel, { color: tk.text3 }]}> </Text>
                <Text style={[styles.cVal, { color: tk.text3 }]}>A</Text>
                <Text style={[styles.cVal, { color: tk.text3 }]}>B</Text>
                <Text style={[styles.cVal, { color: tk.text3 }]}>B − A</Text>
              </View>
              {rows.map((r) => (
                <View key={r.m.key} style={[styles.row, { borderBottomColor: tk.lineSoft }]}>
                  <Text style={[styles.cLabel, { color: tk.text2 }]}>
                    {r.m.label}
                    {r.m.key === 'throughput' && (a.throughputEstimated || b.throughputEstimated) ? ' (est.)' : ''}
                  </Text>
                  <Text style={[styles.cVal, styles.num, { color: tk.text }]}>{r.a === null ? '–' : r.m.fmt(r.a)}</Text>
                  <Text style={[styles.cVal, styles.num, { color: tk.text }]}>{r.b === null ? '–' : r.m.fmt(r.b)}</Text>
                  <Text style={[styles.cVal, styles.num, { color: r.verdict === 'worse' ? tk.bad : r.verdict === 'same' || r.verdict === null ? tk.text3 : tk.text }]}>
                    {r.delta === null ? '–' : r.verdict === 'same' ? 'same' : `${r.m.fmtDelta(r.delta)}${r.verdict ? ` ${r.verdict}` : ''}`}
                  </Text>
                </View>
              ))}
              <Text style={{ color: tk.text3, fontSize: 12, paddingTop: 10, lineHeight: 17 }}>
                Red marks where B is worse. Request timings (segment load, first byte) exist only where the player reports requests; on older Android builds throughput is estimated from buffer growth. Compare sessions of similar length for fair stall and frame numbers.
              </Text>
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function Side({ tk, label, role, s, onChange, open }: { tk: Tokens; label: string; role: string; s: SessionSummary | null; onChange: () => void; open: boolean }) {
  return (
    <Pressable onPress={onChange} accessibilityRole="button" accessibilityLabel={`Choose session ${label}`} accessibilityState={{ expanded: open }} style={[styles.side, { borderBottomColor: tk.line }]}>
      <Text style={{ color: tk.text, fontFamily: fonts.monoMedium, fontSize: 14, width: 22 }}>{label}</Text>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: tk.text, fontSize: 14 }} numberOfLines={1}>{s ? s.name : 'Pick a session'}</Text>
        <Text style={{ color: tk.text3, fontSize: 12, fontFamily: mono }} numberOfLines={1}>
          {s ? [role, s.platform, s.appVersion ? `v${s.appVersion}` : null, `${s.watchedSec.toFixed(0)} s watched`].filter(Boolean).join(' · ') : role}
        </Text>
      </View>
      <Text style={{ color: tk.text2, fontSize: 13 }}>{open ? 'Close' : 'Change'}</Text>
    </Pressable>
  );
}

function Picker({ tk, live, saved, current, onPick, onImport }: { tk: Tokens; live: SessionSummary; saved: SessionSummary[]; current: string | null; onPick: (id: string) => void; onImport: (text: string) => void }) {
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const item = (s: SessionSummary, sub: string, removable: boolean) => (
    <View key={s.id} style={[styles.pick, { borderBottomColor: tk.lineSoft, backgroundColor: s.id === current ? tk.surface : 'transparent' }]}>
      <Pressable onPress={() => onPick(s.id)} accessibilityRole="button" style={{ flex: 1, minWidth: 0, paddingVertical: 8 }}>
        <Text style={{ color: tk.text, fontSize: 13 }} numberOfLines={1}>{s.name}</Text>
        <Text style={{ color: tk.text3, fontSize: 11, fontFamily: mono }} numberOfLines={1}>{sub}</Text>
      </Pressable>
      {removable && (
        <Pressable onPress={() => removeSummary(s.id)} accessibilityRole="button" accessibilityLabel={`Delete ${s.name}`} hitSlop={8} style={{ paddingHorizontal: 6 }}>
          <Text style={{ color: tk.text3, fontSize: 12 }}>Delete</Text>
        </Pressable>
      )}
    </View>
  );
  return (
    <View style={{ paddingLeft: 22, paddingBottom: 8 }}>
      {item(live, 'playing now · updates live', false)}
      {saved.map((s) => item(s, [when(s.recordedAt), s.platform, s.engine].filter(Boolean).join(' · '), true))}
      <View style={{ flexDirection: 'row', gap: 14, paddingTop: 10 }}>
        <Pressable onPress={() => setPasting(!pasting)} accessibilityRole="button" hitSlop={8}>
          <Text style={{ color: tk.text2, fontSize: 13 }}>Paste exported session</Text>
        </Pressable>
        {Platform.OS === 'web' && (
          <Pressable onPress={async () => { const t = await pickFile(); if (t) onImport(t); }} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: tk.text2, fontSize: 13 }}>Open exported file</Text>
          </Pressable>
        )}
      </View>
      {pasting && (
        <View style={{ paddingTop: 8 }}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Paste the JSON from Export JSON"
            placeholderTextColor={tk.text3}
            accessibilityLabel="Exported session JSON"
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            style={[styles.paste, { borderColor: tk.line, backgroundColor: tk.surface, color: tk.text }]}
          />
          <Pressable onPress={() => text.trim() && onImport(text)} accessibilityRole="button" style={[styles.primary, { backgroundColor: tk.invertBg }]}>
            <Text style={{ color: tk.invertText, fontWeight: '500', fontSize: 13 }}>Use this session</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, borderBottomWidth: 1 },
  icon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  secondary: { height: 30, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, justifyContent: 'center' },
  primary: { alignSelf: 'flex-start', height: 32, paddingHorizontal: 14, borderRadius: 6, justifyContent: 'center', marginTop: 8 },
  side: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: 1 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, borderBottomWidth: 1 },
  paste: { ...inputReset, minHeight: 120, borderWidth: 1, borderRadius: 6, padding: 8, fontFamily: mono, fontSize: 11, lineHeight: 15, textAlignVertical: 'top' },
  head: { flexDirection: 'row', paddingBottom: 6, borderBottomWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 34, paddingVertical: 6, borderBottomWidth: 1 },
  cLabel: { width: '31%', fontSize: 12.5, paddingRight: 6 },
  cVal: { width: '23%', fontSize: 12.5, paddingRight: 6 },
  num: { fontFamily: mono, fontSize: 12 },
});
