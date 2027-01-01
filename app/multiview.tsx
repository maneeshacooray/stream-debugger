import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { memo, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StatusBar, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StreamVideoView } from '@/components/StreamVideoView';
import { type StreamConfig, useStreamConfig } from '@/config/streams';
import { useResponsive } from '@/hooks/useResponsive';
import { usePauseWhenUnfocused } from '@/hooks/usePauseWhenUnfocused';
import { useStreamVideoPlayer } from '@/hooks/useStreamVideoPlayer';
import { Text } from '@/features/tracks/Text';
import { mono, type Tokens, useTokens } from '@/features/tracks/tokens';

// Multi-view in the Tracks style: a plain grid of muted players, each with
// a one-line caption (name, host, state, startup time, resolution). Tap a
// tile to open that stream on the main screen with its full timeline.

type TileState = 'loading' | 'playing' | 'stalled' | 'error';

function host(url: string) {
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return m ? m[1] : url;
}

const Tile = memo(function Tile({ tk, stream, width }: { tk: Tokens; stream: StreamConfig; width: number }) {
  const player = useStreamVideoPlayer(stream.url || null);
  // Tiles keep playing under a stream opened from here otherwise.
  usePauseWhenUnfocused(stream.url ? player : null);
  const [state, setState] = useState<TileState>('loading');
  const [startupMs, setStartupMs] = useState<number | null>(null);
  const [res, setRes] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t0 = useRef(Date.now());

  useEffect(() => {
    if (!player) return;
    t0.current = Date.now();
    setState('loading');
    setStartupMs(null);
    setError(null);
    player.loop = false;
    player.muted = true;
    let ready = false;
    const subs = [
      player.addListener('statusChange', ({ status, error: err }: { status: string; error?: { message?: string } }) => {
        if (status === 'readyToPlay') {
          if (!ready) setStartupMs(Date.now() - t0.current);
          ready = true;
          setState('playing');
        } else if (status === 'loading' && ready) {
          setState('stalled');
        } else if (status === 'error') {
          setState('error');
          setError(err?.message ?? 'Player error');
        }
      }),
      player.addListener('videoTrackChange', ({ videoTrack }: { videoTrack: { size?: { width: number; height: number } } | null }) => {
        if (videoTrack?.size?.height) setRes(`${videoTrack.size.width}×${videoTrack.size.height}`);
      }),
    ];
    const timer = setTimeout(() => {
      try {
        player.play();
      } catch {
        // player not ready; statusChange reports the failure
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      subs.forEach((s) => s?.remove());
      try {
        player.pause();
      } catch {
        // already released
      }
    };
  }, [player]);

  const open = () => router.push({ pathname: '/', params: { url: stream.url, id: stream.id } });
  const label = state === 'loading' ? 'Loading' : state === 'playing' ? 'Playing' : state === 'stalled' ? 'Stalled' : 'Error';
  const bad = state === 'error' || state === 'stalled';

  return (
    <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`Open ${stream.name} in the timeline view`} style={{ width, padding: 6 }}>
      <View style={[styles.video, { backgroundColor: tk.video }]} pointerEvents="none">
        {player ? <StreamVideoView style={StyleSheet.absoluteFill} player={player} contentFit="contain" nativeControls={false} /> : null}
      </View>
      <View style={[styles.caption, { borderBottomColor: tk.lineSoft }]}>
        <Text style={{ color: tk.text, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>{stream.name}</Text>
        <Text style={{ color: bad ? tk.bad : tk.text2, fontSize: 12, fontFamily: mono, marginLeft: 'auto' }}>{label}</Text>
      </View>
      <View style={styles.meta}>
        <Text style={{ color: tk.text3, fontSize: 11, fontFamily: mono, flexShrink: 1 }} numberOfLines={1}>{error ?? host(stream.url)}</Text>
        <Text style={{ color: tk.text3, fontSize: 11, fontFamily: mono }}>
          {[res, startupMs != null ? `${startupMs} ms` : null].filter(Boolean).join(' · ')}
        </Text>
      </View>
    </Pressable>
  );
});

export default function MultiView() {
  const tk = useTokens();
  const insets = useSafeAreaInsets();
  const { width } = useResponsive();
  const { getMultiViewStreams, isLoading } = useStreamConfig();
  const [reloadKey, setReloadKey] = useState(0);
  const streams = isLoading ? [] : getMultiViewStreams();

  const cols = width >= 1280 ? 4 : width >= 900 ? 3 : width >= 560 ? 2 : 1;
  const tileW = Math.floor((width - 12) / cols);

  return (
    <View style={{ flex: 1, backgroundColor: tk.bg, paddingTop: insets.top }}>
      <StatusBar barStyle={tk.isDark ? 'light-content' : 'dark-content'} />
      <View style={[styles.toolbar, { borderBottomColor: tk.line }]}>
        <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} accessibilityRole="button" accessibilityLabel="Back" style={styles.icon} hitSlop={6}>
          <Ionicons name="chevron-back" size={18} color={tk.text2} />
        </Pressable>
        <Text style={{ color: tk.text, fontWeight: '500', fontSize: 13 }}>Multi-view</Text>
        <Text style={{ color: tk.text3, fontSize: 12, fontFamily: mono }}>{streams.length} streams</Text>
        <View style={{ flex: 1 }} />
        <Pressable onPress={() => setReloadKey((k) => k + 1)} accessibilityRole="button" style={[styles.secondary, { borderColor: tk.line }]}>
          <Text style={{ color: tk.text, fontSize: 13 }}>Reload all</Text>
        </Pressable>
        <Pressable onPress={() => router.push('/settings')} accessibilityRole="button" accessibilityLabel="Choose streams in settings" style={styles.icon} hitSlop={6}>
          <Ionicons name="options-outline" size={18} color={tk.text2} />
        </Pressable>
      </View>
      {streams.length === 0 && !isLoading ? (
        <View style={{ padding: 16, gap: 8 }}>
          <Text style={{ color: tk.text, fontSize: 14 }}>No streams picked for multi-view.</Text>
          <Text style={{ color: tk.text2, fontSize: 13 }}>Choose them under Multi-View Streams in settings.</Text>
        </View>
      ) : (
        <ScrollView key={reloadKey} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', padding: 6, paddingBottom: insets.bottom + 12 }}>
          {streams.map((s) => (
            <Tile key={s.id} tk={tk} stream={s} width={tileW} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: { height: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, borderBottomWidth: 1 },
  icon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  secondary: { height: 30, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, justifyContent: 'center' },
  video: { width: '100%', aspectRatio: 16 / 9, borderRadius: 4, overflow: 'hidden' },
  caption: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8, paddingBottom: 4, borderBottomWidth: 1 },
  meta: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingTop: 4 },
});
