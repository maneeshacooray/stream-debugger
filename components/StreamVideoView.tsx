// Native (iOS/Android): expo-video's own view, plus the optional enhance
// pass. See StreamVideoView.web.tsx for the web-specific renderer.
import { VideoView, type VideoViewProps } from 'expo-video';
import React, { useEffect } from 'react';
import { Platform } from 'react-native';

import { ENHANCE_SHARPNESS, type EnhanceLevel, reportEnhanceStatus } from '@/features/enhance/store';

type Props = VideoViewProps & {
  // Display-only sharpen and upscale pass (features/enhance). Off unless set.
  // Android applies it as an ExoPlayer video effect (see the expo-video
  // patch); iOS ignores it.
  enhance?: EnhanceLevel;
};

type EnhanceablePlayer = {
  setEnhance?: (sharpness: number) => void;
  addListener?: (event: string, cb: (payload: { message?: string }) => void) => { remove: () => void };
};

export function StreamVideoView({ enhance, ...props }: Props) {
  const player = props.player as unknown as EnhanceablePlayer | null;

  useEffect(() => {
    if (Platform.OS !== 'android' || enhance === undefined || !player) return;
    if (typeof player.setEnhance !== 'function') {
      if (enhance !== 'off') reportEnhanceStatus({ failed: true, reason: 'This build has no enhance support' });
      return;
    }
    try {
      // A negative value turns the effect off.
      player.setEnhance(enhance === 'off' ? -1 : ENHANCE_SHARPNESS[enhance]);
      reportEnhanceStatus({ failed: false });
    } catch (err) {
      reportEnhanceStatus({ failed: true, reason: err instanceof Error ? err.message : String(err) });
    }
  }, [player, enhance]);

  // The patch drops the effect and keeps playing if the GPU can't run it.
  useEffect(() => {
    if (Platform.OS !== 'android' || !player?.addListener) return;
    const sub = player.addListener('enhanceFailed', (e) => {
      reportEnhanceStatus({ failed: true, reason: e?.message || 'The GPU could not run it' });
    });
    return () => sub.remove();
  }, [player]);

  return <VideoView {...props} />;
}
