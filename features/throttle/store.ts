import { requireOptionalNativeModule } from 'expo';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { sessionStore } from '@/features/session/store';

// Network throttle: makes the player's own requests (playlists, segments,
// keys) behave as if they crossed a slow or lossy link, so you can watch how
// the stream picks and switches quality. It's applied inside the player, so
// the rest of the device's traffic is untouched.
//
//  - Web: an hls.js loader (./loader.ts) delays the first byte and paces
//    each response to the set bandwidth. Streams that fall back to the
//    browser's own HLS player bypass hls.js, so it can't apply there.
//  - Android: the expo-video patch routes ExoPlayer's HTTP requests through
//    a throttled data source with the same model.
//
// Both only slow things down: a throttle can't make the real network any
// faster than it is. Off on every launch, so a slow link is never left on
// by accident.

export interface ThrottleProfile {
  id: string;
  label: string;
  /** Downlink in kbit/s. */
  kbps: number;
  /** With periodS, the link alternates between kbps and lowKbps. */
  lowKbps?: number;
  periodS?: number;
  /** Round trip before the first byte of each request. */
  rttMs: number;
  /** Extra 0..jitterMs added to each round trip. */
  jitterMs: number;
  /** Chance per request of a lost packet, each costing a retransmit timeout. */
  lossPct: number;
}

export const THROTTLE_PRESETS: ThrottleProfile[] = [
  { id: '4g', label: '4G', kbps: 9000, rttMs: 70, jitterMs: 20, lossPct: 0 },
  { id: '3g', label: '3G', kbps: 1600, rttMs: 300, jitterMs: 50, lossPct: 0 },
  { id: 'slow-3g', label: 'Slow 3G', kbps: 400, rttMs: 400, jitterMs: 80, lossPct: 0 },
  { id: '2g', label: '2G', kbps: 240, rttMs: 800, jitterMs: 150, lossPct: 2 },
  { id: 'lossy-wifi', label: 'Lossy Wi-Fi', kbps: 6000, rttMs: 40, jitterMs: 80, lossPct: 20 },
  { id: 'up-down', label: 'Up and down', kbps: 4000, lowKbps: 500, periodS: 20, rttMs: 80, jitterMs: 30, lossPct: 0 },
];

export const throttleSupported = Platform.OS === 'web' || Platform.OS === 'android';

export const fmtKbps = (kbps: number) => (kbps >= 1000 ? `${(kbps / 1000).toFixed(kbps % 1000 ? 1 : 0)} Mbps` : `${Math.round(kbps)} kbps`);

/** One-line summary, e.g. "1.6 Mbps · 300 ms" or "4 Mbps ↔ 500 kbps every 20 s · 80 ms". */
export function describeProfile(p: ThrottleProfile): string {
  const bw = p.lowKbps && p.periodS ? `${fmtKbps(p.kbps)} ↔ ${fmtKbps(p.lowKbps)} every ${p.periodS} s` : fmtKbps(p.kbps);
  const loss = p.lossPct > 0 ? ` · ${p.lossPct}% loss` : '';
  return `${bw} · ${p.rttMs} ms${loss}`;
}

// ---- state ----

let current: ThrottleProfile | null = null;
let since = Date.now();
let custom: ThrottleProfile = { id: 'custom', label: 'Custom', kbps: 1000, rttMs: 150, jitterMs: 20, lossPct: 0 };
const listeners = new Set<() => void>();
// A new object on every change. The React Compiler caches anything read
// straight from module variables, so components need this to see changes.
let snapshot: { current: ThrottleProfile | null; custom: ThrottleProfile } = { current, custom };
const emit = () => {
  snapshot = { current, custom };
  listeners.forEach((fn) => fn());
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function getThrottle(): ThrottleProfile | null {
  return current;
}

export function getCustomThrottle(): ThrottleProfile {
  return custom;
}

/** Bandwidth right now, following the up-and-down pattern when there is one. */
export function kbpsNow(p: ThrottleProfile, at = Date.now()): number {
  if (!p.lowKbps || !p.periodS) return p.kbps;
  return Math.floor((at - since) / (p.periodS * 1000)) % 2 === 0 ? p.kbps : p.lowKbps;
}

/** Round trip, jitter and loss stalls before the first byte of one request. */
export function firstByteDelayMs(p: ThrottleProfile): number {
  let ms = p.rttMs + Math.random() * p.jitterMs;
  // Each loss costs a retransmit timeout, doubling like TCP's backoff.
  let rto = Math.max(200, p.rttMs * 3);
  for (let i = 0; i < 5 && Math.random() * 100 < p.lossPct; i++) {
    ms += rto;
    rto *= 2;
  }
  return ms;
}

/** Pick a preset by id, 'custom', or null for off. */
export function setThrottle(id: string | null) {
  const next = id === null ? null : id === 'custom' ? custom : (THROTTLE_PRESETS.find((p) => p.id === id) ?? null);
  if (next === current) return;
  current = next;
  since = Date.now();
  applyNative();
  record();
  emit();
}

/** Change the custom profile's numbers; applies at once if Custom is on. */
export function setCustomThrottle(patch: Partial<Pick<ThrottleProfile, 'kbps' | 'rttMs' | 'lossPct'>>) {
  custom = { ...custom, ...patch };
  if (current?.id === 'custom') {
    current = custom;
    applyNative();
    record();
  }
  emit();
}

export function useThrottle(): { current: ThrottleProfile | null; custom: ThrottleProfile } {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

// ---- whether it's actually applied ----

// The player view reports this: web when the stream plays through the
// browser's own HLS instead of hls.js, Android when the build predates the
// throttle patch.
export type ThrottleStatus = { applied: true } | { applied: false; reason: string };
let status: ThrottleStatus = { applied: true };
const statusListeners = new Set<(s: ThrottleStatus) => void>();

export function reportThrottleStatus(s: ThrottleStatus) {
  if (s.applied === status.applied && (s.applied || (!status.applied && s.reason === status.reason))) return;
  status = s;
  statusListeners.forEach((fn) => fn(s));
}

export function useThrottleStatus(): ThrottleStatus {
  const [s, setS] = useState(status);
  useEffect(() => {
    statusListeners.add(setS);
    setS(status);
    return () => {
      statusListeners.delete(setS);
    };
  }, []);
  return s;
}

// ---- Android ----

type NativeVideo = { setNetworkThrottle?: (kbps: number, lowKbps: number, periodS: number, rttMs: number, jitterMs: number, lossPct: number) => void };

function applyNative() {
  if (Platform.OS !== 'android') return;
  const mod = requireOptionalNativeModule<NativeVideo>('ExpoVideo');
  if (typeof mod?.setNetworkThrottle !== 'function') {
    reportThrottleStatus(current ? { applied: false, reason: 'This build has no throttle support' } : { applied: true });
    return;
  }
  const p = current;
  try {
    if (p) mod.setNetworkThrottle(p.kbps, p.lowKbps ?? 0, p.periodS ?? 0, p.rttMs, p.jitterMs, p.lossPct);
    else mod.setNetworkThrottle(0, 0, 0, 0, 0, 0);
    reportThrottleStatus({ applied: true });
  } catch (err) {
    reportThrottleStatus({ applied: false, reason: err instanceof Error ? err.message : String(err) });
  }
}

// ---- session timeline ----

// Each change goes on the session's Network track and in the event log, and
// a new session starts with the throttle that's on, so exports say what
// the link was.
function record() {
  const p = current;
  sessionStore.addNetwork(
    p
      ? { t: sessionStore.now(), label: p.label, kbps: p.kbps, lowKbps: p.lowKbps ?? null, periodS: p.periodS ?? null, rttMs: p.rttMs, lossPct: p.lossPct }
      : { t: sessionStore.now(), label: 'Off', kbps: 0, lowKbps: null, periodS: null, rttMs: 0, lossPct: 0 },
  );
  sessionStore.log('network', p ? `Network throttle ${p.label} (${describeProfile(p)})` : 'Network throttle off');
}

let seenSession = sessionStore.get().startedAt;
sessionStore.subscribe(() => {
  const started = sessionStore.get().startedAt;
  if (started === seenSession) return;
  seenSession = started;
  if (current) record();
});
