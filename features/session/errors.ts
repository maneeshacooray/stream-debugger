// Plain-language descriptions for player errors, so the event log names the
// request that failed instead of only the player's error code.

export type RequestKind = 'master playlist' | 'playlist' | 'segment' | 'init segment' | 'key' | 'license' | 'request';

export interface RequestFailure {
  kind: RequestKind;
  url: string | null;
  code: number | null;
  /** Player's own text, used when there is no HTTP status. */
  detail?: string | null;
}

const HTTP: Record<number, string> = {
  400: 'bad request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not found',
  410: 'gone',
  429: 'rate limited',
  500: 'server error',
  502: 'bad gateway',
  503: 'unavailable',
  504: 'gateway timeout',
};

function shortUrl(url: string): string {
  const noQuery = url.split('?')[0];
  return noQuery.length > 96 ? `…${noQuery.slice(-95)}` : noQuery;
}

export function describeFailure(f: RequestFailure): string {
  const what = f.kind.charAt(0).toUpperCase() + f.kind.slice(1);
  const status = f.code ? `HTTP ${f.code}${HTTP[f.code] ? ` ${HTTP[f.code]}` : ''}` : f.detail || 'failed';
  return `${what} ${f.code ? 'returned' : 'request'} ${status}${f.url ? ` · ${shortUrl(f.url)}` : ''}`;
}

/** hls.js error details that mean more than their names say. */
export const HLS_ERROR_TEXT: Record<string, string> = {
  bufferAppendNoProgress: 'Buffer append made no progress (MSE accepted data but the buffer did not grow)',
  playlistUnchangedError: 'Live playlist did not change on reload (the origin has stopped updating it)',
  bufferStalledError: 'Playback stalled with an empty buffer',
  bufferNudgeOnStall: 'Nudged the playhead past a stall',
  bufferAppendError: 'Buffer append failed (MSE rejected the data)',
  bufferFullError: 'Buffer full, MSE refused more data',
  bufferSeekOverHole: 'Skipped a gap in the buffer',
  levelEmptyError: 'Playlist has no segments',
  fragGap: 'Segment marked as a gap (EXT-X-GAP)',
  fragParsingError: 'Segment could not be parsed',
  fragDecryptError: 'Segment could not be decrypted',
  manifestParsingError: 'Master playlist could not be parsed',
  manifestIncompatibleCodecsError: 'No variant has codecs this browser can play',
  levelParsingError: 'Media playlist could not be parsed',
  keySystemNoKeys: 'DRM: no keys for this content',
};

/** hls.js errors that the Tracks timeline draws on the Errors track. */
export function isTimelineError(details: string, fatal: boolean): boolean {
  return fatal || details in HLS_ERROR_TEXT || /Error$|Timeout$/.test(details);
}
