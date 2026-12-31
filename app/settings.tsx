import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, Share, StatusBar, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StreamVideoView } from '@/components/StreamVideoView';
import { MAX_MULTI_VIEW_STREAMS, type StreamConfig, useStreamConfig } from '@/config/streams';
import { ABOUT } from '@/constants/about';
import { Body, describe, UpdateActions } from '@/features/updates/UpdatePanel';
import { checkForUpdate, installedVersion, openInstallSettings, setAutoCheck, updatesSupported, useUpdater } from '@/features/updates/store';
import { useStreamVideoPlayer } from '@/hooks/useStreamVideoPlayer';
import { Text } from '@/features/tracks/Text';
import { fonts, inputReset, mono, type Tokens, useTokens } from '@/features/tracks/tokens';

// Settings in the Tracks style: one column, plain section headings,
// hairline rows, text buttons. No cards, badges or floating buttons.

function host(url: string) {
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return m ? m[1] : url;
}

function confirm(title: string, message: string, action: string, onYes: () => void) {
  if (Platform.OS === 'web') {
    if (window.confirm(`${title}\n\n${message}`)) onYes();
    return;
  }
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: action, style: 'destructive', onPress: onYes },
  ]);
}

function notify(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

export default function Settings() {
  const tk = useTokens();
  const insets = useSafeAreaInsets();
  const cfg = useStreamConfig();
  const { streams, settings } = cfg;
  const [editing, setEditing] = useState<StreamConfig | 'new' | null>(null);
  const [importing, setImporting] = useState(false);

  if (editing) {
    return (
      <Screen tk={tk} insets={insets} title={editing === 'new' ? 'Add stream' : 'Edit stream'} onBack={() => setEditing(null)}>
        <StreamEditor
          tk={tk}
          stream={editing === 'new' ? undefined : editing}
          onCancel={() => setEditing(null)}
          onSave={async (name, url, isLive, isFavorite) => {
            if (editing === 'new') await cfg.addStream(name, url, isLive, isFavorite);
            else await cfg.updateStream(editing.id, { name, url, isLive, isFavorite });
            setEditing(null);
          }}
          onDelete={
            editing === 'new'
              ? undefined
              : () =>
                  confirm('Delete stream', `Delete “${editing.name}”?`, 'Delete', async () => {
                    await cfg.deleteStream(editing.id);
                    setEditing(null);
                  })
          }
        />
      </Screen>
    );
  }

  const mvIds = settings.multiViewStreamIds ?? [];
  const mvLimit = settings.maxMultiViewStreams || MAX_MULTI_VIEW_STREAMS;
  const toggleMv = (id: string) => {
    if (mvIds.includes(id)) cfg.setMultiViewStreams(mvIds.filter((x) => x !== id));
    else if (mvIds.length >= mvLimit) notify('Multi-view is full', `You can pick up to ${mvLimit} streams.`);
    else cfg.setMultiViewStreams([...mvIds, id]);
  };

  return (
    <Screen tk={tk} insets={insets} title="Settings" onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
      <Section tk={tk} title="Streams" count={streams.length} action={{ label: 'Add stream', onPress: () => setEditing('new') }}>
        {streams.length === 0 && <Muted tk={tk}>No streams yet.</Muted>}
        {streams.map((s) => {
          const isDefault = settings.defaultStreamId === s.id;
          return (
            <Row key={s.id} tk={tk} onPress={() => setEditing(s)} label={`Edit ${s.name}`}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: tk.text, fontSize: 14 }} numberOfLines={1}>{s.name}</Text>
                <Text style={{ color: tk.text3, fontSize: 11, fontFamily: mono }} numberOfLines={1}>
                  {[host(s.url), s.isLive ? 'live' : 'vod', isDefault ? 'default' : null].filter(Boolean).join(' · ')}
                </Text>
              </View>
              {!isDefault && <TextBtn tk={tk} label="Make default" onPress={() => cfg.setDefaultStream(s.id)} />}
              <Pressable onPress={() => cfg.toggleFavorite(s.id)} accessibilityRole="checkbox" accessibilityState={{ checked: s.isFavorite }} accessibilityLabel="Quick access" hitSlop={8} style={styles.icon}>
                <Ionicons name={s.isFavorite ? 'star' : 'star-outline'} size={16} color={s.isFavorite ? tk.text : tk.text3} />
              </Pressable>
            </Row>
          );
        })}
      </Section>

      <Section tk={tk} title="Multi-view" count={`${mvIds.length} of ${mvLimit}`}>
        <View style={[styles.row, { borderBottomColor: tk.lineSoft }]}>
          <Text style={{ color: tk.text2, fontSize: 13, flex: 1 }}>Most streams at once</Text>
          <TextBtn tk={tk} label="−" onPress={() => mvLimit > 1 && cfg.setMaxMultiViewStreams(mvLimit - 1)} />
          <Text style={{ color: tk.text, fontFamily: mono, fontSize: 13, width: 24, textAlign: 'center' }}>{mvLimit}</Text>
          <TextBtn tk={tk} label="+" onPress={() => mvLimit < 16 && cfg.setMaxMultiViewStreams(mvLimit + 1)} />
        </View>
        {streams.map((s) => {
          const i = mvIds.indexOf(s.id);
          return (
            <Row key={s.id} tk={tk} onPress={() => toggleMv(s.id)} label={`${i >= 0 ? 'Remove' : 'Add'} ${s.name} ${i >= 0 ? 'from' : 'to'} multi-view`} role="checkbox" checked={i >= 0}>
              <Text style={{ fontFamily: mono, fontSize: 12, color: i >= 0 ? tk.text : tk.text3, width: 22 }}>{i >= 0 ? String(i + 1) : '–'}</Text>
              <Text style={{ color: i >= 0 ? tk.text : tk.text2, fontSize: 14, flex: 1 }} numberOfLines={1}>{s.name}</Text>
            </Row>
          );
        })}
      </Section>

      <Section tk={tk} title="Appearance">
        <View style={[styles.row, { borderBottomColor: tk.lineSoft, gap: 18 }]}>
          {(['system', 'light', 'dark'] as const).map((m) => {
            const on = (settings.themeMode ?? 'system') === m;
            return (
              <Pressable key={m} onPress={() => cfg.setThemeMode(m)} accessibilityRole="radio" accessibilityState={{ selected: on }} hitSlop={8}>
                <Text style={[{ fontSize: 14, color: on ? tk.text : tk.text2 }, on && { textDecorationLine: 'underline' }]}>{m[0].toUpperCase() + m.slice(1)}</Text>
              </Pressable>
            );
          })}
        </View>
      </Section>

      <Section tk={tk} title="Debugging">
        <Toggle tk={tk} label="Send CMCD with requests (web)" value={!!settings.cmcd} onChange={(v) => cfg.setCmcd(v)} />
        <Muted tk={tk}>Adds a CMCD query parameter to every playlist and segment request so you can inspect it per request. Some signed URLs reject extra parameters. Applies from the next stream you load.</Muted>
      </Section>

      <Section tk={tk} title="Data">
        <Row tk={tk} label="Export streams and settings" onPress={async () => {
          try {
            const data = await cfg.exportData();
            await Share.share({ message: data, title: 'Stream Debugger export' });
          } catch {
            notify('Export failed', 'The data could not be exported.');
          }
        }}>
          <Text style={{ color: tk.text, fontSize: 14 }}>Export streams and settings</Text>
        </Row>
        {importing ? (
          <ImportBox tk={tk} onCancel={() => setImporting(false)} onImport={async (json) => {
            const r = await cfg.importData(json);
            if (r.success) {
              setImporting(false);
              notify('Imported', 'Streams and settings were imported.');
            } else notify('Import failed', r.error ?? 'The data could not be imported.');
          }} />
        ) : (
          <Row tk={tk} label="Import from JSON" onPress={() => setImporting(true)}>
            <Text style={{ color: tk.text, fontSize: 14 }}>Import from JSON</Text>
          </Row>
        )}
        <Row tk={tk} label="Clear all data" onPress={() => confirm('Clear all data', 'This deletes every stream and setting. It cannot be undone.', 'Clear all', cfg.clearAllData)}>
          <Text style={{ color: tk.bad, fontSize: 14 }}>Clear all data</Text>
        </Row>
      </Section>

      {updatesSupported && <UpdatesSection tk={tk} />}

      <Section tk={tk} title="About">
        <View style={{ paddingVertical: 8, gap: 2 }}>
          <Text style={{ color: tk.text, fontSize: 14 }}>
            {Constants.expoConfig?.name ?? ABOUT.appName} <Text style={{ color: tk.text3, fontFamily: mono, fontSize: 12 }}>{Constants.expoConfig?.version ?? ABOUT.version}</Text>
          </Text>
          <Text style={{ color: tk.text2, fontSize: 13 }}>{ABOUT.developer}</Text>
          <Text style={{ color: tk.text3, fontSize: 13 }}>{ABOUT.description}</Text>
        </View>
      </Section>
    </Screen>
  );
}

function ago(ts: number) {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ts).toLocaleDateString();
}

function UpdatesSection({ tk }: { tk: Tokens }) {
  const { status, prefs } = useUpdater();
  const d = describe(status);
  const busy = status.kind === 'checking' || status.kind === 'downloading' || status.kind === 'installing';
  const idleLine =
    status.kind === 'checking'
      ? 'Checking GitHub releases'
      : status.kind === 'upToDate'
        ? `You have the latest version (${installedVersion}).`
        : null;
  const lastResult =
    prefs.lastResult === 'upToDate'
      ? 'up to date'
      : prefs.lastResult === 'available'
        ? `${prefs.lastLatest ?? 'a newer version'} available`
        : prefs.lastResult === 'error'
          ? "couldn't reach GitHub"
          : null;
  const lastLine = prefs.lastCheckAt ? `Last checked ${ago(prefs.lastCheckAt)}${lastResult ? `: ${lastResult}` : ''}` : 'Not checked yet';

  return (
    <Section tk={tk} title="Updates" count={installedVersion}>
      <View style={{ paddingVertical: 10, gap: 10 }}>
        {d ? <Body tk={tk} d={d} /> : idleLine ? <Text style={{ color: tk.text2, fontSize: 13 }}>{idleLine}</Text> : null}
        <Text style={{ color: tk.text3, fontSize: 12, fontFamily: mono }}>{`Installed ${installedVersion} · ${lastLine}`}</Text>
        <UpdateActions tk={tk} status={status} inline />
      </View>
      {!busy && status.kind !== 'available' && status.kind !== 'ready' && (
        <Row tk={tk} label="Check for updates" onPress={() => checkForUpdate({ manual: true })}>
          <Text style={{ color: tk.text, fontSize: 14 }}>Check for updates</Text>
        </Row>
      )}
      <Toggle tk={tk} label="Check for updates on launch" value={prefs.autoCheck} onChange={(v) => setAutoCheck(v)} />
      <Row tk={tk} label="Allow installs from this app" onPress={openInstallSettings}>
        <Text style={{ color: tk.text, fontSize: 14 }}>Allow installs from this app</Text>
      </Row>
      <Muted tk={tk}>{"Updates come from this app's GitHub releases. Android shows its own Install screen for every update, and the first time it asks you to allow installs from Stream Debugger."}</Muted>
    </Section>
  );
}

function Screen({ tk, insets, title, onBack, children }: { tk: Tokens; insets: { top: number; bottom: number }; title: string; onBack: () => void; children: React.ReactNode }) {
  return (
    <View style={{ flex: 1, backgroundColor: tk.bg, paddingTop: insets.top }}>
      <StatusBar barStyle={tk.isDark ? 'light-content' : 'dark-content'} />
      <View style={[styles.toolbar, { borderBottomColor: tk.line }]}>
        <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" style={styles.icon} hitSlop={6}>
          <Ionicons name="chevron-back" size={18} color={tk.text2} />
        </Pressable>
        <Text style={{ color: tk.text, fontWeight: '500', fontSize: 13 }}>{title}</Text>
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <View style={{ width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 16 }}>{children}</View>
      </ScrollView>
    </View>
  );
}

function Section({ tk, title, count, action, children }: { tk: Tokens; title: string; count?: number | string; action?: { label: string; onPress: () => void }; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 24 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: tk.line }}>
        <Text style={{ color: tk.text, fontWeight: '500', fontSize: 14 }}>{title}</Text>
        {count != null && <Text style={{ color: tk.text3, fontFamily: mono, fontSize: 12 }}>{count}</Text>}
        {action && (
          <View style={{ marginLeft: 'auto' }}>
            <TextBtn tk={tk} label={action.label} onPress={action.onPress} />
          </View>
        )}
      </View>
      {children}
    </View>
  );
}

function Row({ tk, onPress, label, role = 'button', checked, children }: { tk: Tokens; onPress: () => void; label: string; role?: 'button' | 'checkbox'; checked?: boolean; children: React.ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={role === 'checkbox' ? { checked } : undefined}
      style={({ pressed }) => [styles.row, { borderBottomColor: tk.lineSoft, backgroundColor: pressed ? tk.raised : 'transparent' }]}
    >
      {children}
    </Pressable>
  );
}

function TextBtn({ tk, label, onPress }: { tk: Tokens; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={8} style={{ paddingHorizontal: 6, minHeight: 28, justifyContent: 'center' }}>
      <Text style={{ color: tk.text2, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

function Muted({ tk, children }: { tk: Tokens; children: React.ReactNode }) {
  return <Text style={{ color: tk.text3, fontSize: 13, paddingVertical: 10 }}>{children}</Text>;
}

function Field({ tk, label, value, onChangeText, placeholder, monoFont, multiline }: { tk: Tokens; label: string; value: string; onChangeText: (v: string) => void; placeholder?: string; monoFont?: boolean; multiline?: boolean }) {
  return (
    <View style={{ marginTop: 14 }}>
      <Text style={{ color: tk.text2, fontSize: 12, paddingBottom: 4 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={tk.text3}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={multiline}
        style={[
          styles.input,
          { borderColor: tk.line, backgroundColor: tk.surface, color: tk.text, fontFamily: monoFont ? fonts.mono : fonts.sans },
          multiline && { height: undefined, minHeight: 140, textAlignVertical: 'top', paddingVertical: 8, lineHeight: 16 },
        ]}
      />
    </View>
  );
}

function Toggle({ tk, label, value, onChange }: { tk: Tokens; label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={[styles.row, { borderBottomColor: tk.lineSoft }]}>
      <Text style={{ color: tk.text, fontSize: 14, flex: 1 }}>{label}</Text>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ true: tk.select, false: tk.line }} thumbColor={tk.isDark ? tk.text : '#fff'} />
    </View>
  );
}

function StreamEditor({ tk, stream, onSave, onCancel, onDelete }: { tk: Tokens; stream?: StreamConfig; onSave: (name: string, url: string, isLive: boolean, isFavorite: boolean) => Promise<void>; onCancel: () => void; onDelete?: () => void }) {
  const [name, setName] = useState(stream?.name ?? '');
  const [url, setUrl] = useState(stream?.url ?? '');
  const [isLive, setIsLive] = useState(stream?.isLive ?? false);
  const [isFavorite, setIsFavorite] = useState(stream?.isFavorite ?? true);
  const [preview, setPreview] = useState(false);
  const [status, setStatus] = useState<'loading' | 'playing' | 'error'>('loading');
  const player = useStreamVideoPlayer(preview && url.trim() ? url.trim() : null);

  useEffect(() => setPreview(false), [url]);
  useEffect(() => {
    if (!player || !preview) return;
    setStatus('loading');
    player.muted = true;
    player.loop = true;
    const sub = player.addListener('statusChange', ({ status: st }: { status: string }) => {
      if (st === 'readyToPlay') setStatus('playing');
      else if (st === 'error') setStatus('error');
    });
    const t = setTimeout(() => {
      try {
        player.play();
      } catch {
        // reported through statusChange
      }
    }, 200);
    return () => {
      clearTimeout(t);
      sub?.remove();
      try {
        player.pause();
      } catch {
        // already released
      }
    };
  }, [player, preview]);

  const valid = name.trim() && /^https?:\/\//i.test(url.trim());
  const save = useCallback(() => {
    if (!name.trim()) return notify('Name needed', 'Give the stream a name.');
    if (!/^https?:\/\//i.test(url.trim())) return notify('Check the URL', 'The URL has to start with http:// or https://.');
    onSave(name.trim(), url.trim(), isLive, isFavorite);
  }, [name, url, isLive, isFavorite, onSave]);

  return (
    <View>
      <Field tk={tk} label="Name" value={name} onChangeText={setName} placeholder="Lab camera" />
      <Field tk={tk} label="URL" value={url} onChangeText={setUrl} placeholder="https://…/master.m3u8" monoFont />
      <View style={{ marginTop: 12 }}>
        <Toggle tk={tk} label="Live stream" value={isLive} onChange={setIsLive} />
        <Toggle tk={tk} label="Show in quick access" value={isFavorite} onChange={setIsFavorite} />
      </View>
      <View style={{ marginTop: 14 }}>
        {preview ? (
          <>
            <View style={{ width: '100%', aspectRatio: 16 / 9, backgroundColor: tk.video, borderRadius: 4, overflow: 'hidden' }}>
              {player ? <StreamVideoView style={StyleSheet.absoluteFill} player={player} contentFit="contain" nativeControls={false} /> : null}
            </View>
            <Text style={{ color: status === 'error' ? tk.bad : tk.text2, fontFamily: mono, fontSize: 12, paddingTop: 6 }}>
              {status === 'loading' ? 'Loading preview' : status === 'playing' ? 'Plays' : 'Could not play this URL'}
            </Text>
          </>
        ) : (
          <TextBtn tk={tk} label="Preview" onPress={() => (url.trim() ? setPreview(true) : notify('URL needed', 'Enter a URL to preview.'))} />
        )}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 20 }}>
        <Pressable onPress={save} accessibilityRole="button" accessibilityState={{ disabled: !valid }} style={[styles.primary, { backgroundColor: tk.invertBg, opacity: valid ? 1 : 0.5 }]}>
          <Text style={{ color: tk.invertText, fontWeight: '500', fontSize: 13 }}>Save</Text>
        </Pressable>
        <Pressable onPress={onCancel} accessibilityRole="button" style={[styles.secondary, { borderColor: tk.line }]}>
          <Text style={{ color: tk.text, fontSize: 13 }}>Cancel</Text>
        </Pressable>
        {onDelete && (
          <Pressable onPress={onDelete} accessibilityRole="button" style={{ marginLeft: 'auto', paddingHorizontal: 6 }} hitSlop={8}>
            <Text style={{ color: tk.bad, fontSize: 13 }}>Delete stream</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function ImportBox({ tk, onImport, onCancel }: { tk: Tokens; onImport: (json: string) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  return (
    <View style={{ paddingBottom: 12 }}>
      <Field tk={tk} label="Paste exported JSON" value={text} onChangeText={setText} monoFont multiline />
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
        <Pressable onPress={() => text.trim() && onImport(text)} accessibilityRole="button" style={[styles.primary, { backgroundColor: tk.invertBg }]}>
          <Text style={{ color: tk.invertText, fontWeight: '500', fontSize: 13 }}>Import</Text>
        </Pressable>
        <Pressable onPress={onCancel} accessibilityRole="button" style={[styles.secondary, { borderColor: tk.line }]}>
          <Text style={{ color: tk.text, fontSize: 13 }}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, borderBottomWidth: 1 },
  icon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  row: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: 1 },
  input: { ...inputReset, height: 38, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, fontSize: 14, lineHeight: 18 },
  primary: { height: 32, paddingHorizontal: 14, borderRadius: 6, justifyContent: 'center' },
  secondary: { height: 32, paddingHorizontal: 12, borderRadius: 6, borderWidth: 1, justifyContent: 'center' },
});
