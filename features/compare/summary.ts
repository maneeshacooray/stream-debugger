import type { Session } from '@/features/session/types';

// One recorded session boiled down to the numbers worth comparing. Saved
// sessions keep only this, not the samples, so storage stays small.

export interface SessionSummary {
  id: string;
  name: string;
  url: string;
  recordedAt: number; // epoch ms, when the session started
  platform: string | null;
  engine: string | null;
  appVersion: string | null;
  watchedSec: number;
  startupMs: number | null;
  avgBitrate: number | null; // bits per second, time-weighted over samples
  topResolution: string | null;
  variantSwitches: number;
  throughput: number | null; // bits per second
  throughputEstimated: boolean;
  segmentLoadP50: number | null; // ms
  segmentLoadP95: number | null; // ms
  ttfbP50: number | null; // ms
  stalls: number;
  stallSec: number;
  rebufferPct: number | null; // stall time over watch time, percent
  avgBuffer: number | null; // seconds
  minBuffer: number | null; // seconds, after startup
  avgLatency: number | null; // seconds behind live
  droppedFrames: number | null;
  droppedPct: number | null;
  errors: number;
  warnings: number;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function hostOf(url: string) {
  const m = /^[a-z]+:\/\/([^/]+)/i.exec(url);
  return m ? m[1] : url;
}

type SessionLike = Pick<Session, 'url' | 'startedAt' | 'variants' | 'samples' | 'segments' | 'stalls' | 'events' | 'props'>;

export function summarize(s: SessionLike, meta: { name?: string; platform?: string | null; appVersion?: string | null; id?: string } = {}): SessionSummary {
  const samples = s.samples;
  const lastT = samples.length ? samples[samples.length - 1].t : 0;
  const watchedSec = Math.max(0, lastT);

  // Time-weighted bitrate: each sample counts for the time until the next.
  let bitrateSum = 0;
  let bitrateTime = 0;
  let switches = 0;
  let prevVariant: number | null = null;
  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i];
    const next = samples[i + 1];
    const dt = next ? Math.max(0, next.t - cur.t) : 0;
    if (cur.bitrate) {
      bitrateSum += cur.bitrate * dt;
      bitrateTime += dt;
    }
    if (cur.variant !== null) {
      if (prevVariant !== null && cur.variant !== prevVariant) switches++;
      prevVariant = cur.variant;
    }
  }
  const avgBitrate = bitrateTime > 0 ? bitrateSum / bitrateTime : mean(samples.filter((x) => x.bitrate).map((x) => x.bitrate as number));

  const played = new Set(samples.map((x) => x.variant).filter((v): v is number => v !== null));
  const top = [...played].map((i) => s.variants[i]).filter((v) => v && v.height).sort((a, b) => (b.height ?? 0) - (a.height ?? 0))[0];
  const topResolution = top ? `${top.width}×${top.height}` : s.props.width && s.props.height ? `${s.props.width}×${s.props.height}` : null;

  const timed = s.segments.filter((x) => x.loadMs > 0);
  const measured = timed.map((x) => (x.bytes * 8) / (x.loadMs / 1000));
  const estimated = samples.filter((x) => x.estThroughput).map((x) => x.estThroughput as number);
  const throughputEstimated = measured.length === 0 && estimated.length > 0;

  const stallSec = s.stalls.reduce((sum, x) => sum + Math.max(0, (x.end ?? lastT) - x.start), 0);

  // Buffer after playback started: skip the empty buffer while loading.
  const startIdx = samples.findIndex((x) => x.buffer > 0.5);
  const afterStart = startIdx >= 0 ? samples.slice(startIdx) : [];
  const buffers = afterStart.map((x) => x.buffer);
  const latencies = samples.filter((x) => x.latency !== null).map((x) => x.latency as number);

  const total = s.props.totalFrames;
  const dropped = s.props.droppedFrames;

  return {
    id: meta.id ?? `${s.startedAt}-${Math.random().toString(36).slice(2, 8)}`,
    name: meta.name ?? hostOf(s.url),
    url: s.url,
    recordedAt: s.startedAt,
    platform: meta.platform ?? null,
    engine: s.props.engine || null,
    appVersion: meta.appVersion ?? null,
    watchedSec,
    startupMs: s.props.startupMs,
    avgBitrate,
    topResolution,
    variantSwitches: switches,
    throughput: mean(measured) ?? mean(estimated),
    throughputEstimated,
    segmentLoadP50: percentile(timed.map((x) => x.loadMs), 50),
    segmentLoadP95: percentile(timed.map((x) => x.loadMs), 95),
    ttfbP50: percentile(s.segments.filter((x) => x.ttfbMs !== null).map((x) => x.ttfbMs as number), 50),
    stalls: s.stalls.length,
    stallSec,
    rebufferPct: watchedSec > 0 ? (stallSec / watchedSec) * 100 : null,
    avgBuffer: mean(buffers),
    minBuffer: buffers.length ? Math.min(...buffers) : null,
    avgLatency: mean(latencies),
    droppedFrames: total != null ? (dropped ?? 0) : null,
    droppedPct: total ? ((dropped ?? 0) / total) * 100 : null,
    errors: s.events.filter((e) => e.level === 'error').length,
    warnings: s.events.filter((e) => e.level === 'warn').length,
  };
}

/** Pull the session export out of a report file. Null when the text isn't a report. */
export function extractReportJson(text: string): string | null {
  const m = /<script type="application\/json" id="stream-debugger-session">([\s\S]*?)<\/script>/.exec(text);
  return m ? m[1] : null;
}

/**
 * Read a file written by Export session (JSON) or Share report (HTML). Returns its summary, or an error
 * that says what was wrong with it.
 */
export function parseSessionFile(text: string): { summary: SessionSummary } | { error: string } {
  // A session report (HTML) carries the same export inside it.
  const embedded = /^\s*</.test(text) ? extractReportJson(text) : null;
  if (/^\s*</.test(text) && embedded === null) return { error: 'This HTML file is not a Stream Debugger session report.' };
  let data: any;
  try {
    data = JSON.parse(embedded ?? text);
  } catch {
    return { error: 'This is not valid JSON.' };
  }
  if (!data || data.format !== 'stream-debugger-session') {
    return { error: 'This is not a Stream Debugger session export.' };
  }
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const session: SessionLike = {
    url: typeof data.url === 'string' ? data.url : '',
    startedAt: typeof data.startedAt === 'number' ? data.startedAt : Date.parse(data.exportedAt) || Date.now(),
    variants: list(data.variants),
    samples: list(data.samples),
    segments: list(data.segments),
    stalls: list(data.stalls),
    events: list(data.events),
    props: { engine: '', videoCodec: null, width: null, height: null, frameRate: null, audioCodec: null, bitrate: null, duration: null, isLive: false, startupMs: null, droppedFrames: null, totalFrames: null, cmcd: false, ...(data.props ?? {}) },
  };
  if (session.samples.length === 0) return { error: 'This session has no playback samples to compare.' };
  return {
    summary: summarize(session, {
      platform: typeof data.platform === 'string' ? data.platform : null,
      appVersion: typeof data.app?.version === 'string' ? data.app.version : null,
    }),
  };
}

// ---- comparison rows ----

export type Better = 'lower' | 'higher' | null;

export interface Metric {
  key: string;
  label: string;
  better: Better;
  get: (s: SessionSummary) => number | null;
  fmt: (v: number) => string;
  /** Format a difference (b − a). */
  fmtDelta: (d: number) => string;
  /** Differences smaller than this count as the same. */
  same: number;
}

const ms = (v: number) => `${Math.round(v)} ms`;
const sec = (v: number) => `${v.toFixed(1)} s`;
const mbps = (v: number) => `${(v / 1e6).toFixed(2)} Mbps`;
const pct = (v: number) => `${v.toFixed(2)} %`;
const count = (v: number) => String(Math.round(v));
const signed = (f: (v: number) => string) => (d: number) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${f(Math.abs(d))}`;

export const METRICS: Metric[] = [
  { key: 'startup', label: 'Startup', better: 'lower', get: (s) => s.startupMs, fmt: ms, fmtDelta: signed(ms), same: 20 },
  { key: 'bitrate', label: 'Average bitrate', better: 'higher', get: (s) => s.avgBitrate, fmt: mbps, fmtDelta: signed(mbps), same: 20e3 },
  { key: 'switches', label: 'Variant switches', better: 'lower', get: (s) => s.variantSwitches, fmt: count, fmtDelta: signed(count), same: 0.5 },
  { key: 'throughput', label: 'Throughput', better: 'higher', get: (s) => s.throughput, fmt: mbps, fmtDelta: signed(mbps), same: 50e3 },
  { key: 'loadP50', label: 'Segment load p50', better: 'lower', get: (s) => s.segmentLoadP50, fmt: ms, fmtDelta: signed(ms), same: 10 },
  { key: 'loadP95', label: 'Segment load p95', better: 'lower', get: (s) => s.segmentLoadP95, fmt: ms, fmtDelta: signed(ms), same: 10 },
  { key: 'ttfb', label: 'First byte p50', better: 'lower', get: (s) => s.ttfbP50, fmt: ms, fmtDelta: signed(ms), same: 5 },
  { key: 'stalls', label: 'Stalls', better: 'lower', get: (s) => s.stalls, fmt: count, fmtDelta: signed(count), same: 0.5 },
  { key: 'stallSec', label: 'Time stalled', better: 'lower', get: (s) => s.stallSec, fmt: sec, fmtDelta: signed(sec), same: 0.05 },
  { key: 'rebuffer', label: 'Rebuffer ratio', better: 'lower', get: (s) => s.rebufferPct, fmt: pct, fmtDelta: signed(pct), same: 0.005 },
  { key: 'avgBuffer', label: 'Average buffer', better: 'higher', get: (s) => s.avgBuffer, fmt: sec, fmtDelta: signed(sec), same: 0.05 },
  { key: 'minBuffer', label: 'Lowest buffer', better: 'higher', get: (s) => s.minBuffer, fmt: sec, fmtDelta: signed(sec), same: 0.05 },
  { key: 'latency', label: 'Live latency', better: 'lower', get: (s) => s.avgLatency, fmt: sec, fmtDelta: signed(sec), same: 0.05 },
  { key: 'dropped', label: 'Dropped frames', better: 'lower', get: (s) => s.droppedFrames, fmt: count, fmtDelta: signed(count), same: 0.5 },
  { key: 'droppedPct', label: 'Dropped share', better: 'lower', get: (s) => s.droppedPct, fmt: pct, fmtDelta: signed(pct), same: 0.005 },
  { key: 'errors', label: 'Errors', better: 'lower', get: (s) => s.errors, fmt: count, fmtDelta: signed(count), same: 0.5 },
  { key: 'warnings', label: 'Warnings', better: 'lower', get: (s) => s.warnings, fmt: count, fmtDelta: signed(count), same: 0.5 },
  { key: 'watched', label: 'Watched', better: null, get: (s) => s.watchedSec, fmt: sec, fmtDelta: signed(sec), same: 0.5 },
];

export type Verdict = 'better' | 'worse' | 'same' | null;

/** How B compares with A on one metric. */
export function compareMetric(m: Metric, a: SessionSummary, b: SessionSummary): { a: number | null; b: number | null; delta: number | null; verdict: Verdict } {
  const va = m.get(a);
  const vb = m.get(b);
  if (va === null || vb === null) return { a: va, b: vb, delta: null, verdict: null };
  const delta = vb - va;
  if (Math.abs(delta) < m.same) return { a: va, b: vb, delta, verdict: 'same' };
  if (!m.better) return { a: va, b: vb, delta, verdict: null };
  const improved = m.better === 'lower' ? delta < 0 : delta > 0;
  return { a: va, b: vb, delta, verdict: improved ? 'better' : 'worse' };
}
