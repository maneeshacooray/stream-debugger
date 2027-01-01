import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext, LoaderResponse, LoaderStats } from 'hls.js';

import { firstByteDelayMs, getThrottle, kbpsNow, type ThrottleProfile } from './store';

// hls.js loader wrapper for the network throttle (web). The real request
// runs at full speed underneath; this holds the response back until a link
// of the set bandwidth and round trip would have delivered it, and reports
// those slower timings in the request's stats. hls.js reads the same stats
// for its bandwidth estimate, its "abandon this segment" check and the
// Segments track, so its quality switching reacts as it would on a slow
// network. Same model as the Android patch (NetworkThrottle.kt).

type Ctx = LoaderContext;
export type LoaderClass = new (config: HlsConfig) => Loader<Ctx>;

const newStats = (): LoaderStats => ({
  aborted: false,
  loaded: 0,
  retry: 0,
  total: 0,
  chunkCount: 0,
  bwEstimate: 0,
  loading: { start: 0, first: 0, end: 0 },
  parsing: { start: 0, end: 0 },
  buffering: { start: 0, first: 0, end: 0 },
});

function byteLength(data: LoaderResponse['data']): number {
  if (typeof data === 'string') return data.length;
  if (data instanceof ArrayBuffer) return data.byteLength;
  return 0;
}

// One link shared by every request in the page (video, audio, playlists, and
// every tile in multi-view), like a real connection.
let linkFreeAt = 0;

/** Wraps an hls.js loader class. The throttle in effect when a request starts applies to all of it. */
export function throttledLoader(Base: LoaderClass): LoaderClass {
  return class ThrottledLoader implements Loader<Ctx> {
    context: Ctx | null = null;
    stats: LoaderStats;
    private inner: Loader<Ctx>;
    private profile: ThrottleProfile | null = getThrottle();
    private timers: ReturnType<typeof setTimeout>[] = [];
    private tick: ReturnType<typeof setInterval> | null = null;
    private done = false;
    private callbacks: LoaderCallbacks<Ctx> | null = null;

    constructor(config: HlsConfig) {
      this.inner = new Base(config);
      // Off: behave exactly like the base loader and share its stats.
      this.stats = this.profile ? newStats() : this.inner.stats;
    }

    load(context: Ctx, config: LoaderConfiguration, callbacks: LoaderCallbacks<Ctx>) {
      this.context = context;
      const p = this.profile;
      if (!p) {
        this.inner.load(context, config, callbacks);
        return;
      }
      this.callbacks = callbacks;
      const stats = this.stats;
      const start = performance.now();
      stats.loading.start = start;
      const firstByteAt = start + firstByteDelayMs(p);

      // Progress as the slow link would deliver it, for hls.js's check that
      // abandons a segment that won't arrive in time.
      this.tick = setInterval(() => {
        const now = performance.now();
        if (now < firstByteAt) return;
        if (!stats.loading.first) stats.loading.first = firstByteAt;
        const real = this.inner.stats?.loaded ?? 0;
        const paced = ((now - firstByteAt) * kbpsNow(p)) / 8; // kbit/s = bits/ms, so bytes = ms × kbps / 8
        stats.loaded = Math.max(stats.loaded, Math.min(real, paced));
        if (this.inner.stats?.total) stats.total = this.inner.stats.total;
      }, 100);

      // hls.js's own time limits, against the slow timings.
      const ttfbLimit = config.loadPolicy?.maxTimeToFirstByteMs;
      const loadLimit = config.loadPolicy?.maxLoadTimeMs ?? config.timeout;
      const timeout = () => {
        if (this.done) return;
        this.finish();
        this.inner.abort();
        callbacks.onTimeout(stats, context, null);
      };
      if (ttfbLimit && Number.isFinite(ttfbLimit) && firstByteAt - start > ttfbLimit) this.later(ttfbLimit, timeout);
      if (loadLimit && Number.isFinite(loadLimit)) this.later(loadLimit, timeout);

      this.inner.load(context, config, {
        onSuccess: (response, innerStats, ctx, net) => {
          if (this.done) return;
          const now = performance.now();
          const bytes = innerStats.total || innerStats.loaded || byteLength(response.data);
          const first = Math.max(firstByteAt, innerStats.loading.first || 0);
          const transferStart = Math.max(first, linkFreeAt);
          const end = Math.max(transferStart + (bytes * 8) / kbpsNow(p), now);
          linkFreeAt = end;
          this.later(end - now, () => {
            if (this.done) return;
            this.finish();
            stats.loading.first = first;
            stats.loading.end = end;
            stats.loaded = stats.total = bytes;
            stats.chunkCount = innerStats.chunkCount;
            stats.bwEstimate = end > first ? (bytes * 8000) / (end - first) : 0;
            callbacks.onSuccess(response, stats, ctx, net);
          });
        },
        onError: (error, ctx, net) => {
          if (this.done) return;
          // A failed request still pays the round trip before it fails.
          this.later(firstByteAt - performance.now(), () => {
            if (this.done) return;
            this.finish();
            stats.loading.first = stats.loading.first || firstByteAt;
            stats.loading.end = performance.now();
            callbacks.onError(error, ctx, net, stats);
          });
        },
        onTimeout: (_s, ctx, net) => {
          if (this.done) return;
          this.finish();
          callbacks.onTimeout(stats, ctx, net);
        },
        // Aborts are reported by abort() below.
        onAbort: () => {},
      });
    }

    abort() {
      if (!this.profile) {
        this.inner.abort();
        return;
      }
      if (this.done) return;
      this.finish();
      this.stats.aborted = true;
      this.inner.abort();
      if (this.context) this.callbacks?.onAbort?.(this.stats, this.context, null);
    }

    destroy() {
      this.finish();
      this.callbacks = null;
      this.inner.destroy();
    }

    getCacheAge = () => this.inner.getCacheAge?.() ?? null;
    getResponseHeader = (name: string) => this.inner.getResponseHeader?.(name) ?? null;

    private later(ms: number, fn: () => void) {
      this.timers.push(setTimeout(fn, Math.max(0, ms)));
    }

    private finish() {
      this.done = true;
      if (this.tick) clearInterval(this.tick);
      this.tick = null;
      this.timers.forEach(clearTimeout);
      this.timers = [];
    }
  };
}
