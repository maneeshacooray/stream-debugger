// Manifest inspector model: one shape for HLS and DASH, so the inspector
// draws quality levels and segments the same way for both.
//
// This file has no runtime imports on purpose: it's plain string parsing
// (React Native has no DOMParser for the MPD), and keeping it standalone
// lets it be checked with plain Node.

export type ManifestFormat = 'hls' | 'dash' | 'unknown';
export type LevelKind = 'video' | 'audio' | 'text' | 'other';

export interface ManifestLevel {
  /** Stable id within this manifest: HLS "v3" / "a:aac:en", DASH representation id. */
  id: string;
  kind: LevelKind;
  bandwidth: number; // bits per second, 0 when the manifest doesn't say
  width: number | null;
  height: number | null;
  codecs: string | null;
  frameRate: number | null;
  /** Language or name, for audio and text renditions. */
  label: string | null;
  /** HLS: AUDIO / SUBTITLES group. DASH: adaptation set id. */
  group: string | null;
  /** HLS: the level's media playlist, resolved. Absent for renditions muxed into the variant. */
  uri?: string;
  /** DASH: where to build this representation's segment list from. */
  dash?: DashRepRef;
}

export interface ManifestSegment {
  /** Media sequence number (HLS) or $Number$ (DASH), or the list position. */
  sn: number;
  /** Media time of the start, seconds, from the start of the playlist or period. */
  start: number;
  duration: number;
  uri: string;
  byterange: string | null;
  /** Wall-clock start, epoch ms, from EXT-X-PROGRAM-DATE-TIME or the MPD's availability start. */
  pdt: number | null;
  discontinuity: boolean;
  gap: boolean;
  encrypted: boolean;
}

export interface ManifestInfo {
  format: ManifestFormat;
  /** HLS: master or media playlist. DASH: always "mpd". */
  kind: 'master' | 'media' | 'mpd' | 'unknown';
  live: boolean;
  version: string | null;
  /** Seconds. HLS EXT-X-TARGETDURATION, DASH maxSegmentDuration. */
  targetDuration: number | null;
  /** Seconds, VOD only. */
  duration: number | null;
  levels: ManifestLevel[];
  /** Set when the URL is itself a media playlist (no ladder). */
  segments: ManifestSegment[] | null;
  /** Extra facts worth a row in the summary (low latency, encryption, periods). */
  notes: { k: string; v: string }[];
  /** Reasons the manifest looks wrong, shown in amber. */
  warnings: string[];
}

export interface MediaPlaylistInfo {
  live: boolean;
  targetDuration: number | null;
  mediaSequence: number;
  segments: ManifestSegment[];
  /** Sum of segment durations. */
  total: number;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// shared helpers

/** Same rules as features/session/manifest.ts resolveUrl (kept here so this file stays standalone). */
export function resolveUri(uri: string, base?: string | null): string {
  if (!base || /^[a-z][a-z0-9+.-]*:/i.test(uri)) return uri;
  const origin = /^[a-z]+:\/\/[^/]+/i.exec(base)?.[0] ?? '';
  if (uri.startsWith('//')) return (/^[a-z]+:/i.exec(base)?.[0] ?? 'https:') + uri;
  if (uri.startsWith('/')) return origin + uri;
  const path = base.split(/[?#]/)[0];
  return path.slice(0, path.lastIndexOf('/') + 1) + uri;
}

export function detectFormat(text: string, url = ''): ManifestFormat {
  const head = text.slice(0, 2048).trimStart();
  if (head.startsWith('#EXTM3U')) return 'hls';
  if (/<MPD[\s>]/.test(head) || (/^<\?xml/.test(head) && /<MPD[\s>]/.test(text.slice(0, 8192)))) return 'dash';
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.m3u8') && text.includes('#EXT')) return 'hls';
  if (path.endsWith('.mpd') && text.includes('<MPD')) return 'dash';
  return 'unknown';
}

export function parseManifest(text: string, url: string, now = Date.now()): ManifestInfo {
  const format = detectFormat(text, url);
  if (format === 'hls') return parseHls(text, url);
  if (format === 'dash') return parseMpd(text, url, now);
  return {
    format,
    kind: 'unknown',
    live: false,
    version: null,
    targetDuration: null,
    duration: null,
    levels: [],
    segments: null,
    notes: [],
    warnings: [text.trim() ? 'Not an HLS playlist or a DASH MPD' : 'Empty response'],
  };
}

// ---------------------------------------------------------------------------
// HLS

function attrList(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const v = m[2];
    out[m[1]] = v.startsWith('"') ? v.slice(1, -1) : v;
  }
  return out;
}

function num(v: string | undefined | null): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function res(v: string | undefined): { width: number | null; height: number | null } {
  const [w, h] = (v ?? '').split('x').map(Number);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { width: w, height: h } : { width: null, height: null };
}

function parseHls(text: string, url: string): ManifestInfo {
  const lines = text.split(/\r?\n/);
  const version = lines.find((l) => l.startsWith('#EXT-X-VERSION:'))?.slice(15).trim() ?? null;
  const isMedia = lines.some((l) => l.startsWith('#EXTINF:'));
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));
  const notes: { k: string; v: string }[] = [];
  const warnings: string[] = [];

  if (isMedia && !isMaster) {
    const media = parseHlsMedia(text, url);
    const lowLatency = text.includes('#EXT-X-PART:') || text.includes('#EXT-X-SERVER-CONTROL:');
    if (lowLatency) notes.push({ k: 'Low latency', v: 'parts / server control present' });
    return {
      format: 'hls',
      kind: 'media',
      live: media.live,
      version,
      targetDuration: media.targetDuration,
      duration: media.live ? null : media.total,
      levels: [],
      segments: media.segments,
      notes,
      warnings: media.warnings,
    };
  }

  const levels: ManifestLevel[] = [];
  const renditions: ManifestLevel[] = [];
  let pending: Record<string, string> | null = null;
  let iframes = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (pending && line && !line.startsWith('#')) {
      const r = res(pending.RESOLUTION);
      const codecs = pending.CODECS ?? null;
      levels.push({
        id: `v${levels.length}`,
        // Audio-only variants (no RESOLUTION, audio codecs only) still sit in the ladder.
        kind: !r.height && codecs && !/avc|hvc|hev|av01|vp0?9|dv[ah]/i.test(codecs) ? 'audio' : 'video',
        bandwidth: num(pending.BANDWIDTH) ?? 0,
        ...r,
        codecs,
        frameRate: num(pending['FRAME-RATE']),
        label: null,
        group: pending.AUDIO ?? null,
        uri: resolveUri(line, url),
      });
      pending = null;
      continue;
    }
    if (line.startsWith('#EXT-X-STREAM-INF:')) pending = attrList(line.slice(18));
    else if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) iframes++;
    else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attrList(line.slice(13));
      const type = (a.TYPE ?? '').toUpperCase();
      const kind: LevelKind = type === 'AUDIO' ? 'audio' : type === 'SUBTITLES' || type === 'CLOSED-CAPTIONS' ? 'text' : 'other';
      renditions.push({
        id: `${kind[0]}:${a['GROUP-ID'] ?? ''}:${a.LANGUAGE ?? a.NAME ?? renditions.length}`,
        kind,
        bandwidth: 0,
        width: null,
        height: null,
        codecs: null,
        frameRate: null,
        label: [a.NAME, a.LANGUAGE && a.LANGUAGE !== a.NAME ? a.LANGUAGE : null, a.DEFAULT === 'YES' ? 'default' : null, a.CHANNELS ? `${a.CHANNELS} ch` : null].filter(Boolean).join(' · ') || null,
        group: a['GROUP-ID'] ?? null,
        uri: a.URI ? resolveUri(a.URI, url) : undefined,
      });
    }
  }
  if (pending) warnings.push('Last EXT-X-STREAM-INF has no URI');
  // Highest quality first, like a player's ladder.
  levels.sort((a, b) => b.bandwidth - a.bandwidth || (b.height ?? 0) - (a.height ?? 0));
  if (iframes) notes.push({ k: 'I-frame playlists', v: String(iframes) });
  if (text.includes('#EXT-X-SESSION-KEY')) notes.push({ k: 'Encryption', v: 'session key declared' });
  if (text.includes('#EXT-X-CONTENT-STEERING')) notes.push({ k: 'Content steering', v: 'yes' });
  const missing = levels.filter((l) => !l.bandwidth).length;
  if (missing) warnings.push(`${missing} variant${missing > 1 ? 's' : ''} without BANDWIDTH`);
  const groups = new Set(renditions.filter((r) => r.kind === 'audio').map((r) => r.group));
  const orphan = levels.filter((l) => l.group && !groups.has(l.group)).length;
  if (orphan) warnings.push(`${orphan} variant${orphan > 1 ? 's' : ''} name an AUDIO group that isn't declared`);

  return {
    format: 'hls',
    kind: isMaster ? 'master' : 'unknown',
    // A master playlist doesn't say; the level playlist does once loaded.
    live: false,
    version,
    targetDuration: null,
    duration: null,
    levels: [...levels, ...renditions],
    segments: null,
    notes,
    warnings,
  };
}

export function parseHlsMedia(text: string, url: string): MediaPlaylistInfo {
  const lines = text.split(/\r?\n/);
  let targetDuration: number | null = null;
  let mediaSequence = 0;
  const segments: ManifestSegment[] = [];
  let dur = 0;
  let next = { discontinuity: false, gap: false, byterange: null as string | null, pdt: null as number | null };
  let encrypted = false;
  let lastPdt: { at: number; start: number } | null = null;
  let start = 0;
  let sawInf = false;
  const warnings: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-TARGETDURATION:')) targetDuration = num(line.slice(22));
      else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) mediaSequence = num(line.slice(22)) ?? 0;
      else if (line.startsWith('#EXTINF:')) {
        dur = num(line.slice(8).split(',')[0]) ?? 0;
        sawInf = true;
      } else if (line === '#EXT-X-DISCONTINUITY') next.discontinuity = true;
      else if (line === '#EXT-X-GAP') next.gap = true;
      else if (line.startsWith('#EXT-X-BYTERANGE:')) next.byterange = line.slice(17);
      else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
        const t = Date.parse(line.slice(25));
        next.pdt = Number.isFinite(t) ? t : null;
      } else if (line.startsWith('#EXT-X-KEY:')) encrypted = !/METHOD=NONE/.test(line);
      continue;
    }
    if (!sawInf) continue;
    // PDT carries forward: each segment without its own tag follows the last one.
    let pdt = next.pdt;
    if (pdt != null) lastPdt = { at: pdt, start };
    else if (lastPdt && !next.discontinuity) pdt = lastPdt.at + (start - lastPdt.start) * 1000;
    else if (next.discontinuity) lastPdt = null;
    segments.push({
      sn: mediaSequence + segments.length,
      start,
      duration: dur,
      uri: resolveUri(line, url),
      byterange: next.byterange,
      pdt,
      discontinuity: next.discontinuity,
      gap: next.gap,
      encrypted,
    });
    start += dur;
    sawInf = false;
    next = { discontinuity: false, gap: false, byterange: null, pdt: null };
  }
  const live = !text.includes('#EXT-X-ENDLIST') && !/#EXT-X-PLAYLIST-TYPE:VOD/.test(text);
  if (targetDuration != null) {
    // RFC 8216: EXTINF rounded to the nearest integer must not exceed the target.
    const over = segments.filter((s) => Math.round(s.duration) > (targetDuration as number)).length;
    if (over) warnings.push(`${over} segment${over > 1 ? 's' : ''} longer than the target duration`);
  } else if (segments.length) warnings.push('No EXT-X-TARGETDURATION');
  return { live, targetDuration, mediaSequence, segments, total: start, warnings };
}

// ---------------------------------------------------------------------------
// DASH
//
// A small XML reader: enough for MPD structure (elements and attributes),
// ignoring text content except BaseURL.

interface XNode {
  name: string;
  attrs: Record<string, string>;
  children: XNode[];
  text: string;
}

function decodeEntities(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'amp') return '&';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  });
}

export function parseXml(xml: string): XNode | null {
  const root: XNode = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: XNode[] = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] != null) top.text += m[1];
    else if (m[2]) {
      const name = localName(m[2]);
      // Pop to the matching element; tolerates stray closing tags.
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === name) {
          stack.length = i;
          break;
        }
      }
    } else if (m[3]) {
      const node: XNode = { name: localName(m[3]), attrs: {}, children: [], text: '' };
      const ar = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let a: RegExpExecArray | null;
      while ((a = ar.exec(m[4] ?? ''))) node.attrs[localName(a[1])] = decodeEntities(a[2] ?? a[3] ?? '');
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] != null) top.text += decodeEntities(m[6]);
  }
  return root.children.find((c) => c.name === 'MPD') ?? null;
}

function localName(n: string) {
  const i = n.indexOf(':');
  return i >= 0 && !n.startsWith('xmlns') ? n.slice(i + 1) : n;
}

const kids = (n: XNode | undefined, name: string) => (n ? n.children.filter((c) => c.name === name) : []);
const kid = (n: XNode | undefined, name: string) => (n ? n.children.find((c) => c.name === name) : undefined);

/** ISO 8601 duration (PT1H2M3.5S, P1DT2H) to seconds. */
export function isoDuration(v: string | undefined | null): number | null {
  if (!v) return null;
  const m = /^-?P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const [, y, mo, w, d, h, mi, s] = m.map((x) => (x ? Number(x) : 0));
  return y * 31536000 + mo * 2592000 + w * 604800 + d * 86400 + h * 3600 + mi * 60 + s;
}

/** Everything needed to list one representation's segments later. */
export interface DashRepRef {
  repId: string;
  bandwidth: number;
  baseUrl: string;
  periodStart: number; // seconds
  periodDuration: number | null;
  /** SegmentTemplate / SegmentList / SegmentBase attributes, inner overriding outer. */
  template: Record<string, string> | null;
  timeline: { t: number | null; d: number; r: number }[] | null;
  list: { media: string; mediaRange: string | null }[] | null;
  listAttrs: Record<string, string> | null;
  base: { indexRange: string | null } | null;
  dynamic: boolean;
  availabilityStart: number | null; // epoch ms
  timeShiftBufferDepth: number | null;
  mpdDuration: number | null;
}

function baseOf(n: XNode | undefined, base: string): string {
  const b = kid(n, 'BaseURL');
  const t = b?.text.trim();
  return t ? resolveUri(t, base) : base;
}

function mergeSeg(outer: XNode | undefined, inner: XNode | undefined) {
  if (!outer && !inner) return undefined;
  const attrs = { ...(outer?.attrs ?? {}), ...(inner?.attrs ?? {}) };
  const tl = kid(inner, 'SegmentTimeline') ?? kid(outer, 'SegmentTimeline');
  return { attrs, tl, inner: inner ?? outer };
}

function parseMpd(text: string, url: string, now: number): ManifestInfo {
  const mpd = parseXml(text);
  const warnings: string[] = [];
  const notes: { k: string; v: string }[] = [];
  if (!mpd) {
    return { format: 'dash', kind: 'unknown', live: false, version: null, targetDuration: null, duration: null, levels: [], segments: null, notes, warnings: ['Could not read the MPD XML'] };
  }
  const dynamic = mpd.attrs.type === 'dynamic';
  const mpdDuration = isoDuration(mpd.attrs.mediaPresentationDuration);
  const ast = mpd.attrs.availabilityStartTime ? Date.parse(mpd.attrs.availabilityStartTime) : NaN;
  const tsbd = isoDuration(mpd.attrs.timeShiftBufferDepth);
  const mpdBase = baseOf(mpd, url);
  const periods = kids(mpd, 'Period');
  const levels: ManifestLevel[] = [];

  // A live MPD with several periods: the current one is the last whose start has passed.
  let pStart = 0;
  const periodInfo = periods.map((p, i) => {
    const start = isoDuration(p.attrs.start) ?? pStart;
    const next = periods[i + 1];
    const d = isoDuration(p.attrs.duration) ?? (next?.attrs.start ? (isoDuration(next.attrs.start) as number) - start : mpdDuration != null ? mpdDuration - start : null);
    pStart = start + (d ?? 0);
    return { p, start, duration: d };
  });
  let current = periodInfo[periodInfo.length - 1];
  if (dynamic && Number.isFinite(ast)) {
    const elapsed = (now - ast) / 1000;
    current = periodInfo.filter((x) => x.start <= elapsed).pop() ?? periodInfo[0];
  } else current = periodInfo[0];
  if (periods.length > 1) notes.push({ k: 'Periods', v: `${periods.length}, showing ${dynamic ? 'the current' : 'the first'} (${current?.p.attrs.id ?? periods.indexOf(current?.p as XNode) + 1})` });

  if (current) {
    const pBase = baseOf(current.p, mpdBase);
    for (const as of kids(current.p, 'AdaptationSet')) {
      const asBase = baseOf(as, pBase);
      const mime = as.attrs.mimeType ?? '';
      const ct = as.attrs.contentType ?? mime.split('/')[0];
      const protectedSet = kids(as, 'ContentProtection').length > 0;
      if (protectedSet && !notes.some((n) => n.k === 'Encryption')) notes.push({ k: 'Encryption', v: 'ContentProtection present' });
      for (const rep of kids(as, 'Representation')) {
        const mimeR = rep.attrs.mimeType ?? mime;
        const ctR = ct || mimeR.split('/')[0];
        const kind: LevelKind = ctR === 'video' ? 'video' : ctR === 'audio' ? 'audio' : ctR === 'text' || /vtt|ttml|stpp|wvtt/.test(mimeR + (rep.attrs.codecs ?? as.attrs.codecs ?? '')) ? 'text' : 'other';
        const seg = mergeSeg(kid(as, 'SegmentTemplate'), kid(rep, 'SegmentTemplate'));
        const lst = mergeSeg(kid(as, 'SegmentList'), kid(rep, 'SegmentList'));
        const sb = kid(rep, 'SegmentBase') ?? kid(as, 'SegmentBase');
        const repBase = baseOf(rep, asBase);
        const id = rep.attrs.id ?? `${levels.length}`;
        const w = num(rep.attrs.width ?? as.attrs.width);
        const h = num(rep.attrs.height ?? as.attrs.height);
        const fr = rep.attrs.frameRate ?? as.attrs.frameRate;
        levels.push({
          id,
          kind,
          bandwidth: num(rep.attrs.bandwidth) ?? 0,
          width: w,
          height: h,
          codecs: rep.attrs.codecs ?? as.attrs.codecs ?? null,
          frameRate: fr ? (fr.includes('/') ? Number(fr.split('/')[0]) / Number(fr.split('/')[1]) : Number(fr)) : null,
          label: kind === 'video' ? null : [as.attrs.lang, rep.attrs.audioSamplingRate ? `${Number(rep.attrs.audioSamplingRate) / 1000} kHz` : null].filter(Boolean).join(' · ') || null,
          group: as.attrs.id ?? null,
          dash: {
            repId: id,
            bandwidth: num(rep.attrs.bandwidth) ?? 0,
            baseUrl: repBase,
            periodStart: current.start,
            periodDuration: current.duration,
            template: seg ? seg.attrs : null,
            timeline: seg?.tl ? kids(seg.tl, 'S').map((s) => ({ t: num(s.attrs.t), d: num(s.attrs.d) ?? 0, r: num(s.attrs.r) ?? 0 })) : null,
            list: lst ? kids(lst.inner, 'SegmentURL').map((u) => ({ media: u.attrs.media ?? '', mediaRange: u.attrs.mediaRange ?? null })) : null,
            listAttrs: lst ? lst.attrs : null,
            base: !seg && !lst ? { indexRange: sb?.attrs.indexRange ?? null } : null,
            dynamic,
            availabilityStart: Number.isFinite(ast) ? ast : null,
            timeShiftBufferDepth: tsbd,
            mpdDuration,
          },
        });
      }
    }
  }
  const order: LevelKind[] = ['video', 'audio', 'text', 'other'];
  levels.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.bandwidth - a.bandwidth);

  if (mpd.attrs.profiles) notes.push({ k: 'Profiles', v: mpd.attrs.profiles.split(',').map((p) => p.replace(/^urn:(mpeg:dash:profile:|dvb:dash:profile:)/, '')).join(', ') });
  const mbt = isoDuration(mpd.attrs.minBufferTime);
  if (mbt != null) notes.push({ k: 'Min buffer time', v: `${mbt} s` });
  if (dynamic) {
    const mup = isoDuration(mpd.attrs.minimumUpdatePeriod);
    if (mup != null) notes.push({ k: 'Update period', v: `${mup} s` });
    if (tsbd != null) notes.push({ k: 'Time shift buffer', v: `${tsbd} s` });
    const spd = isoDuration(mpd.attrs.suggestedPresentationDelay);
    if (spd != null) notes.push({ k: 'Suggested delay', v: `${spd} s` });
    if (!Number.isFinite(ast)) warnings.push('Dynamic MPD without availabilityStartTime');
  }
  if (!levels.length) warnings.push('No representations in the period');

  return {
    format: 'dash',
    kind: 'mpd',
    live: dynamic,
    version: mpd.attrs.profiles?.includes('2011') ? 'MPEG-DASH 2011' : null,
    targetDuration: isoDuration(mpd.attrs.maxSegmentDuration),
    duration: dynamic ? null : mpdDuration,
    levels,
    segments: null,
    notes,
    warnings,
  };
}

/** Expand $RepresentationID$, $Number%05d$, $Time$, $Bandwidth$ in a template. */
export function fillTemplate(tpl: string, vars: { RepresentationID: string; Number?: number; Time?: number; Bandwidth: number }): string {
  return tpl.replace(/\$(RepresentationID|Number|Time|Bandwidth|)(?:%0(\d+)d)?\$/g, (all, key: string, width: string | undefined) => {
    if (key === '') return '$';
    const v = vars[key as keyof typeof vars];
    if (v == null) return all;
    const s = String(v);
    return width ? s.padStart(Number(width), '0') : s;
  });
}

const MAX_DASH_SEGMENTS = 2000;

/** The segment list of one DASH representation at time `now`. */
export function dashSegments(ref: DashRepRef, now = Date.now()): MediaPlaylistInfo {
  const warnings: string[] = [];
  const segments: ManifestSegment[] = [];
  // Starts are on the presentation timeline (period start + offset in the
  // period), which is what the player's currentTime reports.
  const push = (sn: number, local: number, duration: number, uri: string, byterange: string | null = null) => {
    const start = ref.periodStart + local;
    const pdt = ref.availabilityStart != null ? ref.availabilityStart + start * 1000 : null;
    segments.push({ sn, start, duration, uri, byterange, pdt, discontinuity: false, gap: false, encrypted: false });
  };

  if (ref.template) {
    const a = ref.template;
    const timescale = num(a.timescale) ?? 1;
    const pto = (num(a.presentationTimeOffset) ?? 0) / timescale;
    const startNumber = num(a.startNumber) ?? 1;
    const media = a.media ?? '';
    const vars = { RepresentationID: ref.repId, Bandwidth: ref.bandwidth };
    if (!media) warnings.push('SegmentTemplate without @media');
    if (ref.timeline) {
      let t = 0;
      let n = startNumber;
      ref.timeline.forEach((s, si) => {
        if (s.t != null) t = s.t;
        let repeat = s.r;
        if (repeat < 0) {
          // r = -1: repeat until the next S@t, the period end, or (live) now.
          // Live lists only segments that are already complete.
          const live = ref.dynamic && ref.availabilityStart != null;
          const nextT = ref.timeline?.[si + 1]?.t;
          const end = nextT != null ? nextT : live ? ((now - (ref.availabilityStart as number)) / 1000 - ref.periodStart + pto) * timescale : ref.periodDuration != null ? (ref.periodDuration + pto) * timescale : t + s.d;
          const fit = (end - t) / s.d;
          repeat = Math.max(0, (live ? Math.floor(fit) : Math.ceil(fit - 1e-9)) - 1);
        }
        for (let i = 0; i <= repeat && segments.length < MAX_DASH_SEGMENTS; i++) {
          push(n, t / timescale - pto, s.d / timescale, resolveUri(fillTemplate(media, { ...vars, Number: n, Time: t }), ref.baseUrl));
          t += s.d;
          n++;
        }
      });
    } else {
      const d = (num(a.duration) ?? 0) / timescale;
      if (!d) {
        warnings.push('SegmentTemplate has neither a timeline nor a duration');
      } else {
        let first = 0;
        let count: number;
        if (ref.dynamic && ref.availabilityStart != null) {
          const elapsed = (now - ref.availabilityStart) / 1000 - ref.periodStart;
          const lastDone = Math.floor(elapsed / d) - 1; // last fully available segment
          const window = ref.timeShiftBufferDepth != null ? Math.max(1, Math.floor(ref.timeShiftBufferDepth / d)) : 10;
          first = Math.max(0, lastDone - window + 1);
          count = Math.max(0, lastDone - first + 1);
        } else {
          const total = ref.periodDuration ?? ref.mpdDuration ?? 0;
          count = Math.ceil(total / d - 1e-6);
        }
        if (count > MAX_DASH_SEGMENTS) {
          first += count - MAX_DASH_SEGMENTS;
          count = MAX_DASH_SEGMENTS;
        }
        for (let i = first; i < first + count; i++) {
          const n = startNumber + i;
          push(n, i * d, d, resolveUri(fillTemplate(media, { ...vars, Number: n, Time: Math.round((i * d + pto) * timescale) }), ref.baseUrl));
        }
      }
    }
  } else if (ref.list) {
    const a = ref.listAttrs ?? {};
    const timescale = num(a.timescale) ?? 1;
    const d = (num(a.duration) ?? 0) / timescale;
    const startNumber = num(a.startNumber) ?? 1;
    ref.list.forEach((s, i) => push(startNumber + i, i * d, d, resolveUri(s.media || ref.baseUrl, ref.baseUrl), s.mediaRange));
    if (!d) warnings.push('SegmentList without @duration');
  } else {
    // SegmentBase: one file, indexed by a sidx box we don't fetch.
    const total = ref.periodDuration ?? ref.mpdDuration ?? 0;
    push(1, 0, total, ref.baseUrl, null);
    warnings.push(`Single-file representation${ref.base?.indexRange ? `, segment index at bytes ${ref.base.indexRange}` : ''}; segments aren't listed in the MPD`);
  }
  const last = segments[segments.length - 1];
  const td = segments.reduce((m, s) => Math.max(m, s.duration), 0);
  return {
    live: ref.dynamic,
    targetDuration: td || null,
    mediaSequence: segments[0]?.sn ?? 0,
    segments,
    total: last ? last.start + last.duration - (segments[0]?.start ?? 0) : 0,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// matching against the running session

/** Strip the query (CMCD, tokens) so a loaded request matches its playlist entry. */
export const bareUrl = (u: string) => u.split(/[?#]/)[0];

/**
 * The manifest level that is playing, from the session's current variant
 * (bandwidth and height) or the player's reported bitrate and height.
 */
export function playingLevel(levels: ManifestLevel[], bitrate: number | null, height: number | null): ManifestLevel | null {
  const video = levels.filter((l) => l.kind === 'video');
  if (!video.length) return null;
  if (height) {
    const same = video.filter((l) => l.height === height);
    if (same.length === 1) return same[0];
    if (same.length > 1 && bitrate) return nearest(same, bitrate);
  }
  return bitrate ? nearest(video, bitrate) : null;
}

function nearest(list: ManifestLevel[], bitrate: number) {
  let best = list[0];
  for (const l of list) if (Math.abs(l.bandwidth - bitrate) < Math.abs(best.bandwidth - bitrate)) best = l;
  // Too far off to be a match (a different ladder, or an audio bitrate).
  return best.bandwidth && Math.abs(best.bandwidth - bitrate) / best.bandwidth > 0.5 ? null : best;
}

/**
 * Index of the segment under the playhead. Wall clock (PDT) wins when both
 * sides have it; VOD falls back to media time. Live streams without PDT are
 * estimated from the distance to the live edge, so `exact` is false there.
 */
export function playingSegment(
  segs: ManifestSegment[],
  at: { mediaTime: number | null; liveTs: number | null; latency: number | null },
  live: boolean,
): { index: number; exact: boolean } | null {
  if (!segs.length) return null;
  const find = (pred: (s: ManifestSegment) => boolean) => segs.findIndex(pred);
  if (at.liveTs != null && segs[0].pdt != null) {
    const i = find((s) => s.pdt != null && at.liveTs! >= s.pdt && at.liveTs! < s.pdt + s.duration * 1000);
    if (i >= 0) return { index: i, exact: true };
  }
  if (!live && at.mediaTime != null) {
    const t = at.mediaTime;
    const i = find((s) => t >= s.start && t < s.start + s.duration);
    if (i >= 0) return { index: i, exact: true };
    if (t >= segs[segs.length - 1].start) return { index: segs.length - 1, exact: true };
    return null;
  }
  if (live && at.latency != null) {
    const last = segs[segs.length - 1];
    const edge = last.start + last.duration;
    const t = edge - at.latency;
    const i = find((s) => t >= s.start && t < s.start + s.duration);
    if (i >= 0) return { index: i, exact: false };
  }
  return null;
}
