import React, { createContext, memo, useContext, useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, Pressable, StyleSheet, View } from 'react-native';

import { summarizeGops, type GopSummary } from '@/features/session/keyframes';
import { latencyLevel } from '@/features/latency/stats';
import { useSession } from '@/features/session/store';
import { variantMedia } from '@/features/session/manifest';
import type { FrameDrop, Marker, NetworkChange, Sample, SegmentFrames, SegmentLoad, SessionEvent, Stall, Variant } from '@/features/session/types';
import { CapLine, NetworkMarks, wasThrottled } from '@/features/throttle/NetworkMarks';

import { fmtClock, mono, type Tokens } from './tokens';
import { Text } from './Text';

// Perfetto-style track view: one shared time axis, a label column on the
// left, and plain rectangles for every mark. Built from Views only, so it
// needs no chart or SVG dependency and renders the same on web and native.

export type Range = [number, number];
export type Zoom = 30 | 120 | 'all';

const LABEL_W_WIDE = 112;
const LABEL_W_COMPACT = 84;
// Label column width, narrower on phones so the plot gets the room.
const LabelW = createContext(LABEL_W_WIDE);

interface Props {
  tk: Tokens;
  zoom: Zoom;
  onZoom: (z: Zoom) => void;
  selection: Range | null;
  onSelect: (r: Range | null) => void;
  compact?: boolean;
}

function useWindow(zoom: Zoom, samples: Sample[]): Range {
  const end = samples.length ? samples[samples.length - 1].t : 0;
  if (zoom === 'all') return [0, Math.max(end, 10)];
  return [Math.max(0, end - zoom), Math.max(end, zoom)];
}

export const Timeline = memo(function Timeline({ tk, zoom, onZoom, selection, onSelect, compact }: Props) {
  const LABEL_W = compact ? LABEL_W_COMPACT : LABEL_W_WIDE;
  const samples = useSession((s) => s.samples);
  const segments = useSession((s) => s.segments);
  const stalls = useSession((s) => s.stalls);
  const variants = useSession((s) => s.variants);
  const markers = useSession((s) => s.markers);
  const network = useSession((s) => s.network);
  const throttled = wasThrottled(network);
  const frames = useSession((s) => s.frames);
  const drops = useSession((s) => s.drops);
  const engine = useSession((s) => s.props.engine);
  const framesReported = useSession((s) => s.props.totalFrames !== null);
  const gops = useMemo(() => summarizeGops(frames), [frames]);
  const mediaT = useMemo(() => mediaToSession(samples), [samples]);
  const dropTotal = drops.reduce((n, d) => n + d.count, 0);
  const latencyTarget = useSession((s) => s.props.latencyTarget ?? null);
  const problems = useSession((s) => s.events).filter((e) => e.level !== 'info' && e.kind === 'error');
  const hasLatency = samples.some((s) => s.latency !== null);
  const [width, setWidth] = useState(0);
  const [t0, t1] = useWindow(zoom, samples);
  const span = Math.max(1, t1 - t0);
  const x = (t: number) => ((t - t0) / span) * width;

  // Drag across the tracks to select a range; tap selects 10 s around the tap.
  const dragFrom = useRef<number | null>(null);
  const [drag, setDrag] = useState<Range | null>(null);
  const toT = (px: number) => t0 + (Math.max(0, Math.min(width, px)) / Math.max(1, width)) * span;
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 4,
        onPanResponderGrant: (e) => {
          dragFrom.current = toT(e.nativeEvent.locationX);
        },
        onPanResponderMove: (e) => {
          if (dragFrom.current === null) return;
          const a = dragFrom.current;
          const b = toT(e.nativeEvent.locationX);
          setDrag(a < b ? [a, b] : [b, a]);
        },
        onPanResponderRelease: (_e, g) => {
          const a = dragFrom.current;
          dragFrom.current = null;
          setDrag(null);
          if (a === null) return;
          if (Math.abs(g.dx) < 4) onSelect([a - 5, a + 5]);
          else {
            const b = a + (g.dx / Math.max(1, width)) * span;
            onSelect(a < b ? [a, b] : [b, a]);
          }
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t0, span, width, onSelect],
  );

  const shown = drag ?? selection;
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.max(0, e.nativeEvent.layout.width - LABEL_W));

  const zoomBtn = (z: Zoom, label: string) => (
    <Pressable key={label} onPress={() => onZoom(z)} accessibilityRole="button" accessibilityState={{ selected: zoom === z }} hitSlop={8}>
      <Text style={[{ fontSize: 13, color: zoom === z ? tk.text : tk.text2 }, zoom === z && { textDecorationLine: 'underline' }]}>{label}</Text>
    </Pressable>
  );

  return (
    <LabelW.Provider value={LABEL_W}>
    <View onLayout={onLayout}>
      <View style={[styles.toolbar, { borderBottomColor: tk.lineSoft }]}>
        <Text style={{ color: tk.text, fontWeight: '500', fontSize: 13 }}>Timeline</Text>
        {zoomBtn(30, '30 s')}
        {zoomBtn(120, '2 min')}
        {zoomBtn('all', 'All')}
        {selection && (
          <Pressable onPress={() => onSelect(null)} style={{ marginLeft: 'auto' }} accessibilityRole="button">
            <Text style={{ color: tk.text2, fontSize: 13 }}>Clear selection</Text>
          </Pressable>
        )}
      </View>

      <Ruler tk={tk} t0={t0} t1={t1} width={width} />

      <View style={{ position: 'relative' }}>
        <Track tk={tk} label="Variant" height={compact ? 22 : 28}>
          <VariantMarks tk={tk} samples={samples} variants={variants} x={x} t0={t0} t1={t1} />
        </Track>
        <Track tk={tk} label="Bitrate" sub={segments.length ? 'per segment' : 'estimated'} height={compact ? 44 : 56}>
          <BitrateMarks tk={tk} samples={samples} segments={segments} variants={variants} network={throttled ? network : undefined} x={x} t0={t0} t1={t1} h={compact ? 44 : 56} />
        </Track>
        {throttled && network && (
          <Track tk={tk} label="Network" sub="throttle" height={24}>
            <NetworkMarks tk={tk} changes={network} x={x} t0={t0} t1={t1} />
          </Track>
        )}
        <Track tk={tk} label="Buffer" sub="seconds ahead" height={compact ? 34 : 44}>
          <BufferMarks tk={tk} samples={samples} x={x} t0={t0} t1={t1} h={compact ? 34 : 44} width={width} />
        </Track>
        <Track tk={tk} label="Segments" height={24}>
          {segments.length === 0 ? (
            <Text style={{ color: tk.text3, fontSize: 11, paddingTop: 5 }}>No per-request timing on this platform; see Bitrate for an estimate</Text>
          ) : (
            <SegmentMarks tk={tk} segments={segments} x={x} t0={t0} t1={t1} />
          )}
        </Track>
        <Track tk={tk} label="Stalls" height={22}>
          <StallMarks tk={tk} stalls={stalls} x={x} t0={t0} t1={t1} now={t1} />
        </Track>
        <Track tk={tk} label="Keyframes" sub={gopLabel(gops)} height={22}>
          {frames.length === 0 ? (
            <Text style={{ color: tk.text3, fontSize: 11, paddingTop: 4 }}>
              {engine && !engine.startsWith('hls.js') ? 'Keyframes need the hls.js web player' : 'Waiting for video'}
            </Text>
          ) : (
            <KeyframeMarks tk={tk} frames={frames} gops={gops} mediaT={mediaT} x={x} t0={t0} t1={t1} />
          )}
        </Track>
        {(framesReported || drops.length > 0) && (
          <Track tk={tk} label="Dropped" sub={`${dropTotal.toLocaleString()} frames`} height={22}>
            <DropMarks tk={tk} drops={drops} x={x} t0={t0} t1={t1} h={22} />
          </Track>
        )}
        {problems.length > 0 && (
          <Track tk={tk} label="Errors" sub={`${problems.length} · tap Events`} height={22}>
            <ErrorMarks tk={tk} events={problems} x={x} t0={t0} t1={t1} />
          </Track>
        )}
        {hasLatency && (
          <Track tk={tk} label="Latency" sub={latencyTarget ? `target ${latencyTarget.toFixed(1)} s` : 's behind live'} height={compact ? 34 : 40}>
            <LatencyMarks tk={tk} samples={samples} target={latencyTarget} x={x} t0={t0} t1={t1} h={compact ? 34 : 40} />
          </Track>
        )}
        {markers.length > 0 && (
          <Track tk={tk} label="Ad breaks" sub={`${markers.length} markers`} height={26}>
            <AdMarks tk={tk} markers={markers} samples={samples} x={x} t0={t0} t1={t1} />
          </Track>
        )}

        {/* touch layer over the plot area */}
        <View {...pan.panHandlers} style={[StyleSheet.absoluteFill, { left: LABEL_W }]} />

        {shown && shown[1] > t0 && shown[0] < t1 && (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: LABEL_W + Math.max(0, x(shown[0])),
              width: Math.max(2, Math.min(width, x(shown[1])) - Math.max(0, x(shown[0]))),
              backgroundColor: tk.selectFill,
              borderLeftWidth: 1,
              borderRightWidth: 1,
              borderColor: tk.select,
              borderStyle: 'dashed',
            }}
          />
        )}
      </View>
    </View>
    </LabelW.Provider>
  );
});

function Track({ tk, label, sub, height, children }: { tk: Tokens; label: string; sub?: string; height: number; children: React.ReactNode }) {
  const LABEL_W = useContext(LabelW);
  return (
    <View style={[styles.track, { borderTopColor: tk.lineSoft, minHeight: height }]}>
      <View style={{ width: LABEL_W, paddingHorizontal: LABEL_W < LABEL_W_WIDE ? 8 : 12, paddingVertical: 5 }}>
        <Text style={{ color: tk.text2, fontSize: 13 }}>{label}</Text>
        {sub ? <Text style={{ color: tk.text3, fontSize: 11, fontFamily: mono }}>{sub}</Text> : null}
      </View>
      <View style={{ flex: 1, height, overflow: 'hidden' }}>{children}</View>
    </View>
  );
}

function Ruler({ tk, t0, t1, width }: { tk: Tokens; t0: number; t1: number; width: number }) {
  const LABEL_W = useContext(LabelW);
  const ticks = 6;
  return (
    <View style={{ flexDirection: 'row', height: 22 }}>
      <View style={{ width: LABEL_W }} />
      <View style={{ flex: 1, borderBottomWidth: 1, borderBottomColor: tk.line }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const left = (i / ticks) * width;
          return (
            <View key={i} style={{ position: 'absolute', left, bottom: 0, height: 22, borderLeftWidth: 1, borderLeftColor: tk.line, paddingLeft: 4 }}>
              {i < ticks && <Text style={{ fontFamily: mono, fontSize: 11, color: tk.text3 }}>{fmtClock(t0 + ((t1 - t0) * i) / ticks)}</Text>}
            </View>
          );
        })}
      </View>
    </View>
  );
}

type MarkProps = { tk: Tokens; x: (t: number) => number; t0: number; t1: number };

function rung(tk: Tokens, variant: number | null, count: number): string {
  if (variant === null || count <= 1) return tk.variant[1];
  const r = variant / (count - 1);
  return r < 0.34 ? tk.variant[0] : r < 0.67 ? tk.variant[1] : tk.variant[2];
}

function variantLabel(v: Variant): string | null {
  const m = variantMedia(v.codecs, !!v.height, v.audioGroup);
  if (m === 'audio-only') return 'audio only';
  if (!v.height) return null;
  return m === 'video-only' ? `${v.height}p · no audio` : `${v.height}p`;
}

function VariantMarks({ tk, samples, variants, x, t0, t1 }: MarkProps & { samples: Sample[]; variants: Variant[] }) {
  const runs: { a: number; b: number; v: number | null }[] = [];
  for (const s of samples) {
    if (s.t < t0 - 1) continue;
    const last = runs[runs.length - 1];
    if (last && last.v === s.variant) last.b = s.t;
    else {
      if (last) last.b = s.t;
      runs.push({ a: s.t, b: s.t, v: s.variant });
    }
  }
  return (
    <>
      {runs.map((r, i) => {
        const left = Math.max(0, x(r.a));
        const w = Math.max(1, x(Math.min(r.b, t1)) - left);
        const v = r.v !== null ? variants[r.v] : undefined;
        return (
          <View key={i} style={{ position: 'absolute', left, width: w, top: 5, bottom: 5, backgroundColor: rung(tk, r.v, variants.length), justifyContent: 'center' }}>
            {w > 40 && v ? <Text style={{ fontFamily: mono, fontSize: 10, color: tk.text, paddingLeft: 4 }}>{variantLabel(v)}</Text> : null}
          </View>
        );
      })}
    </>
  );
}

function BitrateMarks({ tk, samples, segments, variants, network, x, t0, t1, h }: MarkProps & { samples: Sample[]; segments: SegmentLoad[]; variants: Variant[]; network?: NetworkChange[]; h: number }) {
  const top = variants.reduce((m, v) => Math.max(m, v.bandwidth), 0);
  let maxT = 0;
  for (const s of segments) if (s.loadMs > 0) maxT = Math.max(maxT, (s.bytes * 8) / (s.loadMs / 1000));
  const estimated = segments.length === 0;
  if (estimated) for (const s of samples) if (s.estThroughput) maxT = Math.max(maxT, s.estThroughput);
  const scale = Math.max(top * 1.5, maxT, 1e6);
  const y = (bps: number) => h - 2 - (Math.min(bps, scale) / scale) * (h - 4);
  return (
    <>
      {segments.map((s, i) => {
        if (s.t + s.loadMs / 1000 < t0 || s.t > t1 || s.loadMs <= 0) return null;
        const tp = (s.bytes * 8) / (s.loadMs / 1000);
        const left = x(s.t);
        const slow = s.duration > 0 && s.loadMs > s.duration * 1000;
        return <View key={i} style={{ position: 'absolute', left, width: Math.max(2, x(s.t + s.loadMs / 1000) - left), top: y(tp), bottom: 0, backgroundColor: slow ? tk.bad : tk.barSoft }} />;
      })}
      {/* native: throughput estimated from buffer growth, one bar per sample */}
      {estimated &&
        samples.map((s, i) => {
          if (!s.estThroughput || s.t < t0 || s.t > t1) return null;
          const prev = samples[i - 1];
          const left = x(prev ? prev.t : s.t - 0.5);
          return <View key={`e${i}`} style={{ position: 'absolute', left, width: Math.max(2, x(s.t) - left), top: y(s.estThroughput), bottom: 0, backgroundColor: tk.barSoft }} />;
        })}
      {/* selected variant bitrate as a 1px step line */}
      {samples.map((s, i) => {
        const next = samples[i + 1];
        if (!s.bitrate || s.t > t1 || (next && next.t < t0)) return null;
        const left = Math.max(0, x(s.t));
        const right = next ? x(next.t) : x(t1);
        return <View key={i} style={{ position: 'absolute', left, width: Math.max(1, right - left), top: y(s.bitrate), height: 1.5, backgroundColor: tk.text }} />;
      })}
      {/* network throttle cap, when one was on */}
      {network && <CapLine tk={tk} changes={network} x={x} t0={t0} t1={t1} y={y} />}
    </>
  );
}

function BufferMarks({ tk, samples, x, t0, t1, h, width }: MarkProps & { samples: Sample[]; h: number; width: number }) {
  const max = Math.max(10, ...samples.map((s) => s.buffer));
  // One column per 3 px bucket, so a long session doesn't create thousands of Views.
  const buckets = new Map<number, number>();
  for (const s of samples) {
    if (s.t < t0 || s.t > t1) continue;
    const k = Math.floor(x(s.t) / 3);
    buckets.set(k, Math.min(buckets.get(k) ?? Infinity, s.buffer));
  }
  return (
    <>
      {[...buckets.entries()].map(([k, b]) => (
        <View key={k} style={{ position: 'absolute', left: k * 3, width: 3, bottom: 0, height: Math.max(1, (b / max) * (h - 4)), backgroundColor: b < 0.5 ? tk.bad : tk.bar }} />
      ))}
      <Text style={{ position: 'absolute', right: 4, top: 2, fontFamily: mono, fontSize: 10, color: tk.text3 }}>{Math.round(max)} s</Text>
    </>
  );
}

function SegmentMarks({ tk, segments, x, t0, t1 }: MarkProps & { segments: SegmentLoad[] }) {
  return (
    <>
      {segments.map((s, i) => {
        const end = s.t + s.loadMs / 1000;
        if (end < t0 || s.t > t1) return null;
        const left = x(s.t);
        const slow = s.duration > 0 && s.loadMs > s.duration * 1000;
        return <View key={i} style={{ position: 'absolute', left, width: Math.max(2, x(end) - left), top: 6, height: 12, backgroundColor: slow ? tk.bad : tk.bar }} />;
      })}
    </>
  );
}

function StallMarks({ tk, stalls, x, t0, t1, now }: MarkProps & { stalls: Stall[]; now: number }) {
  return (
    <>
      {stalls.map((s, i) => {
        const end = s.end ?? now;
        if (end < t0 || s.start > t1) return null;
        const left = x(s.start);
        return <View key={i} style={{ position: 'absolute', left, width: Math.max(3, x(end) - left), top: 5, height: 12, backgroundColor: tk.bad }} />;
      })}
    </>
  );
}

function ErrorMarks({ tk, events, x, t0, t1 }: MarkProps & { events: SessionEvent[] }) {
  return (
    <>
      {events.map((e) => {
        if (e.t < t0 || e.t > t1) return null;
        return <View key={e.id} style={{ position: 'absolute', left: x(e.t) - 1, width: 3, top: 4, bottom: 4, backgroundColor: e.level === 'error' ? tk.bad : tk.warn }} />;
      })}
    </>
  );
}

function LatencyMarks({ tk, samples, target, x, t0, t1, h }: MarkProps & { samples: Sample[]; target: number | null; h: number }) {
  let max = Math.max(4, (target ?? 0) * 1.5);
  for (const s of samples) if (s.latency !== null && s.t >= t0) max = Math.max(max, s.latency);
  const buckets = new Map<number, number>();
  for (const s of samples) {
    if (s.latency === null || s.t < t0 || s.t > t1) continue;
    const k = Math.floor(x(s.t) / 3);
    buckets.set(k, Math.max(buckets.get(k) ?? 0, s.latency));
  }
  const last = [...samples].reverse().find((s) => s.latency !== null);
  const y = (v: number) => (v / max) * (h - 4);
  // Neutral within reach of the target, amber past it, red far behind.
  const color = (v: number) => {
    const l = latencyLevel(v, target);
    return l === 'bad' ? tk.bad : l === 'warn' ? tk.warn : tk.bar;
  };
  return (
    <>
      {[...buckets.entries()].map(([k, v]) => (
        <View key={k} style={{ position: 'absolute', left: k * 3, width: 3, bottom: 0, height: Math.max(1, y(v)), backgroundColor: color(v) }} />
      ))}
      {target ? <View style={{ position: 'absolute', left: 0, right: 0, bottom: y(target), height: 1, backgroundColor: tk.text3, opacity: 0.6 }} /> : null}
      <Text style={{ position: 'absolute', right: 4, top: 2, fontFamily: mono, fontSize: 10, color: tk.text3 }}>
        {last?.latency != null ? `${last.latency.toFixed(1)} s now · ${Math.round(max)} s max` : ''}
      </Text>
    </>
  );
}

/**
 * Maps a media time to the session time it played (or will play) at, from
 * the sample nearest in media time. Built once per samples update.
 */
function mediaToSession(samples: Sample[]): (m: number) => number | null {
  if (samples.length === 0) return () => null;
  const byMedia = samples.map((s) => [s.mediaTime, s.t] as const).sort((a, b) => a[0] - b[0]);
  return (m) => {
    let lo = 0;
    let hi = byMedia.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byMedia[mid][0] < m) lo = mid + 1;
      else hi = mid;
    }
    const a = byMedia[lo];
    const b = byMedia[Math.max(0, lo - 1)];
    const best = Math.abs(b[0] - m) < Math.abs(a[0] - m) ? b : a;
    return best[1] + (m - best[0]);
  };
}

function gopLabel(g: GopSummary): string | undefined {
  if (g.median === null) return undefined;
  const long = g.gaps.filter((x) => x.long).length;
  return `GOP ${g.median.toFixed(1)} s${long ? ` · ${long} long` : ''}`;
}

const warnFill = (tk: Tokens) => (tk.isDark ? 'rgba(224,165,75,0.35)' : 'rgba(154,91,0,0.25)');

/**
 * Keyframes as thin ticks, long gaps between them shaded amber, and an amber
 * notch where a segment starts without a keyframe. A long gap is where a
 * quality switch or a seek has to wait, so it often sits right before a stall.
 */
function KeyframeMarks({ tk, frames, gops, mediaT, x, t0, t1 }: MarkProps & { frames: SegmentFrames[]; gops: GopSummary; mediaT: (m: number) => number | null }) {
  // One tick per 2 px, so a long session doesn't create thousands of Views.
  const ticks = new Set<number>();
  const notches = new Set<number>();
  for (const f of frames) {
    for (const k of f.keyframes) {
      const t = mediaT(k);
      if (t !== null && t >= t0 && t <= t1) ticks.add(Math.floor(x(t) / 2));
    }
    if (!f.independent) {
      const t = mediaT(f.start);
      if (t !== null && t >= t0 && t <= t1) notches.add(Math.floor(x(t) / 3));
    }
  }
  return (
    <>
      {gops.gaps.map((g, i) => {
        if (!g.long) return null;
        const a = mediaT(g.from);
        const b = mediaT(g.to);
        if (a === null || b === null || b < t0 || a > t1) return null;
        const left = Math.max(0, x(a));
        return <View key={`g${i}`} style={{ position: 'absolute', left, width: Math.max(3, Math.min(x(t1), x(b)) - left), top: 5, height: 12, backgroundColor: warnFill(tk) }} />;
      })}
      {[...ticks].map((k) => (
        <View key={`k${k}`} style={{ position: 'absolute', left: k * 2, width: 1.5, top: 4, height: 14, backgroundColor: tk.text2 }} />
      ))}
      {[...notches].map((k) => (
        <View key={`n${k}`} style={{ position: 'absolute', left: k * 3, width: 3, top: 2, height: 6, backgroundColor: tk.warn }} />
      ))}
    </>
  );
}

function DropMarks({ tk, drops, x, t0, t1, h }: MarkProps & { drops: FrameDrop[]; h: number }) {
  const buckets = new Map<number, number>();
  for (const d of drops) {
    if (d.t < t0 || d.t > t1) continue;
    const k = Math.floor(x(d.t) / 3);
    buckets.set(k, (buckets.get(k) ?? 0) + d.count);
  }
  if (buckets.size === 0) return null;
  const max = Math.max(...buckets.values());
  // Log scale: a burst of 60 stands out, but a single frame still shows.
  const height = (n: number) => Math.max(3, (Math.log2(n + 1) / Math.log2(max + 1)) * (h - 6));
  return (
    <>
      {[...buckets.entries()].map(([k, n]) => (
        <View key={k} style={{ position: 'absolute', left: k * 3, width: 3, bottom: 3, height: height(n), backgroundColor: tk.bad }} />
      ))}
    </>
  );
}

/**
 * Session time for a marker. Markers carry a media time and/or a program
 * date-time; place them relative to the nearest sample that has the same
 * clock, extrapolating for markers not reached yet.
 */
export function markerT(m: Marker, samples: Sample[]): number | null {
  if (samples.length === 0) return null;
  if (m.pdt !== null) {
    let best: Sample | null = null;
    for (const s of samples) if (s.liveTs !== null && (!best || Math.abs((s.liveTs as number) - m.pdt) < Math.abs((best.liveTs as number) - m.pdt))) best = s;
    if (best && best.liveTs !== null) return best.t + (m.pdt - best.liveTs) / 1000;
  }
  if (m.mediaTime !== null) {
    let best = samples[0];
    for (const s of samples) if (Math.abs(s.mediaTime - m.mediaTime) < Math.abs(best.mediaTime - m.mediaTime)) best = s;
    return best.t + (m.mediaTime - best.mediaTime);
  }
  return null;
}

function AdMarks({ tk, markers, samples, x, t0, t1 }: MarkProps & { markers: Marker[]; samples: Sample[] }) {
  return (
    <>
      {markers.map((m) => {
        const t = markerT(m, samples);
        if (t === null) return null;
        const end = t + (m.duration ?? 0);
        if (end < t0 || t > t1) return null;
        const left = x(t);
        const isEnd = m.kind === 'scte35-in' || m.kind === 'cue-in';
        const w = isEnd ? 2 : Math.max(3, x(end) - left);
        return (
          <View key={m.id} style={{ position: 'absolute', left, width: w, top: 5, height: 14, backgroundColor: isEnd ? tk.warn : tk.isDark ? 'rgba(224,165,75,0.35)' : 'rgba(154,91,0,0.25)', borderLeftWidth: isEnd ? 0 : 2, borderLeftColor: tk.warn, justifyContent: 'center' }}>
            {w > 60 ? <Text numberOfLines={1} style={{ fontFamily: mono, fontSize: 10, color: tk.text, paddingLeft: 4 }}>{m.kind === 'interstitial' ? 'interstitial' : 'ad'}{m.duration ? ` ${Math.round(m.duration)} s` : ''}</Text> : null}
          </View>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  toolbar: { height: 34, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, borderBottomWidth: 1 },
  track: { flexDirection: 'row', borderTopWidth: 1 },
});
