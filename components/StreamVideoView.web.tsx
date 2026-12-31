import { ENHANCE_SHARPNESS, type EnhanceLevel, reportEnhanceStatus } from '@/features/enhance/store';
import { WebEnhancer } from '@/features/enhance/webgl';
import type { WebStreamVideoPlayer } from '@/hooks/useStreamVideoPlayer.web';
import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';

type ContentFit = 'contain' | 'cover' | 'fill' | 'none' | 'scale-down';

type StreamVideoViewProps = {
  style?: any;
  player: WebStreamVideoPlayer | null;
  contentFit?: ContentFit;
  // Uses the browser's own native <video controls> chrome rather than a
  // custom-built bar — it's the browser's well-tested UI, and it avoids
  // the whole class of bug where a custom DOM control layer competes with
  // react-native-gesture-handler for pointer events (see ZoomableVideo in
  // the player screens, which only mounts its GestureDetector while zoom is
  // actually active so it can't intercept these controls otherwise).
  nativeControls?: boolean;
  allowsPictureInPicture?: boolean;
  // Accepted for API parity with expo-video's VideoView; fullscreen is left
  // to the browser's native <video> controls on web.
  fullscreenOptions?: { enable?: boolean };
  // Android only (TextureView vs SurfaceView); ignored on web.
  surfaceType?: 'textureView' | 'surfaceView';
  // Display-only sharpen and upscale pass (features/enhance). Off unless set.
  enhance?: EnhanceLevel;
};

// Fades the canvas out over the browser's control bar while it can be
// showing (pointer over the player, or paused), so the controls stay visible.
const CONTROLS_MASK = 'linear-gradient(to bottom, #000 calc(100% - 64px), transparent calc(100% - 40px))';

// Renders the real <video> element a WebStreamVideoPlayer attaches hls.js
// to. Kept deliberately close to expo-video's <VideoView> prop surface so
// the two call sites in the player screens don't need platform branching.
/**
 * Performance optimization: StreamVideoView is wrapped in React.memo to prevent
 * unnecessary component re-renders when parent components update during playback
 * or log updates. Wrapper div and video inline styles are memoized with useMemo
 * to eliminate repeated StyleSheet.flatten() evaluations and object allocations.
 */
export const StreamVideoView = memo(function StreamVideoView({
  style,
  player,
  contentFit = 'contain',
  nativeControls = true,
  allowsPictureInPicture,
  enhance = 'off',
}: StreamVideoViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const enhancer = useRef<WebEnhancer | null>(null);
  const [failed, setFailed] = useState(false);
  const [controlsUp, setControlsUp] = useState(true);
  const enhancing = enhance !== 'off' && !failed;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !player) return;
    player.attach(video);
    return () => player.detach(video);
  }, [player]);

  // A new stream gets a fresh try at the enhance pass.
  useEffect(() => {
    setFailed(false);
  }, [player]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!enhancing || !canvas || !video) return;
    let e: WebEnhancer;
    try {
      e = new WebEnhancer(canvas, video);
    } catch (err) {
      reportEnhanceStatus({ failed: true, reason: err instanceof Error ? err.message : String(err) });
      setFailed(true);
      return;
    }
    e.onFail = (reason) => {
      reportEnhanceStatus({ failed: true, reason });
      setFailed(true);
    };
    reportEnhanceStatus({ failed: false });
    enhancer.current = e;
    return () => {
      e.destroy();
      enhancer.current = null;
    };
  }, [enhancing, player]);

  useEffect(() => {
    if (enhancer.current) {
      enhancer.current.sharpness = ENHANCE_SHARPNESS[enhance];
      enhancer.current.invalidate();
    }
    // player: a new stream builds a new enhancer, which needs the level too.
  }, [enhance, enhancing, player]);

  // Track when the browser's control bar may be showing: pointer over the
  // player (or a recent touch), or paused.
  useEffect(() => {
    const video = videoRef.current;
    if (!enhancing || !video) return;
    let hover = false;
    let touchTimer: ReturnType<typeof setTimeout> | undefined;
    const update = () => setControlsUp(hover || video.paused);
    const enter = () => {
      hover = true;
      update();
    };
    const leave = () => {
      hover = false;
      update();
    };
    const touch = () => {
      hover = true;
      update();
      clearTimeout(touchTimer);
      touchTimer = setTimeout(leave, 3000);
    };
    const wrap = video.parentElement;
    wrap?.addEventListener('mouseenter', enter);
    wrap?.addEventListener('mouseleave', leave);
    wrap?.addEventListener('touchstart', touch, { passive: true });
    video.addEventListener('play', update);
    video.addEventListener('pause', update);
    update();
    return () => {
      clearTimeout(touchTimer);
      wrap?.removeEventListener('mouseenter', enter);
      wrap?.removeEventListener('mouseleave', leave);
      wrap?.removeEventListener('touchstart', touch);
      video.removeEventListener('play', update);
      video.removeEventListener('pause', update);
    };
  }, [enhancing]);

  const divStyle = useMemo(() => {
    const flatStyle = StyleSheet.flatten(style) || {};
    return {
      ...flatStyle,
      position: flatStyle.position ?? 'relative',
      overflow: 'hidden',
    };
  }, [style]);

  const videoStyle = useMemo(() => {
    return {
      position: 'absolute' as const,
      inset: 0,
      width: '100%',
      height: '100%',
      display: 'block',
      objectFit: contentFit === 'fill' ? ('fill' as const) : contentFit,
      objectPosition: 'center',
      backgroundColor: '#000',
    };
  }, [contentFit]);

  return (
    <div style={divStyle}>
      <video
        ref={videoRef}
        style={videoStyle}
        controls={nativeControls}
        disablePictureInPicture={allowsPictureInPicture === false}
        playsInline
      />
      {enhancing && (
        <canvas
          ref={canvasRef}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            display: 'block',
            pointerEvents: 'none',
            backgroundColor: '#000',
            ...(nativeControls && controlsUp ? { maskImage: CONTROLS_MASK, WebkitMaskImage: CONTROLS_MASK } : null),
          }}
        />
      )}
    </div>
  );
});
