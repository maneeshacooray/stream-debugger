// Native (iOS/Android) implementation: expo-video already plays HLS
// natively via AVPlayer/ExoPlayer, so this is a thin passthrough.
// See useStreamVideoPlayer.web.ts for the web-specific implementation,
// which plays HLS through hls.js.
export { useVideoPlayer as useStreamVideoPlayer } from 'expo-video';
