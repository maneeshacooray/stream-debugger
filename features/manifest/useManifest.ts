import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { fetchHLSManifest } from '@/config/streams';

import { dashSegments, type ManifestInfo, type ManifestLevel, type MediaPlaylistInfo, parseHlsMedia, parseManifest } from './parse';

// Loads the stream's manifest and, for the chosen quality level, its segment
// list. Live playlists refresh on their own clock while the inspector is
// open; nothing runs once it unmounts.

const clampRefresh = (s: number | null | undefined) => Math.min(10, Math.max(2, s ?? 6)) * 1000;

async function getText(url: string, force: boolean): Promise<string> {
  const res = await fetchHLSManifest(url, force);
  if (!res.ok) throw new Error(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`);
  return res.text;
}

export interface ManifestState {
  info: ManifestInfo | null;
  raw: string;
  error: string | null;
  loading: boolean;
  fetchedAt: number | null;
  /** Bumps on every manual refresh, so the level list reloads too. */
  tick: number;
  refresh: () => void;
}

export interface LevelState {
  /** Segment list of the selected level (or of the URL itself when it's a media playlist). */
  media: MediaPlaylistInfo | null;
  mediaRaw: string | null;
  mediaError: string | null;
  mediaUrl: string | null;
}

export function useManifest(url: string): ManifestState {
  const [info, setInfo] = useState<ManifestInfo | null>(null);
  const [raw, setRaw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const forced = useRef(false);

  const refresh = useCallback(() => {
    forced.current = true;
    setTick((n) => n + 1);
  }, []);

  // Top-level manifest. Re-read for live DASH (the MPD itself changes) and
  // for a live media playlist given directly.
  useEffect(() => {
    if (!url) {
      setInfo(null);
      setRaw('');
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = (force: boolean) => {
      setLoading(true);
      getText(url, force)
        .then((text) => {
          if (cancelled) return;
          const parsed = parseManifest(text, url);
          setInfo(parsed);
          setRaw(text);
          setError(null);
          setFetchedAt(Date.now());
          const reload = parsed.live && (parsed.format === 'dash' || parsed.kind === 'media');
          if (reload) timer = setTimeout(() => load(true), clampRefresh(parsed.format === 'dash' ? 4 : parsed.targetDuration));
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          setError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => !cancelled && setLoading(false));
    };
    const force = forced.current;
    forced.current = false;
    load(force);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [url, tick]);

  return { info, raw, error, loading, fetchedAt, tick, refresh };
}

export function useLevelSegments(url: string, manifest: ManifestState, level: ManifestLevel | null): LevelState {
  const { info, fetchedAt, tick } = manifest;
  const [media, setMedia] = useState<MediaPlaylistInfo | null>(null);
  const [mediaRaw, setMediaRaw] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);

  // Segment list for the selected level.
  // A live MPD's refresh rebuilds the level objects; only then does a DASH level count as new.
  const levelKey = level ? `${level.id}|${level.uri ?? ''}|${level.dash ? fetchedAt : ''}` : '';
  useEffect(() => {
    setMediaError(null);
    if (info?.kind === 'media' && info.segments) {
      setMedia({ live: info.live, targetDuration: info.targetDuration, mediaSequence: info.segments[0]?.sn ?? 0, segments: info.segments, total: info.duration ?? 0, warnings: info.warnings });
      setMediaRaw(null);
      return;
    }
    if (!level) {
      setMedia(null);
      setMediaRaw(null);
      return;
    }
    if (level.dash) {
      const ref = level.dash;
      setMediaRaw(null);
      setMedia(dashSegments(ref));
      // Template lists move with the clock on live streams; recompute, no fetch needed.
      if (!ref.dynamic) return;
      const id = setInterval(() => setMedia(dashSegments(ref)), 2000);
      return () => clearInterval(id);
    }
    if (!level.uri) {
      setMedia(null);
      setMediaRaw(null);
      setMediaError('Muxed into the variant stream, so it has no playlist of its own');
      return;
    }
    const uri = level.uri;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = (force: boolean) => {
      getText(uri, force)
        .then((text) => {
          if (cancelled) return;
          const parsed = parseHlsMedia(text, uri);
          setMedia(parsed);
          setMediaRaw(text);
          setMediaError(null);
          if (parsed.live) timer = setTimeout(() => load(true), clampRefresh(parsed.targetDuration));
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          setMediaError(e instanceof Error ? e.message : String(e));
          // Keep trying on live; a blip shouldn't blank the list for good.
          timer = setTimeout(() => load(true), 6000);
        });
    };
    setMedia(null);
    setMediaRaw(null);
    load(false);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // levelKey stands in for level: a new object with the same id and URI is the same level.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levelKey, info?.kind, info?.segments, tick]);

  const mediaUrl = useMemo(() => (info?.kind === 'media' ? url : (level?.uri ?? level?.dash?.baseUrl ?? null)), [info?.kind, url, level]);

  return { media, mediaRaw, mediaError, mediaUrl };
}
