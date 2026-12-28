import type { Variant } from './types';

// Minimal master-playlist parser for the variant ladder. The full playlist
// view still lives in components/StreamMetadata.tsx; this only needs the
// numbers the timeline and the ladder table use.

function attr(attrs: string, key: string): string | null {
  const re = new RegExp(`(?:^|,)${key}=("[^"]*"|[^,]*)`);
  const m = re.exec(attrs);
  if (!m) return null;
  const v = m[1];
  return v.startsWith('"') ? v.slice(1, -1) : v;
}

export function parseVariants(text: string, baseUrl?: string): Variant[] {
  const out: Variant[] = [];
  let expectUri = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (expectUri && line && !line.startsWith('#')) {
      expectUri = false;
      const last = out[out.length - 1];
      if (last) last.uri = resolveUrl(line, baseUrl);
      continue;
    }
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    expectUri = true;
    const attrs = line.slice('#EXT-X-STREAM-INF:'.length);
    const bw = Number(attr(attrs, 'BANDWIDTH'));
    const res = attr(attrs, 'RESOLUTION');
    const fr = attr(attrs, 'FRAME-RATE');
    let width: number | null = null;
    let height: number | null = null;
    if (res) {
      const [w, h] = res.split('x').map(Number);
      if (Number.isFinite(w) && Number.isFinite(h)) {
        width = w;
        height = h;
      }
    }
    out.push({
      index: out.length,
      bandwidth: Number.isFinite(bw) ? bw : 0,
      width,
      height,
      codecs: attr(attrs, 'CODECS'),
      frameRate: fr ? Number(fr) : null,
      audioGroup: attr(attrs, 'AUDIO'),
    });
  }
  return out;
}

// Manual resolution: React Native's URL polyfill doesn't support relative
// resolution on every platform.
export function resolveUrl(uri: string, base?: string): string {
  if (!base || /^[a-z]+:\/\//i.test(uri)) return uri;
  const origin = /^[a-z]+:\/\/[^/]+/i.exec(base)?.[0] ?? '';
  if (uri.startsWith('//')) return (/^[a-z]+:/i.exec(base)?.[0] ?? 'https:') + uri;
  if (uri.startsWith('/')) return origin + uri;
  const path = base.split(/[?#]/)[0];
  return path.slice(0, path.lastIndexOf('/') + 1) + uri;
}

/** Variant whose bandwidth is closest to the given bitrate. */
export function matchVariant(variants: Variant[], bitrate: number | null, height?: number | null): number | null {
  if (variants.length === 0) return null;
  if (height) {
    const byHeight = variants.filter((v) => v.height === height);
    if (byHeight.length === 1) return byHeight[0].index;
  }
  if (!bitrate) return null;
  let best = variants[0];
  for (const v of variants) {
    if (Math.abs(v.bandwidth - bitrate) < Math.abs(best.bandwidth - bitrate)) best = v;
  }
  return best.index;
}

const VIDEO_CODECS = /^(avc1|avc3|hvc1|hev1|dvh1|dvhe|dvav|dva1|av01|vp09|vp08|vp8|vp9|mp4v)/i;
const AUDIO_CODECS = /^(mp4a|ac-3|ec-3|ac-4|opus|flac|fLaC|alac|mp3|dtsc|dtse|dtsx)/i;

export type VariantMedia = 'audio-only' | 'video-only' | 'av' | null;

/**
 * What a variant carries. CODECS decides when present; a variant with video
 * codecs, no audio codec and no AUDIO group is video-only. Without CODECS, a
 * variant with no RESOLUTION is taken as audio-only (what players assume).
 */
export function variantMedia(codecs: string | null | undefined, hasResolution: boolean, audioGroup?: string | null): VariantMedia {
  const list = (codecs ?? '').split(',').map((c) => c.trim()).filter(Boolean);
  if (list.length === 0) return hasResolution ? null : 'audio-only';
  const video = list.some((c) => VIDEO_CODECS.test(c));
  const audio = list.some((c) => AUDIO_CODECS.test(c));
  if (audio && !video) return 'audio-only';
  if (video && !audio && !audioGroup) return 'video-only';
  if (video) return 'av';
  return null;
}

export const VARIANT_MEDIA_LABEL: Record<Exclude<VariantMedia, null | 'av'>, string> = {
  'audio-only': 'audio only',
  'video-only': 'video only',
};
