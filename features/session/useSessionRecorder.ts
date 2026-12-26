import { useEffect } from 'react';
import { Platform } from 'react-native';

import { fetchHLSManifest } from '@/config/streams';

import { matchVariant, parseVariants } from './manifest';
import { sessionStore } from './store';

type Sub = { remove: () => void } | undefined;

const mbps = (bps: number | null | undefined) => (bps ? `${(bps / 1e6).toFixed(2)} Mbps` : 'unknown bitrate');

function codecOf(mimeType: string | null | undefined): string | null {
  if (!mimeType) return null;
  const m = /codecs="?([^"]+)"?/.exec(mimeType);
  return m ? m[1] : mimeType;
}

/**
 * Wires a player (expo-video on native, WebStreamVideoPlayer on web) into the
 * session store. Starts a fresh session whenever the URL changes.
 *
 * `player` is typed loosely on purpose: the two player classes share the
 * event names used here but not a common TypeScript interface.
 */
export function useSessionRecorder(player: any, url: string) {
  useEffect(() => {
    if (!player || !url) return;

    sessionStore.reset(url);
    const s = sessionStore;
    const loadAt = Date.now();
    let playing = false;
    let ready = false;
    let startupLogged = false;
    let lastVariant: number | null = null;
    let cancelled = false;
    let prevBuffered: { at: number; end: number } | null = null;
    const nativeEstimate = Platform.OS !== 'web';

    s.log('load', `Load ${url}`);
    s.setProps({ engine: Platform.OS === 'web' ? (player.engine ?? 'web') : `expo-video · ${Platform.OS === 'ios' ? 'AVPlayer' : 'ExoPlayer'}` });

    // Master playlist: variant ladder. Works on every platform because it's
    // a plain fetch; hls.js also reports levels on web (handled below).
    fetchHLSManifest(url)
      .then((res) => {
        if (cancelled) return;
        s.log('manifest', `GET ${url} → ${res.status}`, res.ok ? 'info' : 'warn');
        const variants = parseVariants(res.text);
        if (variants.length > 0 && s.get().variants.length === 0) {
          s.setVariants(variants);
          s.log('manifest', `${variants.length} variants, ${mbps(variants[variants.length - 1]?.bandwidth)} top`);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) s.log('error', `Manifest fetch failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
      });

    player.loop = false;
    player.timeUpdateEventInterval = 0.5;
    if (Platform.OS === 'web') player.muted = true; // allow autoplay

    const subs: Sub[] = [];
    const on = (name: string, cb: (p: any) => void) => {
      try {
        subs.push(player.addListener(name, cb));
      } catch {
        // event not supported by this player
      }
    };

    on('playingChange', ({ isPlaying }: { isPlaying: boolean }) => {
      playing = isPlaying;
      s.log(isPlaying ? 'play' : 'pause', isPlaying ? 'Playing' : 'Paused');
    });

    on('statusChange', ({ status, error }: { status: string; error?: { message?: string } }) => {
      const t = s.now();
      if (status === 'readyToPlay') {
        ready = true;
        if (!startupLogged) {
          startupLogged = true;
          s.setProps({ startupMs: Date.now() - loadAt });
        }
        const done = s.endStall(t);
        if (done && done.end !== null) s.log('stall', `Resumed after ${(done.end - done.start).toFixed(2)} s`);
      } else if (status === 'loading' && ready && playing) {
        // Buffering after playback had started: that's a stall.
        s.startStall(t);
        s.log('stall', 'Buffer empty, stalled', 'error');
      } else if (status === 'error') {
        s.log('error', error?.message ?? 'Player error', 'error');
      }
    });

    on('videoTrackChange', ({ videoTrack }: { videoTrack: any }) => {
      if (!videoTrack) return;
      const variant = matchVariant(s.get().variants, videoTrack.bitrate, videoTrack.size?.height);
      s.setProps({
        width: videoTrack.size?.width ?? null,
        height: videoTrack.size?.height ?? null,
        frameRate: videoTrack.frameRate ?? null,
        bitrate: videoTrack.bitrate ?? null,
        videoCodec: codecOf(videoTrack.mimeType),
      });
      if (variant !== lastVariant) {
        s.log('abr', `Variant ${lastVariant ?? '–'} → ${variant ?? '?'} (${videoTrack.size?.height ?? '?'}p, ${mbps(videoTrack.bitrate)})`);
        lastVariant = variant;
      }
    });

    on('sourceLoad', ({ duration }: { duration: number }) => {
      s.setProps({ duration: Number.isFinite(duration) && duration > 0 ? duration : null, isLive: !Number.isFinite(duration) || !!player.isLive });
    });

    on('timeUpdate', ({ currentTime, bufferedPosition }: { currentTime: number; bufferedPosition: number }) => {
      const props = s.get().props;
      const now = Date.now();
      let estThroughput: number | null = null;
      if (nativeEstimate && prevBuffered && props.bitrate) {
        const added = (bufferedPosition ?? 0) - prevBuffered.end;
        const dt = (now - prevBuffered.at) / 1000;
        if (added > 0 && dt > 0.1) estThroughput = (added * props.bitrate) / dt;
      }
      prevBuffered = { at: now, end: bufferedPosition ?? 0 };
      s.addSample({
        t: s.now(),
        mediaTime: currentTime,
        buffer: Math.max(0, (bufferedPosition ?? 0) - currentTime),
        bitrate: props.bitrate,
        variant: lastVariant,
        estThroughput,
      });
      const q = player.playbackQuality as { dropped: number; total: number } | null | undefined;
      if (q && q.total !== props.totalFrames) s.setProps({ droppedFrames: q.dropped, totalFrames: q.total });
    });

    // Web-only (hls.js) events.
    on('levelsParsed', ({ levels }: { levels: { bandwidth: number; width: number | null; height: number | null; codecs: string | null; frameRate: number | null }[] }) => {
      s.setVariants(levels.map((l, index) => ({ index, ...l })));
      const codecs = levels[0]?.codecs?.split(',') ?? [];
      s.setProps({ audioCodec: codecs.find((c) => c.startsWith('mp4a') || c.startsWith('ac-3') || c.startsWith('ec-3')) ?? null });
    });

    on('levelSwitched', ({ level }: { level: number }) => {
      if (level !== lastVariant) {
        const v = s.get().variants[level];
        s.log('abr', `Variant ${lastVariant ?? '–'} → ${level} (${v?.height ?? '?'}p, ${mbps(v?.bandwidth)})`);
        lastVariant = level;
      }
    });

    on('segmentLoaded', (d: { sn: number | string; url: string; level: number; bytes: number; ttfbMs: number; loadMs: number; duration: number; startedAt: number }) => {
      const t = (d.startedAt - s.get().startedAt) / 1000;
      s.addSegment({ t, sn: d.sn, url: d.url, variant: d.level, bytes: d.bytes, ttfbMs: d.ttfbMs, loadMs: d.loadMs, duration: d.duration });
      if (d.loadMs > d.duration * 1000) {
        s.log('segment', `Segment ${d.sn} took ${(d.loadMs / 1000).toFixed(2)} s for ${d.duration.toFixed(2)} s of media`, 'warn');
      }
    });

    // Android (patched expo-video, see patches/): ExoPlayer load events.
    let nativeSeq = 0;
    on('segmentLoad', (d: { url: string; bytes: number; loadMs: number; startedAt: number; mediaStartMs: number | null; mediaEndMs: number | null; bitrate: number | null; height: number | null }) => {
      const duration = d.mediaStartMs != null && d.mediaEndMs != null ? (d.mediaEndMs - d.mediaStartMs) / 1000 : 0;
      const t = (d.startedAt - s.get().startedAt) / 1000;
      const name = d.url.split('?')[0];
      s.addSegment({
        t,
        sn: name.slice(name.lastIndexOf('/') + 1) || ++nativeSeq,
        url: d.url,
        variant: matchVariant(s.get().variants, d.bitrate, d.height),
        bytes: d.bytes,
        ttfbMs: null,
        loadMs: d.loadMs,
        duration,
      });
      if (duration > 0 && d.loadMs > duration * 1000) {
        s.log('segment', `Segment took ${(d.loadMs / 1000).toFixed(2)} s for ${duration.toFixed(2)} s of media`, 'warn');
      }
    });

    on('hlsError', ({ fatal, details }: { fatal: boolean; details: string }) => {
      s.log('error', `${fatal ? 'Fatal' : 'Recoverable'}: ${details}`, fatal ? 'error' : 'warn');
    });

    const playTimer = setTimeout(() => {
      try {
        player.play();
      } catch (e) {
        s.log('error', `Play failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(playTimer);
      subs.forEach((x) => x?.remove());
      try {
        player.pause();
      } catch {
        // player may already be released
      }
    };
  }, [player, url]);
}
