import { useSyncExternalStore } from 'react';

import { Platform } from 'react-native';

import type { EventKind, FrameDrop, Marker, NetworkChange, PlayerProps, SegmentFrames, SegmentLoad, Session, SessionEvent, Stall, Sample, Variant } from './types';

// One store for the whole playback session. Recorders push into it, the
// screen reads from it through useSession(). Lists are capped so a long
// live session can't grow without bound.

const MAX_SAMPLES = 7200; // one hour at 2 Hz
const MAX_SEGMENTS = 2000;
const MAX_EVENTS = 2000;
const MAX_FRAME_CHUNKS = 2000;
const MAX_DROPS = 2000;

const emptyProps = (): PlayerProps => ({
  engine: '',
  videoCodec: null,
  width: null,
  height: null,
  frameRate: null,
  audioCodec: null,
  bitrate: null,
  duration: null,
  isLive: false,
  startupMs: null,
  droppedFrames: null,
  totalFrames: null,
  cmcd: false,
  latencyTarget: null,
  latencyTargetSource: null,
});

function push<T>(list: T[], item: T, max: number): T[] {
  const next = list.length >= max ? list.slice(list.length - max + 1) : list.slice();
  next.push(item);
  return next;
}

class SessionStore {
  private session: Session = {
    url: '',
    startedAt: Date.now(),
    variants: [],
    samples: [],
    segments: [],
    stalls: [],
    events: [],
    markers: [],
    network: [],
    frames: [],
    drops: [],
    props: emptyProps(),
  };
  private listeners = new Set<() => void>();
  private nextEventId = 1;
  private scheduled = false;

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  get = () => this.session;

  /** Seconds since the session started. */
  now() {
    return (Date.now() - this.session.startedAt) / 1000;
  }

  // Batch notifications: a timeUpdate, a segment and an event often arrive in
  // the same tick, and the timeline only needs to redraw once for all three.
  private notify() {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      this.listeners.forEach((l) => l());
    }, 0);
  }

  private set(patch: Partial<Session>) {
    this.session = { ...this.session, ...patch };
    this.notify();
  }

  reset(url: string) {
    this.nextEventId = 1;
    this.set({
      url,
      startedAt: Date.now(),
      variants: [],
      samples: [],
      segments: [],
      stalls: [],
      events: [],
      markers: [],
      network: [],
      frames: [],
      drops: [],
      props: emptyProps(),
    });
  }

  /** Add markers not seen before (playlists repeat them on every refresh). */
  addMarkers(markers: Marker[]) {
    const known = new Set(this.session.markers.map((m) => m.id));
    const fresh = markers.filter((m) => !known.has(m.id));
    if (fresh.length === 0) return;
    this.set({ markers: [...this.session.markers, ...fresh].slice(-500) });
    for (const m of fresh) this.log('marker', `${m.label}${m.duration ? ` · ${m.duration.toFixed(1)} s` : ''}`);
  }

  addNetwork(change: NetworkChange) {
    this.set({ network: [...(this.session.network ?? []), change].slice(-200) });
  }

  setVariants(variants: Variant[]) {
    this.set({ variants });
  }

  setProps(patch: Partial<PlayerProps>) {
    this.set({ props: { ...this.session.props, ...patch } });
  }

  addSample(s: Sample) {
    this.set({ samples: push(this.session.samples, s, MAX_SAMPLES) });
  }

  addSegment(s: SegmentLoad) {
    this.set({ segments: push(this.session.segments, s, MAX_SEGMENTS) });
  }

  /**
   * A video chunk went into the buffer. It replaces any chunk it overlaps,
   * since hls.js flushes and refills the buffer on a quality switch and the
   * timeline should show what was actually played.
   */
  addFrames(f: SegmentFrames) {
    const kept = this.session.frames.filter((x) => x.end - 0.05 <= f.start || x.start >= f.end - 0.05);
    kept.push(f);
    this.set({ frames: kept.length > MAX_FRAME_CHUNKS ? kept.slice(kept.length - MAX_FRAME_CHUNKS) : kept });
  }

  addDrop(d: FrameDrop) {
    this.set({ drops: push(this.session.drops, d, MAX_DROPS) });
  }

  startStall(t: number) {
    const last = this.session.stalls[this.session.stalls.length - 1];
    if (last && last.end === null) return;
    const stall: Stall = { start: t, end: null };
    this.set({ stalls: [...this.session.stalls, stall] });
  }

  endStall(t: number): Stall | null {
    const stalls = this.session.stalls;
    const last = stalls[stalls.length - 1];
    if (!last || last.end !== null) return null;
    const done = { ...last, end: t };
    this.set({ stalls: [...stalls.slice(0, -1), done] });
    return done;
  }

  log(kind: EventKind, message: string, level: SessionEvent['level'] = 'info') {
    const ev: SessionEvent = { id: this.nextEventId++, t: this.now(), kind, level, message };
    this.set({ events: push(this.session.events, ev, MAX_EVENTS) });
  }

  /** Session export. `meta` says where it was recorded, for bug reports. */
  toExport(meta: Record<string, unknown> = {}) {
    return {
      format: 'stream-debugger-session' as const,
      version: 2,
      exportedAt: new Date().toISOString(),
      platform: Platform.OS as string,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      ...meta,
      ...this.session,
    };
  }

  toJSON(meta: Record<string, unknown> = {}) {
    return JSON.stringify(this.toExport(meta), null, 2);
  }
}

export const sessionStore = new SessionStore();

/** Subscribe a component to one slice of the session. */
export function useSession<T>(select: (s: Session) => T): T {
  return useSyncExternalStore(
    sessionStore.subscribe,
    () => select(sessionStore.get()),
    () => select(sessionStore.get()),
  );
}
