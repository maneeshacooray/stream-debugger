import { useIsFocused } from '@react-navigation/native';
import { useEffect, useRef } from 'react';

type Pausable = {
  playing: boolean;
  play(): void;
  pause(): void;
  addListener?: (event: 'playingChange', cb: (e: { isPlaying: boolean }) => void) => { remove: () => void } | undefined;
};

function safely(fn: () => void) {
  try {
    fn();
  } catch {
    // player already released
  }
}

// Stack screens stay mounted under the one on top, so without this a stream
// keeps playing (and downloading segments) behind Settings, Compare or
// Multi-view. Pauses the player while its screen is covered and resumes it on
// return, but only if it was playing when the screen was left. A player that
// tries to start while covered (autoplay after a new URL loads) is held too.
// Going to the background is handled by expo-video itself on native.
// Takes expo-video's VideoPlayer on native and WebStreamVideoPlayer on web.
export function usePauseWhenUnfocused(target: object | null | undefined) {
  const player = target as Pausable | null | undefined;
  const focused = useIsFocused();
  const resume = useRef(false);

  useEffect(() => {
    if (!player) return;
    if (focused) {
      if (resume.current) {
        resume.current = false;
        safely(() => player.play());
      }
      return;
    }
    const hold = () =>
      safely(() => {
        if (player.playing) {
          player.pause();
          resume.current = true;
        }
      });
    hold();
    const sub = player.addListener?.('playingChange', (e) => {
      if (e?.isPlaying) hold();
    });
    return () => sub?.remove();
  }, [player, focused]);
}
