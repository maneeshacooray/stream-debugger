import type { SegmentFrames } from './types';

// Keyframes from the fMP4 bytes hls.js appends to the video SourceBuffer.
// hls.js remuxes MPEG-TS into fMP4 and passes fMP4 sources through, so both
// land here as one or more moof+mdat pairs. Each trun sample carries flags;
// a sample whose is_non_sync bit is clear is a keyframe. Times come out as
// offsets in the track's timescale, which the caller maps onto the chunk's
// decode-time range, so the timescale from the init segment isn't needed.

export interface ChunkFrames {
  frames: number;
  /** Decode-time offset of each keyframe from the chunk start, in track ticks. */
  keyTicks: number[];
  /** Total duration of the chunk, in track ticks. */
  totalTicks: number;
}

const NON_SYNC = 0x10000;

function boxes(view: DataView, start: number, end: number, cb: (type: string, body: number, end: number) => void) {
  let p = start;
  while (p + 8 <= end) {
    let size = view.getUint32(p);
    const type = String.fromCharCode(view.getUint8(p + 4), view.getUint8(p + 5), view.getUint8(p + 6), view.getUint8(p + 7));
    let header = 8;
    if (size === 1) {
      if (p + 16 > end) return;
      size = view.getUint32(p + 8) * 2 ** 32 + view.getUint32(p + 12);
      header = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < header || p + size > end) return;
    cb(type, p + header, p + size);
    p += size;
  }
}

interface Traf {
  frames: number;
  keyTicks: number[];
  totalTicks: number;
  hasNonSync: boolean;
}

function readTraf(view: DataView, start: number, end: number): Traf {
  let defDuration: number | null = null;
  let defFlags: number | null = null;
  const out: Traf = { frames: 0, keyTicks: [], totalTicks: 0, hasNonSync: false };
  boxes(view, start, end, (type, p, boxEnd) => {
    if (type === 'tfhd') {
      const flags = view.getUint32(p) & 0xffffff;
      let q = p + 8; // version/flags, track_ID
      if (flags & 0x1) q += 8;
      if (flags & 0x2) q += 4;
      if (flags & 0x8) {
        defDuration = view.getUint32(q);
        q += 4;
      }
      if (flags & 0x10) q += 4;
      if (flags & 0x20 && q + 4 <= boxEnd) defFlags = view.getUint32(q);
    } else if (type === 'trun') {
      const flags = view.getUint32(p) & 0xffffff;
      const count = view.getUint32(p + 4);
      let q = p + 8;
      if (flags & 0x1) q += 4;
      let firstFlags: number | null = null;
      if (flags & 0x4) {
        firstFlags = view.getUint32(q);
        q += 4;
      }
      const perDuration = !!(flags & 0x100);
      const perFlags = !!(flags & 0x400);
      const stride = (perDuration ? 4 : 0) + (flags & 0x200 ? 4 : 0) + (perFlags ? 4 : 0) + (flags & 0x800 ? 4 : 0);
      for (let i = 0; i < count && q + stride <= boxEnd; i++) {
        let r = q;
        let duration = defDuration ?? 1;
        if (perDuration) {
          duration = view.getUint32(r);
          r += 4;
        }
        if (flags & 0x200) r += 4;
        let sampleFlags: number | null = defFlags;
        if (perFlags) sampleFlags = view.getUint32(r);
        else if (i === 0 && firstFlags !== null) sampleFlags = firstFlags;
        // No flags anywhere in the fragment: packagers that leave them to the
        // init segment's trex start every segment on a keyframe, so take the
        // first sample as one and make no claim about the rest.
        const key = sampleFlags === null ? i === 0 && out.frames === 0 : (sampleFlags & NON_SYNC) === 0;
        if (sampleFlags !== null && !key) out.hasNonSync = true;
        if (key) out.keyTicks.push(out.totalTicks);
        out.totalTicks += duration;
        out.frames += 1;
        q += stride;
      }
    }
  });
  return out;
}

/**
 * Read the sample tables of every moof in `data`. Returns null when there is
 * no moof (an init segment, or a container this doesn't understand).
 */
export function parseChunkFrames(data: Uint8Array): ChunkFrames | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let found = false;
  const out: ChunkFrames = { frames: 0, keyTicks: [], totalTicks: 0 };
  boxes(view, 0, data.byteLength, (type, p, end) => {
    if (type !== 'moof') return;
    const trafs: Traf[] = [];
    boxes(view, p, end, (t, q, e) => {
      if (t === 'traf') trafs.push(readTraf(view, q, e));
    });
    if (trafs.length === 0) return;
    // Muxed audio+video: audio samples are all sync, so the video track is
    // the one with non-sync samples. Failing that, take the first.
    const v = trafs.find((x) => x.hasNonSync) ?? trafs[0];
    found = true;
    for (const k of v.keyTicks) out.keyTicks.push(out.totalTicks + k);
    out.totalTicks += v.totalTicks;
    out.frames += v.frames;
  });
  return found ? out : null;
}

/** Keyframe media times for a chunk spanning `start`..`end` seconds. */
export function keyframeTimes(c: ChunkFrames, start: number, end: number): number[] {
  const span = Math.max(0, end - start);
  const total = Math.max(1, c.totalTicks);
  return c.keyTicks.map((k) => start + (k / total) * span);
}

export interface GopGap {
  from: number; // media time of a keyframe, seconds
  to: number; // media time of the next keyframe (or the end of buffered media)
  long: boolean;
}

export interface GopSummary {
  gaps: GopGap[];
  median: number | null;
}

/**
 * Keyframe intervals across contiguous buffered media. A gap is long when it
 * is half again the usual GOP and at least half a second over it: that is
 * what makes a seek or a quality switch wait, and what a stall after a
 * switch often comes down to.
 */
export function summarizeGops(chunks: SegmentFrames[]): GopSummary {
  const sorted = [...chunks].sort((a, b) => a.start - b.start);
  const gaps: { from: number; to: number }[] = [];
  let last: number | null = null;
  let lastEnd: number | null = null;
  for (const c of sorted) {
    // A hole in the buffer (seek, or a gap in a live window) breaks the run.
    if (lastEnd !== null && c.start - lastEnd > 0.25) last = null;
    for (const k of c.keyframes) {
      if (last !== null && k - last > 0.001) gaps.push({ from: last, to: k });
      last = k;
    }
    lastEnd = c.end;
  }
  // Media after the last keyframe counts too once it is longer than a GOP.
  if (last !== null && lastEnd !== null && lastEnd > last) gaps.push({ from: last, to: lastEnd });
  const lens = gaps.slice(0, -1).map((g) => g.to - g.from).sort((a, b) => a - b);
  const median = lens.length ? lens[Math.floor(lens.length / 2)] : null;
  return {
    median,
    gaps: gaps.map((g, i) => {
      const len = g.to - g.from;
      const trailing = i === gaps.length - 1;
      const long = median !== null && len > median * 1.5 && len - median >= 0.5;
      // The trailing gap is still open, so only flag it once it's already long.
      return { ...g, long: trailing ? long && median !== null && len > median * 2 : long };
    }),
  };
}
