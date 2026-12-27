import type { Marker, MarkerKind } from './types';

// Ad break and timed-metadata markers from HLS media playlists:
// EXT-X-DATERANGE (SCTE-35 OUT/IN/CMD and HLS interstitials) and the common
// non-standard EXT-X-CUE-OUT / EXT-X-CUE-IN tags.

export function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out[m[1]] = m[2].startsWith('"') ? m[2].slice(1, -1) : m[2];
  return out;
}

const LABEL: Record<MarkerKind, string> = {
  interstitial: 'Interstitial',
  'scte35-out': 'Ad break (SCTE-35 out)',
  'scte35-in': 'Ad end (SCTE-35 in)',
  'scte35-cmd': 'SCTE-35 command',
  'cue-out': 'Ad break (CUE-OUT)',
  'cue-in': 'Ad end (CUE-IN)',
  daterange: 'DATERANGE',
};

export function dateRangeKind(attrs: Record<string, string>): MarkerKind {
  if (attrs.CLASS === 'com.apple.hls.interstitial') return 'interstitial';
  if ('SCTE35-OUT' in attrs) return 'scte35-out';
  if ('SCTE35-IN' in attrs) return 'scte35-in';
  if ('SCTE35-CMD' in attrs) return 'scte35-cmd';
  return 'daterange';
}

export function markerFromDateRange(attrs: Record<string, string>, mediaTime: number | null): Marker {
  const kind = dateRangeKind(attrs);
  const pdt = attrs['START-DATE'] ? Date.parse(attrs['START-DATE']) : NaN;
  const dur = Number(attrs.DURATION ?? attrs['PLANNED-DURATION']);
  return {
    id: `dr:${attrs.ID ?? attrs['START-DATE'] ?? Math.random()}:${kind}`,
    kind,
    label: kind === 'daterange' ? `DATERANGE ${attrs.CLASS ?? attrs.ID ?? ''}`.trim() : LABEL[kind],
    mediaTime,
    pdt: Number.isFinite(pdt) ? pdt : null,
    duration: Number.isFinite(dur) ? dur : null,
  };
}

export function cueMarker(tag: string, value: string | undefined, seq: number, mediaTime: number | null, pdt: number | null): Marker | null {
  const t = tag.replace(/^#/, '');
  if (t !== 'EXT-X-CUE-OUT' && t !== 'EXT-X-CUE-IN') return null;
  const kind: MarkerKind = t === 'EXT-X-CUE-OUT' ? 'cue-out' : 'cue-in';
  let duration: number | null = null;
  if (kind === 'cue-out' && value) {
    const n = Number(value.includes('=') ? parseAttrs(value).DURATION : value);
    duration = Number.isFinite(n) ? n : null;
  }
  return { id: `cue:${kind}:${seq}`, kind, label: LABEL[kind], mediaTime, pdt, duration };
}

/**
 * Parse markers out of a media playlist. Media times count from the first
 * segment of this playlist; program date-times come from the playlist when
 * present, which is what lets live markers line up after a refresh.
 */
export function parseMediaPlaylistMarkers(text: string): Marker[] {
  const out: Marker[] = [];
  let seq = 0;
  let mediaTime = 0;
  let pdt: number | null = null;
  let anchor: { pdt: number; media: number } | null = null;
  const pending: string[] = [];

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      seq = Number(line.split(':')[1]) || 0;
    } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      const d = Date.parse(line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length));
      if (Number.isFinite(d)) {
        pdt = d;
        anchor = { pdt: d, media: mediaTime };
      }
    } else if (line.startsWith('#EXT-X-DATERANGE:')) {
      pending.push(line);
    } else if (line.startsWith('#EXT-X-CUE-OUT') || line.startsWith('#EXT-X-CUE-IN')) {
      const [tag, ...rest] = line.split(':');
      const m = cueMarker(tag, rest.join(':') || undefined, seq, mediaTime, pdt);
      if (m) out.push(m);
    } else if (line.startsWith('#EXTINF:')) {
      const d = parseFloat(line.slice(8));
      if (Number.isFinite(d)) {
        mediaTime += d;
        if (pdt !== null) pdt += d * 1000;
      }
    } else if (!line.startsWith('#')) {
      seq += 1;
    }
  }

  // DATERANGEs are placed by their START-DATE, which needs a PDT anchor.
  for (const line of pending) {
    const attrs = parseAttrs(line.slice('#EXT-X-DATERANGE:'.length));
    const m = markerFromDateRange(attrs, null);
    if (m.pdt !== null && anchor) m.mediaTime = anchor.media + (m.pdt - anchor.pdt) / 1000;
    out.push(m);
  }
  return out;
}

/** Parse a CMCD query value ("bl=21300,br=3200,ot=v,sid=\"6e2f\"") into keys. */
export function parseCmcd(value: string): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (const part of value.split(',')) {
    if (!part) continue;
    const i = part.indexOf('=');
    if (i < 0) out[part] = true;
    else out[part.slice(0, i)] = part.slice(i + 1).replace(/^"|"$/g, '');
  }
  return out;
}

/** Split a request URL into the URL without its CMCD param and the parsed CMCD keys. */
export function splitCmcdUrl(url: string): { url: string; cmcd: Record<string, string | true> | null } {
  const q = url.indexOf('?');
  if (q < 0) return { url, cmcd: null };
  const params = url.slice(q + 1).split('&');
  let cmcd: Record<string, string | true> | null = null;
  const kept: string[] = [];
  for (const p of params) {
    if (p.startsWith('CMCD=')) cmcd = parseCmcd(decodeURIComponent(p.slice(5)));
    else kept.push(p);
  }
  return { url: kept.length ? `${url.slice(0, q)}?${kept.join('&')}` : url.slice(0, q), cmcd };
}
