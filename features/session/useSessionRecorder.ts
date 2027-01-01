import { useEffect } from 'react';
import { Platform } from 'react-native';

import { fetchHLSManifest } from '@/config/streams';
import { latencyLevel, liveTargetFromPlaylist, type LatencyLevel } from '@/features/latency/stats';

import { describeFailure, type RequestKind } from './errors';
import { matchVariant, parseVariants, resolveUrl } from './manifest';
import { parseMediaPlaylistMarkers } from './markers';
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
    let latencyState: LatencyLevel = 'ok';
    const nativeEstimate = Platform.OS !== 'web';

    s.log('load', `Load ${url}`);
    s.setProps({ engine: Platform.OS === 'web' ? (player.engine ?? 'web') : `expo-video · ${Platform.OS === 'ios' ? 'AVPlayer' : 'ExoPlayer'}` });


    // Master playlist: variant ladder. Works on every platform because it's
    // a plain fetch; hls.js also reports levels on web (handled below).
    fetchHLSManifest(url)
      .then((res) => {
        if (cancelled) return;
        if (res.ok) s.log('manifest', `GET ${url} → ${res.status}`);
        else s.log('error', describeFailure({ kind: 'master playlist', url, code: res.status }), 'error');
        const variants = parseVariants(res.text, url);
        if (variants.length > 0 && s.get().variants.length === 0) {
          s.setVariants(variants);
          s.log('manifest', `${variants.length} variants, ${mbps(variants[variants.length - 1]?.bandwidth)} top`);
        }
        // Native players don't expose the playlists they load, so read ad
        // markers from a media playlist ourselves (web gets them from hls.js).
        if (Platform.OS !== 'web') {
          const media = variants.length ? variants[0].uri : url;
          if (media) watchMarkers(resolveUrl(media, url), res.text.includes('#EXTINF') ? res.text : null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) s.log('error', `Manifest fetch failed: ${e instanceof Error ? e.message : String(e)}`, 'error');
      });

    // Poll a media playlist for markers: once for VOD, every target duration
    // (6 s at most) while live.
    let markerTimer: ReturnType<typeof setTimeout> | null = null;
    const watchMarkers = (mediaUrl: string, firstText: string | null) => {
      const handle = (text: string) => {
        const found = parseMediaPlaylistMarkers(text);
        if (found.length) s.addMarkers(found);
        // Native players don't report their target latency; take it from the
        // playlist the same way they do.
        const target = liveTargetFromPlaylist(text);
        const p = s.get().props;
        if (target && p.latencyTargetSource !== 'hls.js' && (p.latencyTarget !== target.seconds || p.latencyTargetSource !== target.source)) {
          s.setProps({ latencyTarget: target.seconds, latencyTargetSource: target.source });
        }
        const live = !text.includes('#EXT-X-ENDLIST');
        if (live && !cancelled) {
          const td = Number(/#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)/.exec(text)?.[1]) || 6;
          markerTimer = setTimeout(poll, Math.min(6, td) * 1000);
        }
      };
      const poll = () => {
        fetch(mediaUrl)
          .then((r) => r.text())
          .then((t) => !cancelled && handle(t))
          .catch(() => {
            // a failed refresh is retried on the next tick for live, ignored for VOD
          });
      };
      if (firstText) handle(firstText);
      else poll();
    };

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

    // Startup: time from load to the first of readyToPlay, playing, or the
    // playhead moving. On Android the readyToPlay event can arrive before this
    // effect subscribes, so the other two are fallbacks.
    const markStarted = () => {
      if (startupLogged) return;
      startupLogged = true;
      s.setProps({ startupMs: Date.now() - loadAt });
    };

    on('playingChange', ({ isPlaying }: { isPlaying: boolean }) => {
      playing = isPlaying;
      if (isPlaying) markStarted();
      s.log(isPlaying ? 'play' : 'pause', isPlaying ? 'Playing' : 'Paused');
    });

    on('statusChange', ({ status, error }: { status: string; error?: { message?: string } }) => {
      const t = s.now();
      if (status === 'readyToPlay') {
        ready = true;
        markStarted();
        const done = s.endStall(t);
        if (done && done.end !== null) s.log('stall', `Resumed after ${(done.end - done.start).toFixed(2)} s`);
      } else if (status === 'loading' && ready && playing) {
        // Buffering after playback had started: that's a stall.
        s.startStall(t);
        s.log('stall', 'Buffer empty, stalled', 'error');
      } else if (status === 'error') {
        // On Android the player's message is generic ("Source error"); the
        // failed request logged just before says what actually went wrong.
        const recent = lastFailure && Date.now() - lastFailure.at < 30_000 ? lastFailure.text : null;
        const raw = error?.message ?? 'Player error';
        s.log('error', recent && Platform.OS !== 'web' ? `Playback failed: ${recent}` : raw, 'error');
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
      // The web player only knows its engine and CMCD state once hls.js is attached.
      if (Platform.OS === 'web') s.setProps({ engine: player.engine || 'web', cmcd: !!player.cmcdEnabled });
    });

    // Dropped frames as marks on the timeline: the player only reports a
    // running total, so record how much it grew since the last reading.
    // The total goes back to 0 when the player reloads the source.
    let lastDropped: number | null = null;
    let dropsLogged = 0;
    const noteDropped = (total: number) => {
      if (lastDropped !== null && total > lastDropped) {
        const count = total - lastDropped;
        s.addDrop({ t: s.now(), count });
        // A burst is worth a line in Events; a frame here and there isn't.
        if (count >= 5 && dropsLogged < 50) {
          dropsLogged++;
          s.log('status', `Dropped ${count} frames`, 'warn');
        }
      }
      lastDropped = total;
    };

    on('timeUpdate', ({ currentTime, bufferedPosition, currentOffsetFromLive, currentLiveTimestamp, targetOffsetFromLive }: { currentTime: number; bufferedPosition: number; currentOffsetFromLive?: number | null; currentLiveTimestamp?: number | null; targetOffsetFromLive?: number | null }) => {
      // Web (hls.js) reports the target it's holding; it rises after stalls.
      if (typeof targetOffsetFromLive === 'number' && Number.isFinite(targetOffsetFromLive) && targetOffsetFromLive > 0) {
        const rounded = Math.round(targetOffsetFromLive * 10) / 10;
        if (s.get().props.latencyTarget !== rounded) s.setProps({ latencyTarget: rounded, latencyTargetSource: 'hls.js' });
      }
      const props = s.get().props;
      if (currentTime > 0) markStarted();
      // videoTrackChange can also fire before we subscribe; read the track
      // directly until we have a bitrate.
      if (!props.bitrate && Platform.OS !== 'web') {
        const vt = (player as { videoTrack?: { bitrate?: number | null; size?: { width: number; height: number } } | null }).videoTrack;
        if (vt?.bitrate) {
          s.setProps({ bitrate: vt.bitrate, width: vt.size?.width ?? props.width, height: vt.size?.height ?? props.height });
          lastVariant = matchVariant(s.get().variants, vt.bitrate, vt.size?.height) ?? lastVariant;
        }
      }
      const now = Date.now();
      let estThroughput: number | null = null;
      if (nativeEstimate && prevBuffered && props.bitrate) {
        const added = (bufferedPosition ?? 0) - prevBuffered.end;
        const dt = (now - prevBuffered.at) / 1000;
        if (added > 0 && dt > 0.1) estThroughput = (added * props.bitrate) / dt;
      }
      prevBuffered = { at: now, end: bufferedPosition ?? 0 };
      const latency = typeof currentOffsetFromLive === 'number' && Number.isFinite(currentOffsetFromLive) ? currentOffsetFromLive : null;
      // Note on the Events tab when the player falls well behind its target,
      // and when it's back. Only the far end logs, so normal wobble stays quiet.
      // A drop back to "warn" keeps the bad state, so it logs once per episode.
      const level = latencyLevel(latency, props.latencyTarget);
      if (latency !== null) {
        if (level === 'bad' && latencyState !== 'bad') {
          s.log('status', `Fell ${latency.toFixed(1)} s behind live (target ${props.latencyTarget} s)`, 'warn');
          latencyState = 'bad';
        } else if (latencyState === 'bad' && level === 'ok') {
          s.log('status', `Back to ${latency.toFixed(1)} s behind live`);
          latencyState = 'ok';
        } else if (latencyState !== 'bad') {
          latencyState = level;
        }
      }
      s.addSample({
        t: s.now(),
        mediaTime: currentTime,
        buffer: Math.max(0, (bufferedPosition ?? 0) - currentTime),
        bitrate: props.bitrate,
        variant: lastVariant,
        estThroughput,
        latency,
        liveTs: typeof currentLiveTimestamp === 'number' && Number.isFinite(currentLiveTimestamp) ? currentLiveTimestamp : null,
      });
      const q = player.playbackQuality as { dropped: number; total: number } | null | undefined;
      if (q && q.total !== props.totalFrames) s.setProps({ droppedFrames: q.dropped, totalFrames: q.total });
      if (q) noteDropped(q.dropped);
    });

    // Web-only (hls.js) events.
    on('levelsParsed', ({ levels }: { levels: { bandwidth: number; width: number | null; height: number | null; codecs: string | null; frameRate: number | null; audioGroup?: string | null }[] }) => {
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

    on('segmentLoaded', (d: { sn: number | string; url: string; level: number; bytes: number; ttfbMs: number; loadMs: number; duration: number; startedAt: number; cmcd?: Record<string, string | true> | null }) => {
      const t = (d.startedAt - s.get().startedAt) / 1000;
      s.addSegment({ t, sn: d.sn, url: d.url, variant: d.level, bytes: d.bytes, ttfbMs: d.ttfbMs, loadMs: d.loadMs, duration: d.duration, cmcd: d.cmcd ?? null });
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

    // Web (hls.js): keyframes read from each video chunk as it's buffered.
    const notIndependent = new Set<number>();
    on('keyframes', (d: { sn: number | string; level: number; start: number; end: number; frames: number; keyframes: number[]; independent: boolean }) => {
      s.addFrames({ sn: d.sn, variant: d.level, start: d.start, end: d.end, frames: d.frames, keyframes: d.keyframes, independent: d.independent });
      if (!d.independent && !notIndependent.has(d.level)) {
        notIndependent.add(d.level);
        s.log('segment', `Segment ${d.sn} (variant ${d.level}) doesn't start on a keyframe, so it can't be decoded on its own`, 'warn');
      }
    });

    on('markers', ({ markers }: { markers: import('./types').Marker[] }) => s.addMarkers(markers));

    on('hlsError', ({ fatal, details, message }: { fatal: boolean; details: string; message?: string }) => {
      // Fatal errors also come through statusChange with the same message.
      if (fatal) return;
      s.log('error', `${message ?? details} (${details})`, 'warn');
    });

    // Android (patched expo-video): failed requests with URL and HTTP status.
    // ExoPlayer retries, so log each URL once, and keep the last failure to
    // explain the playback error that may follow.
    const failedUrls = new Set<string>();
    let lastFailure: { at: number; text: string } | null = null;
    on('loadError', (d: { url: string; kind: string; responseCode: number | null; message: string; canceled: boolean }) => {
      if (d.canceled) return;
      const kind = (['playlist', 'segment', 'init segment', 'license'].includes(d.kind) ? d.kind : 'request') as RequestKind;
      const text = describeFailure({ kind: kind === 'playlist' && d.url === url ? 'master playlist' : kind, url: d.url, code: d.responseCode, detail: d.message });
      lastFailure = { at: Date.now(), text };
      if (failedUrls.has(d.url)) return;
      failedUrls.add(d.url);
      s.log('error', text, 'warn');
    });

    // Android (patched expo-video): decoder frame counters.
    on('frameStats', ({ rendered, dropped, skipped }: { rendered: number; dropped: number; skipped: number }) => {
      const p = s.get().props;
      const total = rendered + dropped + skipped;
      if (p.totalFrames !== total || p.droppedFrames !== dropped) s.setProps({ droppedFrames: dropped, totalFrames: total });
      noteDropped(dropped);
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
      if (markerTimer) clearTimeout(markerTimer);
      subs.forEach((x) => x?.remove());
      try {
        player.pause();
      } catch {
        // player may already be released
      }
    };
  }, [player, url]);
}
