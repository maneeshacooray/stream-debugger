import type { Sample } from '@/features/session/types';

// Live latency: how far the playhead sits behind the live edge, the target
// the player aims for, and how the gap moves over time. Shared by the meter
// on the video, the Timeline track and the Properties table, so they all
// read the same numbers.

export type LatencyLevel = 'ok' | 'warn' | 'bad';

export interface LiveTarget {
  seconds: number;
  source: string;
}

/**
 * Target latency from a live media playlist, the way players pick it:
 * PART-HOLD-BACK for low-latency playlists with parts, then HOLD-BACK, then
 * the spec default of three target durations. Null for VOD playlists.
 */
export function liveTargetFromPlaylist(text: string): LiveTarget | null {
  if (!text.includes('#EXTINF') || text.includes('#EXT-X-ENDLIST')) return null;
  const control = /#EXT-X-SERVER-CONTROL:([^\r\n]*)/.exec(text)?.[1] ?? '';
  const attr = (name: string) => {
    const m = new RegExp(`(?:^|,)${name}=([0-9.]+)`).exec(control);
    const v = m ? Number(m[1]) : NaN;
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const hasParts = text.includes('#EXT-X-PART:');
  const partHold = attr('PART-HOLD-BACK');
  if (hasParts && partHold) return { seconds: partHold, source: 'PART-HOLD-BACK' };
  const hold = attr('HOLD-BACK');
  if (hold) return { seconds: hold, source: 'HOLD-BACK' };
  const td = Number(/#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)/.exec(text)?.[1]);
  if (Number.isFinite(td) && td > 0) return { seconds: td * 3, source: '3 × target duration' };
  return null;
}

/**
 * How serious the current gap is. Without a target, anything is "ok": we
 * can't tell a deliberately delayed stream from a drifting one.
 */
export function latencyLevel(latency: number | null, target: number | null | undefined): LatencyLevel {
  if (latency === null || !target) return 'ok';
  if (latency <= target + Math.max(1, target * 0.25)) return 'ok';
  if (latency <= target * 2 + 2) return 'warn';
  return 'bad';
}

/** Seconds past the target worth offering a jump back to live for. */
export function canGoLive(latency: number | null, target: number | null | undefined): boolean {
  if (latency === null) return false;
  return latency - (target ?? 3) > 2;
}

export interface LatencyStats {
  now: number;
  min: number;
  avg: number;
  p95: number;
  max: number;
  /** Seconds of latency gained per minute over the last minute; negative while catching up. */
  driftPerMin: number | null;
  /** Share of samples above the target, 0 to 1, when there is a target. */
  overTarget: number | null;
}

const DRIFT_WINDOW = 60;

export function latencyStats(samples: Sample[], target?: number | null): LatencyStats | null {
  const vals: number[] = [];
  let sum = 0;
  let over = 0;
  let last: Sample | null = null;
  for (const s of samples) {
    if (s.latency === null) continue;
    vals.push(s.latency);
    sum += s.latency;
    if (target && latencyLevel(s.latency, target) !== 'ok') over++;
    last = s;
  }
  if (!last || last.latency === null || vals.length === 0) return null;
  const sorted = vals.slice().sort((a, b) => a - b);
  return {
    now: last.latency,
    min: sorted[0],
    avg: sum / vals.length,
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
    max: sorted[sorted.length - 1],
    driftPerMin: drift(samples, last.t),
    overTarget: target ? over / vals.length : null,
  };
}

/** Least-squares slope of latency against wall time over the last minute, per minute. */
function drift(samples: Sample[], end: number): number | null {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let first = end;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i];
    if (s.t < end - DRIFT_WINDOW) break;
    if (s.latency === null) continue;
    n++;
    sx += s.t;
    sy += s.latency;
    sxx += s.t * s.t;
    sxy += s.t * s.latency;
    first = s.t;
  }
  // Under 15 s of history the slope is mostly noise from segment boundaries.
  if (n < 10 || end - first < 15) return null;
  const den = n * sxx - sx * sx;
  if (den === 0) return null;
  return ((n * sxy - sx * sy) / den) * 60;
}

export const fmtSec = (v: number) => `${v.toFixed(1)} s`;

export function fmtDrift(perMin: number | null): string | null {
  if (perMin === null) return null;
  if (Math.abs(perMin) < 0.05) return 'steady';
  return perMin > 0 ? `drifting +${perMin.toFixed(1)} s/min` : `catching up ${Math.abs(perMin).toFixed(1)} s/min`;
}

/**
 * Jump back to the live edge. The web player seeks to hls.js's live sync
 * point; expo-video has no such call, so native seeks forward by the gap
 * past the target and lets the player clamp to the end of the window.
 */
export function goLive(player: any, latency: number | null, target: number | null | undefined) {
  if (!player) return;
  if (typeof player.seekToLive === 'function') {
    player.seekToLive();
    return;
  }
  if (latency === null || typeof player.seekBy !== 'function') return;
  const jump = latency - (target ?? 3);
  if (jump > 0) player.seekBy(jump);
}
