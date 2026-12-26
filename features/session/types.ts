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
}

export interface Stall {
  start: number; // seconds since session start
  end: number | null; // null while still stalled
}

export type EventKind = 'load' | 'play' | 'pause' | 'status' | 'abr' | 'stall' | 'segment' | 'error' | 'manifest';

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
}

export interface Session {
  url: string;
  startedAt: number; // epoch ms
  variants: Variant[];
  samples: Sample[];
  segments: SegmentLoad[];
  stalls: Stall[];
  events: SessionEvent[];
  props: PlayerProps;
}
