import Hls, { type LevelDetails } from 'hls.js';
import { useMemo } from 'react';

import { streamStorage } from '@/config/streams';
import { describeFailure, HLS_ERROR_TEXT, type RequestKind } from '@/features/session/errors';
import { keyframeTimes, parseChunkFrames } from '@/features/session/keyframes';
import { cueMarker, markerFromDateRange, splitCmcdUrl } from '@/features/session/markers';
import type { Marker } from '@/features/session/types';
import { type LoaderClass, throttledLoader } from '@/features/throttle/loader';
import { reportThrottleStatus } from '@/features/throttle/store';

// ============================================================================
// Web video player backed by hls.js
// ============================================================================
// expo-video's web implementation sets a plain <video src="..."> and relies
// entirely on the browser's own HLS player, which some browsers don't have and
// which says nothing about requests, variants or frames. This module mirrors
// the small slice of expo-video's VideoPlayer API that the player screens
// actually uses, backed by a real <video> element wired up to hls.js.
//
// hls.js comes first wherever it runs, including Safari, Chrome and Edge, which
// can also play HLS themselves: the Segments and Keyframes tracks, CMCD and the
// network throttle all need it. The browser's own player is the fallback, for
// browsers without Media Source Extensions (iPhones before iOS 17.1) and for
// servers that don't allow cross-origin requests, which hls.js can't read.
//
// The instance is attached to a DOM <video> element by StreamVideoView.web.tsx
// via attach()/detach() when that component mounts/unmounts.

export type StreamVideoTrack = {
  id: string;
  size: { width: number; height: number };
  mimeType: string | null;
  isSupported: boolean;
  bitrate: number | null;
  frameRate: number | null;
};

export type StreamAudioTrack = {
  id: string;
  language: string;
  label: string;
};

type PlayerStatus = 'idle' | 'loading' | 'readyToPlay' | 'error';

type Listener = (payload: any) => void;

export class WebStreamVideoPlayer {
  private uri: string | null;
  private video: HTMLVideoElement | null = null;
  private hls: Hls | null = null;
  private listeners = new Map<string, Set<Listener>>();
  private timeUpdateTimer: ReturnType<typeof setInterval> | null = null;
  private status: PlayerStatus = 'idle';

  private _loop = false;
  private _muted = false;
  private _volume = 1;
  private _playbackRate = 1;
  private _timeUpdateEventInterval = 0;

  /**
   * Performance optimization: Cache computed getter outputs (videoTrack and audioTrack)
   * using class instance fields and dirty flags invalidated on state changes
   * (e.g. track switch, metadata load, resize). This eliminates dynamic object allocations
   * during high-frequency player update paths (like 500ms timeUpdate ticks).
   */
  private _cachedVideoTrack: StreamVideoTrack | null | undefined = undefined;
  private cmcdSent = new Map<string, Record<string, string | true>>();
  /** True when this load sends CMCD (Settings › CMCD). */
  cmcdEnabled = false;
  private _cachedAudioTrack: StreamAudioTrack | null | undefined = undefined;

  constructor(source: string | null) {
    this.uri = source;
  }

  // -- mutable playback properties (mirror expo-video's VideoPlayer API) --

  get loop() {
    return this._loop;
  }
  set loop(value: boolean) {
    this._loop = value;
    if (this.video) this.video.loop = value;
  }

  get muted() {
    return this._muted;
  }
  set muted(value: boolean) {
    this._muted = value;
    if (this.video) this.video.muted = value;
  }

  get volume() {
    return this._volume;
  }
  set volume(value: number) {
    this._volume = value;
    if (this.video) this.video.volume = value;
  }

  get playbackRate() {
    return this._playbackRate;
  }
  set playbackRate(value: number) {
    this._playbackRate = value;
    if (this.video) this.video.playbackRate = value;
  }

  get timeUpdateEventInterval() {
    return this._timeUpdateEventInterval;
  }
  set timeUpdateEventInterval(seconds: number) {
    this._timeUpdateEventInterval = seconds;
    this.restartTimeUpdateTimer();
  }

  // -- read-only playback info --

  /** Mirrors expo-video's `playing`: true while the video is actually playing. */
  get playing(): boolean {
    return !!this.video && !this.video.paused && !this.video.ended;
  }

  get currentTime(): number {
    return this.video?.currentTime ?? 0;
  }

  get duration(): number {
    const d = this.video?.duration;
    return d && Number.isFinite(d) ? d : 0;
  }

  /** Live streams have an endless duration, from hls.js (liveDurationInfinity) and from browsers' own HLS. */
  get isLive(): boolean {
    // NaN means nothing has loaded yet, not live.
    return this.video?.duration === Infinity;
  }

  get bufferedPosition(): number {
    const buffered = this.video?.buffered;
    if (!buffered || buffered.length === 0) return 0;
    try {
      return buffered.end(buffered.length - 1);
    } catch {
      return 0;
    }
  }

  /** Dropped and total decoded frames, from the browser's playback quality API. */
  get playbackQuality(): { dropped: number; total: number } | null {
    const v = this.video as (HTMLVideoElement & { getVideoPlaybackQuality?: () => VideoPlaybackQuality }) | null;
    if (!v?.getVideoPlaybackQuality) return null;
    const q = v.getVideoPlaybackQuality();
    return { dropped: q.droppedVideoFrames, total: q.totalVideoFrames };
  }

  /** Playback engine label shown in the Properties table. */
  get engine(): string {
    if (this.hls) return `hls.js ${Hls.version} · MSE`;
    return this.video ? 'native <video>' : '';
  }

  get videoTrack(): StreamVideoTrack | null {
    if (this._cachedVideoTrack !== undefined) {
      return this._cachedVideoTrack;
    }

    if (this.hls && this.hls.levels.length > 0 && this.hls.currentLevel >= 0) {
      const level = this.hls.levels[this.hls.currentLevel];
      if (level) {
        const frameRateAttr = level.attrs?.['FRAME-RATE'];
        this._cachedVideoTrack = {
          id: String(this.hls.currentLevel),
          size: { width: level.width || 0, height: level.height || 0 },
          mimeType: level.videoCodec ? `video/mp4; codecs="${level.videoCodec}"` : null,
          isSupported: true,
          bitrate: level.bitrate || null,
          frameRate: frameRateAttr ? Number(frameRateAttr) : null,
        };
        return this._cachedVideoTrack;
      }
    }
    if (this.video?.videoWidth) {
      this._cachedVideoTrack = {
        id: '0',
        size: { width: this.video.videoWidth, height: this.video.videoHeight },
        mimeType: null,
        isSupported: true,
        bitrate: null,
        frameRate: null,
      };
      return this._cachedVideoTrack;
    }
    this._cachedVideoTrack = null;
    return null;
  }

  get audioTrack(): StreamAudioTrack | null {
    if (this._cachedAudioTrack !== undefined) {
      return this._cachedAudioTrack;
    }

    if (this.hls && this.hls.audioTracks.length > 0 && this.hls.audioTrack >= 0) {
      const track = this.hls.audioTracks[this.hls.audioTrack];
      if (track) {
        this._cachedAudioTrack = { id: String(this.hls.audioTrack), language: track.lang || '', label: track.name || '' };
        return this._cachedAudioTrack;
      }
    }
    this._cachedAudioTrack = null;
    return null;
  }

  // -- controls --

  play() {
    this.video?.play().catch(() => {
      // Autoplay can be rejected by the browser (e.g. unmuted with no user
      // gesture yet); the statusChange/error listeners already surface this.
    });
  }

  pause() {
    this.video?.pause();
  }

  seek(time: number) {
    if (this.video) {
      this.video.currentTime = Math.max(0, time);
      this.emitTimeUpdate();
    }
  }

  addListener(event: string, callback: Listener) {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(callback);
    return { remove: () => set!.delete(callback) };
  }

  private emit(event: string, payload?: any) {
    this.listeners.get(event)?.forEach((cb) => cb(payload));
  }

  // -- DOM wiring, called by StreamVideoView.web.tsx --

  attach(video: HTMLVideoElement) {
    this.video = video;
    video.loop = this._loop;
    video.muted = this._muted;
    video.volume = this._volume;
    video.playbackRate = this._playbackRate;
    video.playsInline = true;

    video.addEventListener('play', this.onPlay);
    video.addEventListener('pause', this.onPause);
    video.addEventListener('seeked', this.onSeeked);
    video.addEventListener('waiting', this.onWaiting);
    video.addEventListener('canplay', this.onCanPlay);
    video.addEventListener('loadedmetadata', this.onLoadedMetadata);
    video.addEventListener('resize', this.onResize);
    video.addEventListener('error', this.onError);

    this.loadSource();
    this.restartTimeUpdateTimer();
  }

  detach(video: HTMLVideoElement) {
    if (this.video !== video) return;

    video.removeEventListener('play', this.onPlay);
    video.removeEventListener('pause', this.onPause);
    video.removeEventListener('seeked', this.onSeeked);
    video.removeEventListener('waiting', this.onWaiting);
    video.removeEventListener('canplay', this.onCanPlay);
    video.removeEventListener('loadedmetadata', this.onLoadedMetadata);
    video.removeEventListener('resize', this.onResize);
    video.removeEventListener('error', this.onError);

    this._cachedVideoTrack = undefined;
    this._cachedAudioTrack = undefined;

    this.hls?.destroy();
    this.hls = null;
    this.video = null;

    this.stopTimeUpdateTimer();
  }

  private onPlay = () => {
    this.emit('playingChange', { isPlaying: true });
    this.restartTimeUpdateTimer();
  };

  private onPause = () => {
    this.emit('playingChange', { isPlaying: false });
    this.stopTimeUpdateTimer();
    this.emitTimeUpdate();
  };

  private onSeeked = () => {
    this.emitTimeUpdate();
  };
  private onWaiting = () => this.setStatus('loading');
  private onCanPlay = () => this.setStatus('readyToPlay');
  private onResize = () => {
    this._cachedVideoTrack = undefined;
  };

  private onLoadedMetadata = () => {
    this._cachedVideoTrack = undefined;
    this._cachedAudioTrack = undefined;
    this.emit('sourceLoad', {
      videoSource: this.uri,
      duration: this.duration,
      availableVideoTracks: this.videoTrack ? [this.videoTrack] : [],
      availableSubtitleTracks: [],
      availableAudioTracks: this.audioTrack ? [this.audioTrack] : [],
    });
    this.emit('videoTrackChange', { videoTrack: this.videoTrack });
  };

  private onError = () => {
    const mediaError = this.video?.error;
    this.setStatus('error', {
      message: mediaError?.message || `Video error${mediaError ? ` (code ${mediaError.code})` : ''}`,
    });
  };

  private setStatus(status: PlayerStatus, error?: { message: string }) {
    if (this.status === status && !error) return;
    const oldStatus = this.status;
    this.status = status;
    this.emit('statusChange', { status, oldStatus, error });
  }

  private emitTimeUpdate = () => {
    if (!this.video) return;
    this.emit('timeUpdate', {
      currentTime: this.currentTime,
      currentLiveTimestamp: this.hls?.playingDate ? this.hls.playingDate.getTime() : null,
      currentOffsetFromLive: this.isLive ? this.computeLiveOffset() : null,
      targetOffsetFromLive: this.isLive ? this.targetLiveOffset() : null,
      bufferedPosition: this.bufferedPosition,
    });
  };

  /**
   * Performance optimization: Only run time update interval when video is playing.
   * Pausing or stopping the video halts the timer, avoiding JS thread timer churn
   * and redundant callback listener executions every 500ms when playback is idle.
   */
  private restartTimeUpdateTimer() {
    this.stopTimeUpdateTimer();
    if (!this.video || this.video.paused || this._timeUpdateEventInterval <= 0) return;

    this.timeUpdateTimer = setInterval(this.emitTimeUpdate, this._timeUpdateEventInterval * 1000);
  }

  private stopTimeUpdateTimer() {
    if (this.timeUpdateTimer) {
      clearInterval(this.timeUpdateTimer);
      this.timeUpdateTimer = null;
    }
  }

  /**
   * Seconds behind the live edge. hls.js estimates the edge from the last
   * playlist plus the time since it loaded (Hls.latency). The browser's own
   * HLS only gives the seekable range, whose end is the edge it will play to.
   */
  private computeLiveOffset(): number | null {
    const video = this.video;
    if (!video) return null;
    if (this.hls) {
      const latency = this.hls.latency;
      // hls.js says 0 until it has worked the latency out.
      return typeof latency === 'number' && Number.isFinite(latency) && latency > 0 ? latency : null;
    }
    const seekable = video.seekable;
    if (!seekable || seekable.length === 0) return null;
    try {
      return Math.max(0, seekable.end(seekable.length - 1) - video.currentTime);
    } catch {
      return null;
    }
  }

  /** The latency hls.js aims to hold; it raises it after stalls. */
  private targetLiveOffset(): number | null {
    const target = this.hls?.targetLatency;
    return typeof target === 'number' && Number.isFinite(target) && target > 0 ? target : null;
  }

  /** Jump to the live sync point (hls.js), or near the end of the seekable range. */
  seekToLive() {
    const video = this.video;
    if (!video) return;
    const sync = this.hls?.liveSyncPosition;
    if (typeof sync === 'number' && Number.isFinite(sync)) {
      this.seek(sync);
      return;
    }
    const seekable = video.seekable;
    if (seekable && seekable.length > 0) this.seek(Math.max(0, seekable.end(seekable.length - 1) - 3));
  }

  /** True once the current source has shown a frame. */
  private get hasPlayed(): boolean {
    return !!this.video && (this.video.currentTime > 0 || this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
  }

  private loadSource() {
    const video = this.video;
    if (!video) return;

    this._cachedVideoTrack = undefined;
    this._cachedAudioTrack = undefined;

    this.hls?.destroy();
    this.hls = null;

    if (!this.uri) {
      video.removeAttribute('src');
      return;
    }

    this.setStatus('loading');

    const looksLikeHls = /\.m3u8(\?|$)/i.test(this.uri);
    const hasNativeHlsSupport = video.canPlayType('application/vnd.apple.mpegurl') !== '';

    if (looksLikeHls && Hls.isSupported()) {
      // CMCD is opt-in (Settings): it adds a CMCD query parameter to every
      // request. A thin loader subclass records the final URL of each
      // request, so the requests table can show exactly what was sent.
      const cmcdOn = streamStorage.isInitialized() && !!streamStorage.getSettings().cmcd;
      const sent = this.cmcdSent;
      sent.clear();
      const Base = Hls.DefaultConfig.loader;
      class RecordingLoader extends (Base as any) {
        load(context: { url: string }, config: unknown, callbacks: unknown) {
          const { url, cmcd } = splitCmcdUrl(context.url);
          if (cmcd) {
            sent.set(url, cmcd);
            if (sent.size > 500) sent.delete(sent.keys().next().value as string);
          }
          (super.load as any)(context, config, callbacks);
        }
      }
      // Every request also goes through the network throttle (Settings ›
      // Network throttle, or the player's throttle menu). It passes
      // requests straight through while the throttle is off.
      const loader = throttledLoader((cmcdOn ? RecordingLoader : Base) as unknown as LoaderClass) as unknown as typeof Base;
      const hls = new Hls({
        loader,
        // Without this a live stream gets a finite, growing duration, and
        // isLive (so the latency meter and Go live) would read it as VOD.
        liveDurationInfinity: true,
        ...(cmcdOn ? { cmcd: { sessionId: `sd-${Date.now().toString(36)}`, contentId: this.uri.slice(0, 64) } } : null),
      });
      this.hls = hls;
      this.cmcdEnabled = cmcdOn;
      reportThrottleStatus({ applied: true });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        // Name the request that failed, when there was one.
        const code = typeof data.response?.code === 'number' && data.response.code > 0 ? data.response.code : null;
        const frag = data.frag;
        let kind: RequestKind | null = null;
        let url: string | null = null;
        if (frag) {
          kind = frag.sn === 'initSegment' ? 'init segment' : 'segment';
          url = frag.url;
        } else if (data.context) {
          kind = data.context.type === 'manifest' ? 'master playlist' : 'playlist';
          url = data.context.url;
        } else if (/^key/i.test(data.details)) {
          kind = 'key';
        }
        if (/^key/i.test(data.details)) kind = 'key';
        if (!url && data.url) url = data.url;
        const isLoad = /Load(Error|TimeOut)$/.test(data.details);
        const message =
          kind && (code || isLoad)
            ? describeFailure({ kind, url, code, detail: data.details.endsWith('TimeOut') ? 'timed out' : null })
            : (HLS_ERROR_TEXT[data.details] ?? `${data.type}: ${data.details}`);
        // No HTTP status and no timeout means the browser blocked the request
        // or couldn't connect, most often because the server sends no CORS
        // headers. hls.js can't read such a stream, but the browser's own
        // player doesn't need them, so let it try if nothing has played yet.
        const blocked = data.fatal && !code && /LoadError$/.test(data.details) && !this.hasPlayed;
        if (blocked && hasNativeHlsSupport) {
          const why = `${message}. Playing with the browser's own HLS player instead, without request details`;
          this.emit('hlsError', { fatal: false, type: data.type, details: data.details, message: why, url, code });
          const wasPlaying = !video.paused;
          hls.destroy();
          this.hls = null;
          this._cachedVideoTrack = undefined;
          this._cachedAudioTrack = undefined;
          this.cmcdEnabled = false;
          this.loadNative("hls.js couldn't read this stream");
          // Loading a new source pauses, so pick up where it was.
          if (wasPlaying) this.play();
          return;
        }
        if (data.fatal) this.setStatus('error', { message });
        this.emit('hlsError', { fatal: data.fatal, type: data.type, details: data.details, message, url, code });
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        this._cachedVideoTrack = undefined;
        this.emit('videoTrackChange', { videoTrack: this.videoTrack });
        this.emit('levelSwitched', { level: data.level });
      });

      // Per-segment network timing for the Segments track. Only hls.js
      // exposes this; native players don't report individual requests.
      hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
        const frag = data.frag;
        if (frag.sn === 'initSegment') return;
        const st = frag.stats;
        this.emit('segmentLoaded', {
          sn: frag.sn,
          url: frag.url,
          level: frag.level,
          bytes: st.total || st.loaded,
          ttfbMs: Math.max(0, st.loading.first - st.loading.start),
          loadMs: Math.max(0, st.loading.end - st.loading.start),
          duration: frag.duration,
          cmcd: this.cmcdSent.get(splitCmcdUrl(frag.url).url) ?? null,
          // Convert from performance.now() to epoch ms so the recorder can
          // place the request on the session clock.
          startedAt: Date.now() - (performance.now() - st.loading.start),
        });
      });

      // Keyframes for the Keyframes track: read the sample flags of each
      // video chunk as it goes into the buffer. By now hls.js has set the
      // chunk's decode-time range, which places the frames in media time.
      hls.on(Hls.Events.BUFFER_APPENDING, (_event, data) => {
        if (data.parent !== 'main' || (data.type !== 'video' && data.type !== 'audiovideo')) return;
        const seg = data.part ?? data.frag;
        const es = seg.elementaryStreams.video ?? seg.elementaryStreams.audiovideo;
        const start = es && Number.isFinite(es.startDTS) ? es.startDTS : seg.start;
        const end = es && Number.isFinite(es.endDTS) ? es.endDTS : seg.start + seg.duration;
        let chunk: ReturnType<typeof parseChunkFrames>;
        try {
          chunk = parseChunkFrames(data.data);
        } catch {
          return; // not fMP4 we can read; the track just stays empty
        }
        if (!chunk || chunk.frames === 0) return;
        const keyframes = keyframeTimes(chunk, start, end);
        this.emit('keyframes', {
          sn: data.part ? `${data.frag.sn}.${data.part.index}` : data.frag.sn,
          level: data.frag.level,
          start,
          end,
          frames: chunk.frames,
          keyframes,
          independent: chunk.keyTicks[0] === 0,
        });
      });

      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => {
        this._cachedAudioTrack = undefined;
      });

      // Ad breaks and timed metadata from each media playlist load.
      const onDetails = (details: LevelDetails) => {
        const markers: Marker[] = [];
        for (const dr of Object.values(details.dateRanges)) {
          if (!dr) continue;
          const attrs: Record<string, string> = {};
          for (const [k, v] of Object.entries(dr.attr)) if (typeof v === 'string') attrs[k] = v;
          const start = dr.startTime;
          markers.push(markerFromDateRange(attrs, Number.isFinite(start) ? start : null));
        }
        for (const frag of details.fragments) {
          for (const [tag, value] of frag.tagList) {
            const m = cueMarker(tag, value, Number(frag.sn), frag.start, frag.programDateTime ?? null);
            if (m) markers.push(m);
          }
        }
        if (markers.length) this.emit('markers', { markers });
      };
      hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => onDetails(data.details));

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        this._cachedVideoTrack = undefined;
        this._cachedAudioTrack = undefined;
        // A media playlist loaded directly has no variant ladder: hls.js makes
        // up one level with no details, which would show as "audio only".
        const only = data.levels.length === 1 ? data.levels[0] : null;
        if (only && !only.bitrate && !only.height && !only.videoCodec && !only.audioCodec) return;
        this.emit('levelsParsed', {
          levels: data.levels.map((l) => ({
            bandwidth: l.bitrate,
            width: l.width || null,
            height: l.height || null,
            codecs: [l.videoCodec, l.audioCodec].filter(Boolean).join(',') || null,
            frameRate: l.attrs?.['FRAME-RATE'] ? Number(l.attrs['FRAME-RATE']) : null,
            audioGroup: l.attrs?.AUDIO ?? null,
          })),
        });
      });

      hls.loadSource(this.uri);
      hls.attachMedia(video);
    } else {
      // No hls.js here, or a non-HLS source (mp4 etc.): let the browser
      // handle it directly.
      this.loadNative(looksLikeHls ? "hls.js doesn't run in this browser" : 'Only HLS streams can be throttled');
    }
  }

  /** Plays the source with the browser's own player, which the throttle can't reach. */
  private loadNative(throttleReason: string) {
    if (!this.video || !this.uri) return;
    reportThrottleStatus({ applied: false, reason: throttleReason });
    this.video.src = this.uri;
    this.video.load();
  }
}

export function useStreamVideoPlayer(
  source: string | null,
  setup?: (player: WebStreamVideoPlayer) => void
): WebStreamVideoPlayer {
  return useMemo(() => {
    const player = new WebStreamVideoPlayer(source);
    setup?.(player);
    return player;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);
}
