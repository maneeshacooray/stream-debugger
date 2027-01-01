import React, { memo, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { fmtDrift, latencyLevel, latencyStats } from '@/features/latency/stats';
import { ManifestInspector } from '@/features/manifest/ManifestInspector';
import { summarizeGops } from '@/features/session/keyframes';
import { useSession } from '@/features/session/store';
import { VARIANT_MEDIA_LABEL, variantMedia } from '@/features/session/manifest';
import type { Session, Variant } from '@/features/session/types';

import { fmtClock, fmtMbps, fonts, inputReset, mono, type Tokens } from './tokens';
import { Text } from './Text';

// DevTools Media panel layout: Properties / Events / Manifest. Events is the
// old Logs tab, now fed by the session recorder. Manifest is the inspector in
// features/manifest: quality levels, the playing one, and its segments.

export type PanelTab = 'properties' | 'events' | 'manifest';

function variantBadge(v: Variant): string {
  const m = variantMedia(v.codecs, !!v.height, v.audioGroup);
  return m === 'audio-only' || m === 'video-only' ? ` · ${VARIANT_MEDIA_LABEL[m]}` : '';
}

/** Counts of audio-only and video-only variants, when there are any. */
function ladderNote(variants: Variant[]): string | null {
  let audio = 0;
  let video = 0;
  for (const v of variants) {
    const m = variantMedia(v.codecs, !!v.height, v.audioGroup);
    if (m === 'audio-only') audio++;
    else if (m === 'video-only') video++;
  }
  if (!audio && !video) return null;
  return [audio ? `${audio} audio only` : null, video ? `${video} video only (no audio group)` : null].filter(Boolean).join(' · ');
}

export function propertyRows(s: Session): { k: string; v: string; bad?: boolean }[] {
  const p = s.props;
  const current = s.samples[s.samples.length - 1];
  const v = current?.variant != null ? s.variants[current.variant] : undefined;
  const stalled = s.stalls.reduce((sum, x) => sum + ((x.end ?? s.samples[s.samples.length - 1]?.t ?? x.start) - x.start), 0);
  const lastSegs = s.segments.slice(-5).filter((x) => x.loadMs > 0);
  const tput = lastSegs.length ? lastSegs.reduce((a, x) => a + (x.bytes * 8) / (x.loadMs / 1000), 0) / lastSegs.length : null;
  // No per-request timing (older Android builds, or before the first segment
  // lands): average the buffer-growth estimate over the last 10 s.
  const recentEst = s.samples.slice(-20).filter((x) => x.estThroughput);
  const est = recentEst.length ? recentEst.reduce((a, x) => a + (x.estThroughput as number), 0) / recentEst.length : null;
  const gops = s.frames.length ? summarizeGops(s.frames) : null;
  const longGops = gops ? gops.gaps.filter((g) => g.long).length : 0;
  return [
    { k: 'Engine', v: p.engine || '–' },
    { k: 'Video', v: [p.videoCodec, p.width && p.height ? `${p.width}×${p.height}` : null, p.frameRate ? `${p.frameRate} fps` : null].filter(Boolean).join(' · ') || '–' },
    { k: 'Audio', v: p.audioCodec ?? '–' },
    { k: 'Variant', v: v ? `${v.index + 1} of ${s.variants.length} · ${fmtMbps(v.bandwidth)}${variantBadge(v)}` : fmtMbps(p.bitrate) },
    ...(ladderNote(s.variants) ? [{ k: 'Ladder', v: ladderNote(s.variants) as string }] : []),
    { k: 'Throughput', v: tput ? `${fmtMbps(tput)} · last ${lastSegs.length} segments` : est ? `${fmtMbps(est)} · estimated from buffer growth` : '–' },
    { k: 'Forward buffer', v: current ? `${current.buffer.toFixed(1)} s` : '–' },
    { k: 'Position', v: current ? `${fmtClock(current.mediaTime, true)}${p.duration ? ` / ${fmtClock(p.duration, true)}` : p.isLive ? ' · live' : ''}` : '–' },
    { k: 'Startup', v: p.startupMs != null ? `${p.startupMs} ms` : '–' },
    ...(gops?.median != null ? [{ k: 'Keyframe interval', v: `${gops.median.toFixed(2)} s${longGops ? ` · ${longGops} long gaps` : ''}`, bad: longGops > 0 }] : []),
    { k: 'Dropped frames', v: p.totalFrames != null ? `${p.droppedFrames ?? 0} / ${p.totalFrames.toLocaleString()}` : '–', bad: !!p.droppedFrames },
    { k: 'Stalls', v: s.stalls.length ? `${s.stalls.length} · ${stalled.toFixed(2)} s total` : '0', bad: s.stalls.length > 0 },
    ...latencyRows(s),
    ...(s.markers.length ? [{ k: 'Ad markers', v: `${s.markers.length} · ${s.markers.filter((m) => m.kind === 'scte35-out' || m.kind === 'cue-out' || m.kind === 'interstitial').length} breaks` }] : []),
    // CMCD is a web-only setting; elsewhere the row would only say it's off.
    ...(p.cmcd || Platform.OS === 'web' ? [{ k: 'CMCD', v: p.cmcd ? 'on · keys per request in the requests table' : 'off · turn on in settings' }] : []),
  ];
}

/** Live latency now, against the target, and over the whole session. */
function latencyRows(s: Session): { k: string; v: string; bad?: boolean }[] {
  const current = s.samples[s.samples.length - 1];
  if (current?.latency == null) return [];
  const target = s.props.latencyTarget ?? null;
  const st = latencyStats(s.samples, target);
  const now = [
    `${current.latency.toFixed(1)} s behind live edge`,
    target ? `target ${target.toFixed(1)} s${s.props.latencyTargetSource ? ` (${s.props.latencyTargetSource})` : ''}` : null,
    st ? fmtDrift(st.driftPerMin) : null,
  ];
  const rows = [{ k: 'Live latency', v: now.filter(Boolean).join(' · '), bad: latencyLevel(current.latency, target) === 'bad' }];
  if (st) {
    const over = st.overTarget !== null ? ` · ${Math.round(st.overTarget * 100)}% past target` : '';
    rows.push({ k: 'Latency range', v: `min ${st.min.toFixed(1)} · avg ${st.avg.toFixed(1)} · p95 ${st.p95.toFixed(1)} · max ${st.max.toFixed(1)} s${over}`, bad: false });
  }
  return rows;
}

export const PropertiesTable = memo(function PropertiesTable({ tk }: { tk: Tokens }) {
  const session = useSession((s) => s);
  const rows = useMemo(() => propertyRows(session), [session]);
  return (
    <View>
      {rows.map((r) => (
        <View key={r.k} style={[styles.kv, { borderBottomColor: tk.lineSoft }]}>
          <Text style={{ width: '42%', color: tk.text3, fontSize: 12.5 }}>{r.k}</Text>
          <Text style={{ flex: 1, color: r.bad ? tk.bad : tk.text, fontFamily: mono, fontSize: 12.5 }}>{r.v}</Text>
        </View>
      ))}
    </View>
  );
});

export const EventList = memo(function EventList({ tk, limit }: { tk: Tokens; limit?: number }) {
  const events = useSession((s) => s.events);
  const [q, setQ] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let list = events;
    if (errorsOnly) list = list.filter((e) => e.level !== 'info');
    if (needle) list = list.filter((e) => e.message.toLowerCase().includes(needle) || e.kind.includes(needle));
    return list.slice(-(limit ?? 300)).reverse();
  }, [events, q, errorsOnly, limit]);
  const problems = events.filter((e) => e.level !== 'info').length;

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 6 }}>
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Filter"
          placeholderTextColor={tk.text3}
          accessibilityLabel="Filter events"
          style={{ ...inputReset, flex: 1, height: 30, lineHeight: 16, fontFamily: fonts.sans, borderWidth: 1, borderColor: tk.line, borderRadius: 6, paddingHorizontal: 8, color: tk.text, fontSize: 12.5, backgroundColor: tk.surface }}
        />
        <Pressable
          onPress={() => setErrorsOnly((v) => !v)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: errorsOnly }}
          accessibilityLabel="Show problems only"
          hitSlop={6}
          style={{ height: 30, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: errorsOnly ? tk.text2 : tk.line, backgroundColor: errorsOnly ? tk.raised : 'transparent', justifyContent: 'center' }}
        >
          <Text style={{ color: errorsOnly ? tk.text : tk.text2, fontSize: 12.5 }}>
            Problems only <Text style={{ fontFamily: mono, color: problems ? tk.bad : tk.text3 }}>{problems}</Text>
          </Text>
        </Pressable>
      </View>
      <ScrollView style={{ flex: 1 }} nestedScrollEnabled>
        {shown.map((e) => (
          <View key={e.id} style={{ flexDirection: 'row', gap: 10, paddingVertical: 3 }}>
            <Text style={{ fontFamily: mono, fontSize: 12, color: tk.text3, width: 64 }}>{fmtClock(e.t, true)}</Text>
            <Text style={{ fontFamily: mono, fontSize: 12, color: tk.text3, width: 60 }}>{e.kind}</Text>
            <Text style={{ fontFamily: mono, fontSize: 12, flex: 1, color: e.level === 'error' ? tk.bad : e.level === 'warn' ? tk.warn : tk.text }}>{e.message}</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
});

export const PropertiesPanel = memo(function PropertiesPanel({ tk, url }: { tk: Tokens; url: string }) {
  const [tab, setTab] = useState<PanelTab>('properties');
  const eventCount = useSession((s) => s.events.length);
  const problems = useSession((s) => s.events.filter((e) => e.level === 'error').length);

  const tabBtn = (id: PanelTab, label: string, count?: number, bad?: boolean) => (
    <Pressable
      key={id}
      onPress={() => setTab(id)}
      accessibilityRole="tab"
      accessibilityState={{ selected: tab === id }}
      style={[styles.tab, tab === id && { borderBottomColor: tk.text }]}
    >
      <Text style={{ fontSize: 13, color: tab === id ? tk.text : tk.text3 }}>
        {label}
        {count != null ? <Text style={{ fontFamily: mono, color: bad ? tk.bad : undefined }}> {count}</Text> : null}
      </Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1 }}>
      <View accessibilityRole="tablist" style={[styles.tabs, { borderBottomColor: tk.line }]}>
        {tabBtn('properties', 'Properties')}
        {tabBtn('events', 'Events', eventCount, problems > 0)}
        {tabBtn('manifest', 'Manifest')}
      </View>
      {tab === 'properties' && <PropertiesTable tk={tk} />}
      {tab === 'events' && <EventList tk={tk} />}
      {tab === 'manifest' && (
        <ScrollView style={{ flex: 1 }} nestedScrollEnabled>
          <ManifestInspector tk={tk} url={url} />
        </ScrollView>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 18, borderBottomWidth: 1, marginBottom: 6 },
  tab: { height: 34, justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  kv: { flexDirection: 'row', paddingVertical: 5, borderBottomWidth: 1 },
});
