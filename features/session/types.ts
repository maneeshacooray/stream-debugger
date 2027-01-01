// Shared types for a recorded playback session. Everything the Tracks
// screen draws comes from one of these lists, so the timeline, the tables
// and the export all agree with each other.

export interface Variant {
  index: number;
  bandwidth: number; // bits per second, from EXT-X-STREAM-INF BANDWIDTH
  width: number | null;
  height: number | null;
  codecs: string | null;
  frameRate: number | null;
  /** Media playlist URI from the master playlist, resolved. */
  uri?: string;
  /** AUDIO group from EXT-X-STREAM-INF: audio comes from a separate rendition. */
  audioGroup?: string | null;
}

/** One periodic sample, taken on every player timeUpdate (about 2 Hz). */
export interface Sample {
  t: number; // seconds since the session started (wall clock)
  mediaTime: number; // player currentTime
  buffer: number; // seconds of media buffered ahead of the playhead
  bitrate: number | null; // bitrate of the variant playing now
  variant: number | null; // index into Session.variants when known
  /**
   * Native players don't report requests, so throughput there is estimated
   * from how fast the buffered end grows: media seconds added × bitrate over
   * wall time. Only set while the buffer is growing. Null on web.
   */
  estThroughput: number | null;
  /** Seconds behind the live edge (live streams only). */
  latency: number | null;
  /** Program date-time of the playhead, epoch ms, when the stream has EXT-X-PROGRAM-DATE-TIME. */
  liveTs: number | null;
}

/** A media segment download. Only the web player (hls.js) reports these. */
export interface SegmentLoad {
  t: number; // request start, seconds since session start
  sn: number | string;
  url: string;
  variant: number | null;
  bytes: number;
  ttfbMs: number | null; // null where the player doesn't report first byte (Android)
  loadMs: number; // request start to last byte
  duration: number; // media duration of the segment, seconds
  /** CMCD keys sent with this request (web, when CMCD is on in settings). */
  cmcd?: Record<string, string | true> | null;
}

export type MarkerKind = 'interstitial' | 'scte35-out' | 'scte35-in' | 'scte35-cmd' | 'cue-out' | 'cue-in' | 'daterange';

/** An ad break or other timed metadata from the media playlist. */
export interface Marker {
  id: string;
  kind: MarkerKind;
  label: string;
  /** Media time of the start, seconds, when known. */
  mediaTime: number | null;
  /** Program date-time of the start, epoch ms, when known. */
  pdt: number | null;
  duration: number | null;
}

/**
 * Frames in one chunk of video appended to the buffer, read from its fMP4
 * sample table. Only the web player (hls.js) hands us the bytes.
 */
export interface SegmentFrames {
  sn: number | string;
  variant: number | null;
  /** Media time of the chunk's first and last decode time, seconds. */
  start: number;
  end: number;
  frames: number;
  /** Media times of the keyframes (sync samples), seconds. */
  keyframes: number[];
  /** Whether the chunk starts on a keyframe. One that doesn't can't be decoded on its own. */
  independent: boolean;
}

/** Frames the decoder dropped since the previous sample. */
export interface FrameDrop {
  t: number; // seconds since session start
  count: number;
}

export interface Stall {
  start: number; // seconds since session start
  end: number | null; // null while still stalled
}

export type EventKind = 'load' | 'play' | 'pause' | 'status' | 'abr' | 'stall' | 'segment' | 'error' | 'manifest' | 'marker' | 'network';

/** The network throttle from this point on (features/throttle). kbps 0 = off. */
export interface NetworkChange {
  t: number; // seconds since session start
  label: string;
  kbps: number;
  /** Set when the link alternates between kbps and lowKbps every periodS. */
  lowKbps: number | null;
  periodS: number | null;
  rttMs: number;
  lossPct: number;
}

export interface SessionEvent {
  id: number;
  t: number;
  kind: EventKind;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface PlayerProps {
  engine: string;
  videoCodec: string | null;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  audioCodec: string | null;
  bitrate: number | null;
  duration: number | null;
  isLive: boolean;
  startupMs: number | null;
  droppedFrames: number | null;
  totalFrames: number | null;
  /** Whether this load sends CMCD with its requests. */
  cmcd: boolean;
  /** Latency the player aims to hold behind the live edge, seconds (live only). */
  latencyTarget?: number | null;
  /** Where latencyTarget came from: hls.js, PART-HOLD-BACK, HOLD-BACK or 3 × target duration. */
  latencyTargetSource?: string | null;
}

export interface Session {
  url: string;
  startedAt: number; // epoch ms
  variants: Variant[];
  samples: Sample[];
  segments: SegmentLoad[];
  stalls: Stall[];
  events: SessionEvent[];
  markers: Marker[];
  /** Network throttle changes. Missing in sessions exported before it existed. */
  network?: NetworkChange[];
  frames: SegmentFrames[];
  drops: FrameDrop[];
  props: PlayerProps;
}
