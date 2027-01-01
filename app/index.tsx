import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, BackHandler, Keyboard, Modal, Platform, Pressable, ScrollView, StatusBar, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type StreamConfig, useStreamConfig } from '@/config/streams';
import { usePauseWhenUnfocused } from '@/hooks/usePauseWhenUnfocused';
import { useStreamVideoPlayer } from '@/hooks/useStreamVideoPlayer';
import { useResponsive } from '@/hooks/useResponsive';
import { hasSession, type ExportKind } from '@/features/report/export';
import { shareSession } from '@/features/report/share';
import { useSession } from '@/features/session/store';
import { useSessionRecorder } from '@/features/session/useSessionRecorder';
import { ManifestInspector } from '@/features/manifest/ManifestInspector';
import { PlayerPane } from '@/features/tracks/PlayerPane';
import { EventList, PropertiesPanel, PropertiesTable } from '@/features/tracks/PropertiesPanel';
import { SelectionTable } from '@/features/tracks/SelectionTable';
import { type Range, Timeline, type Zoom } from '@/features/tracks/Timeline';
import { inputReset, mono, type Tokens, useTokens } from '@/features/tracks/tokens';
import { Text } from '@/features/tracks/Text';

// Tracks screen: DevTools-style properties next to the player, a
// Perfetto-style timeline under it, and the requests in the selected range.
// Multi-view lives at /multiview; a tile there opens /?url=…&id=….

type PhoneTab = 'overview' | 'timeline' | 'requests' | 'events' | 'manifest';

function host(url: string) {
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return m ? m[1] : url;
}

function notify(title: string, message: string) {
  if (Platform.OS === 'web') window.alert(`${title}\n\n${message}`);
  else Alert.alert(title, message);
}

// Share report: one HTML file with the numbers, timeline and logs that opens
// in any browser. Export JSON: the raw session, for scripts and Compare.
async function exportSession(kind: ExportKind) {
  if (!hasSession()) return notify('Nothing to export yet', 'Play a stream for a few seconds first.');
  const r = await shareSession(kind);
  if (r.error) notify('Could not export the session', r.error);
}
const shareReport = () => exportSession('report');
const exportJson = () => exportSession('json');

export default function TracksScreen() {
  const tk = useTokens();
  const insets = useSafeAreaInsets();
  const { isLargeScreen } = useResponsive();
  const { streams, isLoading, getDefaultStream, recordUsage } = useStreamConfig();

  const [url, setUrl] = useState('');
  const [streamId, setStreamId] = useState<string | null>(null);
  const [immersive, setImmersive] = useState(false);
  const [zoom, setZoom] = useState<Zoom>(120);
  const [selection, setSelection] = useState<Range | null>(null);
  const [phoneTab, setPhoneTab] = useState<PhoneTab>('overview');
  const params = useLocalSearchParams<{ url?: string; id?: string }>();

  // Opened from a multi-view tile.
  useEffect(() => {
    if (params.url) {
      setSelection(null);
      setUrl(params.url);
      setStreamId(params.id ?? null);
    }
  }, [params.url, params.id]);

  useEffect(() => {
    if (!isLoading && !url && !params.url) {
      const d = getDefaultStream();
      if (d) {
        setUrl(d.url);
        setStreamId(d.id);
      }
    }
  }, [isLoading, url, getDefaultStream, params.url]);

  const player = useStreamVideoPlayer(url || null);
  useSessionRecorder(player, url);
  // Pause behind Settings, Compare and Multi-view; resume on return.
  usePauseWhenUnfocused(url ? player : null);

  const load = useCallback(
    (next: string, id?: string) => {
      const u = next.trim();
      if (!u) return;
      Keyboard.dismiss();
      setSelection(null);
      setUrl(u);
      setStreamId(id ?? null);
      if (id) recordUsage(id);
    },
    [recordUsage],
  );
  const pick = useCallback((s: StreamConfig) => load(s.url, s.id), [load]);
  const toggleImmersive = useCallback(() => setImmersive((v) => !v), []);

  // Android back leaves fullscreen first.
  useEffect(() => {
    if (!immersive) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setImmersive(false);
      return true;
    });
    return () => sub.remove();
  }, [immersive]);

  const current = streams.find((s) => s.id === streamId);

  // Fullscreen hides everything around the player instead of rendering a
  // separate tree. The PlayerPane keeps its place in the tree, so the video
  // view isn't unmounted and rebuilt: rebuilding it restarted hls.js on web
  // and re-bound the native player to a new view, which sometimes left the
  // expanded video black until it was toggled again.
  const im = immersive;
  const rootStyle = [styles.root, { backgroundColor: im ? '#000' : tk.bg, paddingTop: im ? 0 : insets.top }];
  const statusBar = <StatusBar hidden={im} barStyle={tk.isDark ? 'light-content' : 'dark-content'} />;
  const header = <Toolbar tk={tk} url={url} onLoad={load} compact={!isLargeScreen} />;
  const playerPane = <PlayerPane tk={tk} player={url ? player : null} immersive={im} onToggleImmersive={toggleImmersive} />;

  if (isLargeScreen) {
    return (
      <View style={rootStyle}>
        {statusBar}
        {!im && header}
        <View style={{ flex: 1, flexDirection: 'row' }}>
          {!im && <StreamList tk={tk} streams={streams} currentId={streamId} onPick={pick} />}
          <ScrollView style={{ flex: 1 }} scrollEnabled={!im} contentContainerStyle={im ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }}>
            <View style={im ? { flex: 1 } : [styles.split, { borderBottomColor: tk.line }]}>
              <View style={im ? { flex: 1 } : { flex: 1.4, padding: 12, minWidth: 0 }}>{playerPane}</View>
              {!im && (
                <View style={{ flex: 1, minWidth: 300, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, borderLeftWidth: 1, borderLeftColor: tk.line, maxHeight: 520 }}>
                  <PropertiesPanel tk={tk} url={url} />
                </View>
              )}
            </View>
            {!im && (
              <View style={{ borderBottomWidth: 1, borderBottomColor: tk.line }}>
                <Timeline tk={tk} zoom={zoom} onZoom={setZoom} selection={selection} onSelect={setSelection} />
              </View>
            )}
            {!im && <SelectionTable tk={tk} range={selection} />}
          </ScrollView>
        </View>
      </View>
    );
  }

  // Phone: player on top, five tabs under it.
  return (
    <View style={rootStyle}>
      {statusBar}
      {!im && (
      <View style={[styles.phoneHead, { borderBottomColor: tk.line }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: tk.text, fontWeight: '500', fontSize: 15 }} numberOfLines={1}>
            {current?.name ?? 'Custom stream'}
          </Text>
          <Text style={{ color: tk.text3, fontFamily: mono, fontSize: 11 }} numberOfLines={1}>
            {url.replace(/^https?:\/\//, '')}
          </Text>
        </View>
        <MoreMenu tk={tk} top={insets.top + 48} />
        <IconBtn tk={tk} icon="options-outline" label="Settings" onPress={() => router.push('/settings')} />
      </View>
      )}
      {!im && header}
      {!im && (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 12, paddingVertical: 8 }}>
        {streams.map((s) => (
          <Pressable key={s.id} onPress={() => pick(s)} accessibilityRole="button" style={[styles.chip, { borderColor: tk.line, backgroundColor: s.id === streamId ? tk.raised : 'transparent' }]}>
            <Text style={{ color: s.id === streamId ? tk.text : tk.text2, fontSize: 13 }}>{s.name}</Text>
          </Pressable>
        ))}
      </ScrollView>
      )}
      {playerPane}
      {!im && (
      <View accessibilityRole="tablist" style={[styles.phoneTabs, { borderBottomColor: tk.line }]}>
        {(['overview', 'timeline', 'requests', 'events', 'manifest'] as PhoneTab[]).map((t) => (
          <Pressable key={t} onPress={() => setPhoneTab(t)} accessibilityRole="tab" accessibilityState={{ selected: phoneTab === t }} style={[styles.phoneTab, phoneTab === t && { borderBottomColor: tk.text }]}>
            <Text style={{ color: phoneTab === t ? tk.text : tk.text3, fontSize: 14 }}>{t[0].toUpperCase() + t.slice(1)}</Text>
          </Pressable>
        ))}
      </View>
      )}
      {!im && (
      <View style={{ flex: 1, paddingBottom: insets.bottom }}>
        {phoneTab === 'overview' && (
          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6 }}>
            <PropertiesTable tk={tk} />
            <LatestProblem tk={tk} />
          </ScrollView>
        )}
        {phoneTab === 'timeline' && (
          <ScrollView>
            <Timeline tk={tk} zoom={zoom} onZoom={setZoom} selection={selection} onSelect={setSelection} compact />
            <SelectionTable tk={tk} range={selection} />
          </ScrollView>
        )}
        {phoneTab === 'requests' && (
          <ScrollView>
            <SelectionTable tk={tk} range={null} />
          </ScrollView>
        )}
        {phoneTab === 'events' && (
          <View style={{ flex: 1, padding: 12 }}>
            <EventList tk={tk} />
          </View>
        )}
        {phoneTab === 'manifest' && (
          <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 16 }}>
            <ManifestInspector tk={tk} url={url} />
          </ScrollView>
        )}
      </View>
      )}
    </View>
  );
}

function Toolbar({ tk, url, onLoad, compact }: { tk: Tokens; url: string; onLoad: (u: string) => void; compact: boolean }) {
  const [draft, setDraft] = useState(url);
  useEffect(() => setDraft(url), [url]);
  return (
    <View style={[styles.toolbar, { borderBottomColor: tk.line }]}>
      {!compact && <Text style={{ color: tk.text, fontWeight: '500', fontSize: 13, paddingRight: 6 }}>stream-debugger</Text>}
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={() => onLoad(draft)}
        placeholder="https://…/master.m3u8"
        placeholderTextColor={tk.text3}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        accessibilityLabel="Stream URL"
        style={[styles.url, { borderColor: tk.line, backgroundColor: tk.surface, color: tk.text }]}
      />
      <Pressable onPress={() => onLoad(draft)} accessibilityRole="button" style={[styles.primary, { backgroundColor: tk.invertBg }]}>
        <Text style={{ color: tk.invertText, fontWeight: '500', fontSize: 13 }}>Load</Text>
      </Pressable>
      {!compact && (
        <>
          <Pressable onPress={() => router.push('/compare')} accessibilityRole="button" style={[styles.secondary, { borderColor: tk.line }]}>
            <Text style={{ color: tk.text, fontSize: 13 }}>Compare</Text>
          </Pressable>
          <Pressable onPress={() => router.push('/multiview')} accessibilityRole="button" style={[styles.secondary, { borderColor: tk.line }]}>
            <Text style={{ color: tk.text, fontSize: 13 }}>Multi-view</Text>
          </Pressable>
          <IconBtn tk={tk} icon="share-outline" label="Share report" onPress={shareReport} />
          <IconBtn tk={tk} icon="code-download-outline" label="Export JSON" onPress={exportJson} />
          <IconBtn tk={tk} icon="options-outline" label="Settings" onPress={() => router.push('/settings')} />
        </>
      )}
    </View>
  );
}

function IconBtn({ tk, icon, label, onPress }: { tk: Tokens; icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={styles.icon} hitSlop={6}>
      <Ionicons name={icon} size={18} color={tk.text2} />
    </Pressable>
  );
}

// Phone header: the less used tools live behind one button instead of a
// row of icons.
function MoreMenu({ tk, top }: { tk: Tokens; top: number }) {
  const [open, setOpen] = useState(false);
  const item = (icon: keyof typeof Ionicons.glyphMap, label: string, onPress: () => void) => (
    <Pressable
      key={label}
      onPress={() => {
        setOpen(false);
        onPress();
      }}
      accessibilityRole="menuitem"
      style={({ pressed }) => [styles.menuItem, pressed && { backgroundColor: tk.raised }]}
    >
      <Ionicons name={icon} size={16} color={tk.text2} />
      <Text style={{ color: tk.text, fontSize: 14 }}>{label}</Text>
    </Pressable>
  );
  return (
    <>
      <IconBtn tk={tk} icon="ellipsis-horizontal" label="More" onPress={() => setOpen(true)} />
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} accessibilityLabel="Close menu" />
        <View accessibilityRole="menu" style={[styles.menu, { top, backgroundColor: tk.surface, borderColor: tk.line }]}>
          {item('git-compare-outline', 'Compare sessions', () => router.push('/compare'))}
          {item('grid-outline', 'Multi-view', () => router.push('/multiview'))}
          {item('share-outline', 'Share report', shareReport)}
          {item('code-download-outline', 'Export JSON', exportJson)}
        </View>
      </Modal>
    </>
  );
}

function StreamList({ tk, streams, currentId, onPick }: { tk: Tokens; streams: StreamConfig[]; currentId: string | null; onPick: (s: StreamConfig) => void }) {
  return (
    <ScrollView style={[styles.nav, { borderRightColor: tk.line }]} contentContainerStyle={{ padding: 8, gap: 2 }}>
      <Text style={{ color: tk.text3, fontSize: 12, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}>Streams</Text>
      {streams.map((s) => {
        const on = s.id === currentId;
        return (
          <Pressable key={s.id} onPress={() => onPick(s)} accessibilityRole="button" accessibilityState={{ selected: on }} style={[styles.navItem, on && { backgroundColor: tk.raised }]}>
            <Text style={{ color: on ? tk.text : tk.text2, fontSize: 13 }} numberOfLines={1}>{s.name}</Text>
            <Text style={{ color: tk.text3, fontSize: 11, fontFamily: mono }} numberOfLines={1}>{host(s.url)}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function LatestProblem({ tk }: { tk: Tokens }) {
  const ev = useSession((s) => {
    for (let i = s.events.length - 1; i >= 0; i--) if (s.events[i].level !== 'info') return s.events[i];
    return null;
  });
  if (!ev) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: tk.lineSoft, paddingVertical: 10, marginTop: 6 }}>
      <Text style={{ color: tk.text3, fontSize: 12, paddingBottom: 4 }}>Latest problem</Text>
      <Text style={{ fontFamily: mono, fontSize: 12, color: ev.level === 'error' ? tk.bad : tk.warn }}>{ev.message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  toolbar: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderBottomWidth: 1 },
  url: { ...inputReset, flex: 1, minWidth: 0, height: 32, borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, fontFamily: mono, fontSize: 12, lineHeight: 16 },
  primary: { height: 30, paddingHorizontal: 12, borderRadius: 6, justifyContent: 'center' },
  secondary: { height: 30, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, justifyContent: 'center' },
  icon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  nav: { width: 208, flexGrow: 0, borderRightWidth: 1 },
  navItem: { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 5 },
  split: { flexDirection: 'row', flexWrap: 'wrap', borderBottomWidth: 1 },
  phoneHead: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 16, paddingRight: 6, borderBottomWidth: 1 },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, borderWidth: 1 },
  phoneTabs: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingHorizontal: 14, borderBottomWidth: 1 },
  menu: { position: 'absolute', right: 8, minWidth: 200, paddingVertical: 4, borderRadius: 8, borderWidth: 1 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 42, paddingHorizontal: 12 },
  phoneTab: { height: 44, justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
});
