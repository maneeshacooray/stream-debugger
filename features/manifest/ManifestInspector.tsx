import { Ionicons } from '@expo/vector-icons';
import React, { memo, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { useSession } from '@/features/session/store';
import type { SegmentLoad } from '@/features/session/types';
import { fmtClock, fmtMbps, mono, type Tokens } from '@/features/tracks/tokens';
import { Text } from '@/features/tracks/Text';

import { bareUrl, type ManifestLevel, type ManifestSegment, playingLevel, playingSegment } from './parse';
import { useLevelSegments, useManifest } from './useManifest';

// Manifest inspector: the stream's quality levels, which one is playing,
// and the selected level's segments with what the player has loaded.
// Works for HLS (master or media playlist) and DASH MPDs.

const SEGMENT_WINDOW = 40; // rows shown around the playhead before "Show all"
const RAW_LIMIT = 15000;

function fileName(url: string) {
  const clean = bareUrl(url);
  return clean.slice(clean.lastIndexOf('/') + 1) || clean;
}

function levelTitle(l: ManifestLevel): string {
  if (l.kind === 'video') return l.height ? `${l.height}p` : l.width ? `${l.width}w` : 'video';
  if (l.kind === 'audio') return l.label ?? l.group ?? 'audio';
  return l.label ?? l.group ?? l.kind;
}

function levelSub(l: ManifestLevel): string {
  return [l.width && l.height ? `${l.width}×${l.height}` : null, l.frameRate ? `${Math.round(l.frameRate * 100) / 100} fps` : null, l.codecs].filter(Boolean).join(' · ');
}

export const ManifestInspector = memo(function ManifestInspector({ tk, url }: { tk: Tokens; url: string }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // A new stream starts back on the playing level.
  useEffect(() => {
    setPicked(null);
    setShowAll(false);
  }, [url]);

  // What's playing, from the recorder: the session's current variant, or the
  // player's own bitrate and height when the variant isn't known.
  const variants = useSession((s) => s.variants);
  const last = useSession((s) => s.samples[s.samples.length - 1]);
  const props = useSession((s) => s.props);
  const loads = useSession((s) => s.segments);

  const manifest = useManifest(url);
  const info = manifest.info;
  const levels = useMemo(() => info?.levels ?? [], [info]);
  const cur = last?.variant != null ? variants[last.variant] : undefined;
  const playing = useMemo(
    () => playingLevel(levels, cur?.bandwidth ?? props.bitrate, cur?.height ?? props.height),
    [levels, cur?.bandwidth, cur?.height, props.bitrate, props.height],
  );
  const selected = levels.find((l) => l.id === picked) ?? playing ?? levels.find((l) => l.kind === 'video') ?? levels[0] ?? null;
  const following = !picked || picked === playing?.id;
  const lv = useLevelSegments(url, manifest, selected);
  const m = { ...manifest, ...lv };

  // Which session variant each request belongs to, as a manifest level id.
  const levelOfVariant = useMemo(() => {
    const map = new Map<number, string>();
    variants.forEach((v) => {
      const l = playingLevel(levels, v.bandwidth, v.height);
      if (l) map.set(v.index, l.id);
    });
    return map;
  }, [variants, levels]);

  const loadedBy = useMemo(() => {
    const byUrl = new Map<string, SegmentLoad>();
    const bySn = new Map<string, SegmentLoad>();
    for (const s of loads) {
      byUrl.set(bareUrl(s.url), s);
      if (s.variant != null) bySn.set(`${levelOfVariant.get(s.variant) ?? ''}|${s.sn}`, s);
    }
    return { byUrl, bySn };
  }, [loads, levelOfVariant]);

  const segs = m.media?.segments ?? [];
  const isPlayingList = info?.kind === 'media' || (!!selected && selected.id === playing?.id);
  const here = isPlayingList && last ? playingSegment(segs, { mediaTime: last.mediaTime, liveTs: last.liveTs, latency: last.latency }, !!m.media?.live) : null;

  const shown = useMemo(() => {
    if (showAll || segs.length <= SEGMENT_WINDOW) return { from: 0, rows: segs };
    // Live: the newest end. VOD: around the playhead, else the start.
    const anchor = here ? here.index : m.media?.live ? segs.length - 1 : 0;
    const from = Math.max(0, Math.min(segs.length - SEGMENT_WINDOW, anchor - Math.floor(SEGMENT_WINDOW / 3)));
    return { from, rows: segs.slice(from, from + SEGMENT_WINDOW) };
  }, [segs, here, showAll, m.media?.live]);

  if (!url) return <Text style={{ color: tk.text3, fontSize: 13, paddingVertical: 8 }}>Load a stream to inspect its manifest.</Text>;

  const header = info
    ? [info.format === 'dash' ? 'DASH' : info.format === 'hls' ? 'HLS' : 'Unknown', info.kind === 'mpd' ? null : info.kind, info.live || m.media?.live ? 'live' : info.kind === 'master' && !m.media ? null : 'VOD', info.version && info.format === 'hls' ? `v${info.version}` : null].filter(Boolean).join(' · ')
    : 'Manifest';

  const video = levels.filter((l) => l.kind === 'video');
  const audio = levels.filter((l) => l.kind === 'audio');
  const text = levels.filter((l) => l.kind === 'text' || l.kind === 'other');
  const maxBw = Math.max(1, ...video.map((l) => l.bandwidth));
  const warnings = [...(info?.warnings ?? []), ...(info?.kind === 'media' ? [] : (m.media?.warnings ?? []))];

  const summary: { k: string; v: string }[] = [];
  if (info) {
    if (video.length) summary.push({ k: 'Video levels', v: `${video.length} · ${fmtMbps(video[video.length - 1]?.bandwidth)} – ${fmtMbps(video[0]?.bandwidth)}` });
    if (audio.length) summary.push({ k: 'Audio', v: `${audio.length} rendition${audio.length > 1 ? 's' : ''}` });
    if (text.length) summary.push({ k: 'Text', v: `${text.length} track${text.length > 1 ? 's' : ''}` });
    const td = info.targetDuration ?? m.media?.targetDuration;
    if (td) summary.push({ k: info.format === 'dash' ? 'Max segment' : 'Target duration', v: `${td} s` });
    const total = info.duration ?? (m.media && !m.media.live ? m.media.total : null);
    if (total) summary.push({ k: 'Duration', v: fmtClock(total, true) });
    if (m.media?.live && segs.length) summary.push({ k: 'Live window', v: `${m.media.total.toFixed(1)} s · ${segs.length} segments` });
    summary.push(...info.notes);
  }

  return (
    <View>
      <View style={styles.head}>
        <Text style={{ flex: 1, color: tk.text2, fontFamily: mono, fontSize: 12 }} numberOfLines={1}>
          {header}
        </Text>
        {m.loading && <ActivityIndicator size="small" color={tk.text3} />}
        <Pressable
          onPress={() => setRaw((v) => !v)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: raw }}
          accessibilityLabel="Show raw manifest"
          hitSlop={6}
          style={[styles.toggle, { borderColor: raw ? tk.text2 : tk.line, backgroundColor: raw ? tk.raised : 'transparent' }]}
        >
          <Text style={{ color: raw ? tk.text : tk.text2, fontSize: 12.5 }}>Raw</Text>
        </Pressable>
        <Pressable onPress={m.refresh} accessibilityRole="button" accessibilityLabel="Reload manifest" hitSlop={6} style={styles.icon}>
          <Ionicons name="refresh" size={15} color={tk.text2} />
        </Pressable>
      </View>

      {m.error && <Text style={{ color: tk.bad, fontFamily: mono, fontSize: 12, paddingVertical: 6 }}>Manifest: {m.error}</Text>}
      {warnings.map((w) => (
        <Text key={w} style={{ color: tk.warn, fontSize: 12.5, paddingVertical: 2 }}>
          {w}
        </Text>
      ))}

      {raw ? (
        <RawView tk={tk} title={m.mediaRaw != null ? 'Level playlist' : 'Manifest'} url={m.mediaRaw != null ? (m.mediaUrl ?? url) : url} text={m.mediaRaw ?? m.raw} />
      ) : (
        <>
          {summary.map((r) => (
            <View key={r.k} style={[styles.kv, { borderBottomColor: tk.lineSoft }]}>
              <Text style={{ width: '42%', color: tk.text3, fontSize: 12.5 }}>{r.k}</Text>
              <Text style={{ flex: 1, color: tk.text, fontFamily: mono, fontSize: 12.5 }}>{r.v}</Text>
            </View>
          ))}

          {video.length > 0 && <Label tk={tk} text="Quality levels" />}
          {video.map((l) => (
            <LevelRow key={l.id} tk={tk} level={l} on={selected?.id === l.id} playing={playing?.id === l.id} share={l.bandwidth / maxBw} onPress={() => setPicked(l.id === playing?.id ? null : l.id)} />
          ))}
          {audio.length > 0 && <Label tk={tk} text="Audio" />}
          {audio.map((l) => (
            <LevelRow key={l.id} tk={tk} level={l} on={selected?.id === l.id} playing={false} onPress={() => setPicked(l.id)} />
          ))}
          {text.length > 0 && <Label tk={tk} text="Subtitles and other" />}
          {text.map((l) => (
            <LevelRow key={l.id} tk={tk} level={l} on={selected?.id === l.id} playing={false} onPress={() => setPicked(l.id)} />
          ))}

          {(selected || info?.kind === 'media') && (
            <View style={{ marginTop: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', paddingBottom: 4 }}>
                <Text style={{ color: tk.text, fontWeight: '500', fontSize: 13 }}>
                  Segments{selected && info?.kind !== 'media' ? ` · ${levelTitle(selected)}` : ''}
                </Text>
                {m.media && (
                  <Text style={{ color: tk.text3, fontFamily: mono, fontSize: 12 }}>
                    {segs.length} · #{segs[0]?.sn ?? 0}–{segs[segs.length - 1]?.sn ?? 0}
                    {m.media.live ? ' · refreshing' : ''}
                  </Text>
                )}
                {!following && playing && (
                  <Pressable onPress={() => setPicked(null)} accessibilityRole="button" hitSlop={6}>
                    <Text style={{ color: tk.select, fontSize: 12.5 }}>Go to playing ({levelTitle(playing)})</Text>
                  </Pressable>
                )}
              </View>
              {m.mediaError && <Text style={{ color: m.media ? tk.warn : tk.text3, fontSize: 12.5, paddingVertical: 4 }}>{m.mediaError}</Text>}
              {!m.media && !m.mediaError && <Text style={{ color: tk.text3, fontSize: 12.5, paddingVertical: 4 }}>Loading…</Text>}
              {m.media && segs.length > 0 && (
                <SegmentTable
                  tk={tk}
                  rows={shown.rows}
                  offset={shown.from}
                  here={here}
                  target={m.media.targetDuration}
                  levelId={selected?.id ?? ''}
                  loadedBy={loadedBy}
                />
              )}
              {segs.length > SEGMENT_WINDOW && (
                <Pressable onPress={() => setShowAll((v) => !v)} accessibilityRole="button" hitSlop={6} style={{ paddingVertical: 8 }}>
                  <Text style={{ color: tk.text2, fontSize: 12.5 }}>{showAll ? 'Show fewer' : `Show all ${segs.length}`}</Text>
                </Pressable>
              )}
              {isPlayingList && here && !here.exact && (
                <Text style={{ color: tk.text3, fontSize: 12, paddingTop: 4 }}>No program date-time in this playlist, so the playing segment is estimated from the live latency.</Text>
              )}
            </View>
          )}
        </>
      )}
    </View>
  );
});

function Label({ tk, text }: { tk: Tokens; text: string }) {
  return <Text style={{ color: tk.text3, fontSize: 12, paddingTop: 12, paddingBottom: 4 }}>{text}</Text>;
}

function LevelRow({ tk, level, on, playing, share, onPress }: { tk: Tokens; level: ManifestLevel; on: boolean; playing: boolean; share?: number; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={`${levelTitle(level)} ${fmtMbps(level.bandwidth)}${playing ? ', playing' : ''}`}
      style={({ pressed }) => [styles.level, { borderBottomColor: tk.lineSoft, backgroundColor: on ? tk.surface : pressed ? tk.raised : 'transparent' }]}
    >
      <View style={[styles.mark, { backgroundColor: playing ? tk.select : 'transparent' }]} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <Text style={{ color: tk.text, fontFamily: mono, fontSize: 12.5, minWidth: 52 }}>{levelTitle(level)}</Text>
          <Text style={{ color: tk.text2, fontFamily: mono, fontSize: 12.5 }}>{level.bandwidth ? fmtMbps(level.bandwidth) : '–'}</Text>
          {playing && <Text style={{ color: tk.select, fontSize: 12 }}>playing</Text>}
        </View>
        {!!levelSub(level) && (
          <Text style={{ color: tk.text3, fontFamily: mono, fontSize: 11 }} numberOfLines={1}>
            {levelSub(level)}
          </Text>
        )}
      </View>
      {share != null && (
        // Bitrate relative to the top rung, so the ladder's spacing shows at a glance.
        <View style={[styles.bw, { backgroundColor: tk.barSoft }]}>
          <View style={{ width: `${Math.max(4, share * 100)}%`, height: '100%', backgroundColor: playing ? tk.select : tk.bar }} />
        </View>
      )}
    </Pressable>
  );
}

const COLS = [
  { key: 'sn', label: '#', w: 0.9 },
  { key: 'start', label: 'Start', w: 1.1 },
  { key: 'dur', label: 'Dur', w: 0.8 },
  { key: 'load', label: 'Loaded', w: 1.1 },
  { key: 'file', label: 'File', w: 2.6 },
] as const;

function SegmentTable({
  tk,
  rows,
  offset,
  here,
  target,
  levelId,
  loadedBy,
}: {
  tk: Tokens;
  rows: ManifestSegment[];
  offset: number;
  here: { index: number; exact: boolean } | null;
  target: number | null;
  levelId: string;
  loadedBy: { byUrl: Map<string, SegmentLoad>; bySn: Map<string, SegmentLoad> };
}) {
  return (
    <ScrollView horizontal contentContainerStyle={{ minWidth: '100%' }}>
      <View style={{ flex: 1, minWidth: 420 }}>
        <View style={[styles.row, { borderBottomColor: tk.line }]}>
          {COLS.map((c) => (
            <Text key={c.key} style={[styles.cell, { flex: c.w, color: tk.text3 }]}>
              {c.label}
            </Text>
          ))}
        </View>
        {rows.map((s, i) => {
          const idx = offset + i;
          const isHere = here?.index === idx;
          // Byte-range segments share one URL, so those match on sequence number only.
          const load = (s.byterange ? undefined : loadedBy.byUrl.get(bareUrl(s.uri))) ?? loadedBy.bySn.get(`${levelId}|${s.sn}`);
          const slow = !!load && s.duration > 0 && load.loadMs > s.duration * 1000;
          const long = target != null && Math.round(s.duration) > target;
          const flags = [s.discontinuity ? 'disc' : null, s.gap ? 'gap' : null, s.byterange ? `@${s.byterange}` : null].filter(Boolean).join(' ');
          return (
            <View
              key={`${s.sn}-${idx}`}
              style={[styles.row, { borderBottomColor: tk.lineSoft, backgroundColor: isHere ? tk.selectFill : 'transparent', borderLeftWidth: 2, borderLeftColor: isHere ? tk.select : 'transparent' }]}
              accessibilityLabel={isHere ? `Segment ${s.sn}, playing now` : undefined}
            >
              <Text style={[styles.cell, { flex: COLS[0].w, color: isHere ? tk.select : tk.text }]}>{s.sn}</Text>
              <Text style={[styles.cell, { flex: COLS[1].w, color: tk.text2 }]}>{fmtClock(s.start, true)}</Text>
              <Text style={[styles.cell, { flex: COLS[2].w, color: long ? tk.warn : tk.text2 }]}>{s.duration.toFixed(s.duration % 1 ? 2 : 0)}</Text>
              <Text style={[styles.cell, { flex: COLS[3].w, color: slow ? tk.bad : load ? tk.text : tk.text3 }]}>{load ? `${Math.round(load.loadMs)} ms` : '–'}</Text>
              <Text style={[styles.cell, { flex: COLS[4].w, color: tk.text2 }]} numberOfLines={1}>
                {flags ? <Text style={{ color: tk.warn, fontFamily: mono }}>{flags} </Text> : null}
                {fileName(s.uri)}
              </Text>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}

function RawView({ tk, title, url, text }: { tk: Tokens; title: string; url: string; text: string }) {
  const cut = text.length > RAW_LIMIT;
  return (
    <View style={{ paddingTop: 6 }}>
      <Text style={{ color: tk.text3, fontSize: 12, paddingBottom: 4 }} numberOfLines={1}>
        {title} · <Text style={{ fontFamily: mono }}>{fileName(url)}</Text>
      </Text>
      <ScrollView horizontal nestedScrollEnabled>
        <Text selectable style={{ color: tk.text, fontFamily: mono, fontSize: 11.5, lineHeight: 17 }}>
          {cut ? `${text.slice(0, RAW_LIMIT)}\n\n… ${Math.round(text.length / 1024)} KB, cut at ${RAW_LIMIT / 1000}k characters` : text || '–'}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 6 },
  toggle: { height: 26, paddingHorizontal: 9, borderRadius: 6, borderWidth: 1, justifyContent: 'center' },
  icon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  kv: { flexDirection: 'row', paddingVertical: 5, borderBottomWidth: 1 },
  level: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingRight: 6, borderBottomWidth: 1 },
  mark: { width: 2, alignSelf: 'stretch', borderRadius: 1 },
  bw: { width: 56, height: 4, borderRadius: 2, overflow: 'hidden' },
  row: { flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 1 },
  cell: { fontFamily: mono, fontSize: 12, paddingRight: 8 },
});
