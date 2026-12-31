import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, Platform, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { StreamVideoView } from '@/components/StreamVideoView';
import { useEnhanceLevel } from '@/features/enhance/store';

// The player's video with pinch to zoom. Zoom stays where you leave it;
// drag with one finger to look around while zoomed, double-tap (or the
// reset button on the player) to go back to the whole picture.
//
// Native: pinch, pan and double-tap through gesture-handler. Pan and
// double-tap only exist while zoomed, so they never compete with the
// player's own controls at 1×.
// Web: ctrl + scroll, which is also what a trackpad pinch sends. Every
// gesture is off at 1× there (drag only while zoomed), so the browser's
// <video> controls keep their clicks.

const MAX_SCALE = 5;
const FULLSCREEN_OPTIONS = { enable: false };

export interface ZoomHandle {
  reset: () => void;
}

interface Props {
  player: any;
  onZoomChange?: (scale: number) => void;
}

function clampT(t: number, s: number, len: number) {
  'worklet';
  const m = ((s - 1) * len) / 2;
  return Math.min(m, Math.max(-m, t));
}

export const ZoomableVideo = memo(
  forwardRef<ZoomHandle, Props>(function ZoomableVideo({ player, onZoomChange }, ref) {
    const w = useSharedValue(0);
    const h = useSharedValue(0);
    const scale = useSharedValue(1);
    const tx = useSharedValue(0);
    const ty = useSharedValue(0);
    // Point under the fingers at gesture start, in unscaled video coordinates.
    const px = useSharedValue(0);
    const py = useSharedValue(0);
    const startX = useSharedValue(0);
    const startY = useSharedValue(0);
    const startScale = useSharedValue(1);
    const [zoomed, setZoomed] = useState(false);
    const frame = useRef<View>(null);
    const enhance = useEnhanceLevel();

    const report = useCallback(
      (s: number) => {
        setZoomed(s > 1.01);
        onZoomChange?.(s);
      },
      [onZoomChange],
    );

    const reset = useCallback(() => {
      scale.value = withTiming(1, { duration: 180 });
      tx.value = withTiming(0, { duration: 180 });
      ty.value = withTiming(0, { duration: 180 });
      report(1);
    }, [scale, tx, ty, report]);

    useImperativeHandle(ref, () => ({ reset }), [reset]);

    // A new stream starts at 1×.
    useEffect(() => {
      scale.value = 1;
      tx.value = 0;
      ty.value = 0;
      report(1);
    }, [player, scale, tx, ty, report]);

    const onLayout = (e: LayoutChangeEvent) => {
      w.value = e.nativeEvent.layout.width;
      h.value = e.nativeEvent.layout.height;
      // Re-clamp after a size change (rotation, fullscreen).
      tx.value = clampT(tx.value, scale.value, w.value);
      ty.value = clampT(ty.value, scale.value, h.value);
    };

    const gesture = useMemo(() => {
      const pinch = Gesture.Pinch()
        .enabled(Platform.OS !== 'web')
        .onStart((e) => {
          startScale.value = scale.value;
          px.value = (e.focalX - w.value / 2 - tx.value) / scale.value;
          py.value = (e.focalY - h.value / 2 - ty.value) / scale.value;
        })
        .onUpdate((e) => {
          const s = Math.min(MAX_SCALE, Math.max(1, startScale.value * e.scale));
          scale.value = s;
          tx.value = clampT(e.focalX - w.value / 2 - s * px.value, s, w.value);
          ty.value = clampT(e.focalY - h.value / 2 - s * py.value, s, h.value);
        })
        .onEnd(() => {
          if (scale.value < 1.05) {
            scale.value = withTiming(1, { duration: 150 });
            tx.value = withTiming(0, { duration: 150 });
            ty.value = withTiming(0, { duration: 150 });
            runOnJS(report)(1);
          } else {
            runOnJS(report)(scale.value);
          }
        });

      const pan = Gesture.Pan()
        .enabled(zoomed)
        .maxPointers(1)
        .onStart(() => {
          startX.value = tx.value;
          startY.value = ty.value;
        })
        .onUpdate((e) => {
          tx.value = clampT(startX.value + e.translationX, scale.value, w.value);
          ty.value = clampT(startY.value + e.translationY, scale.value, h.value);
        });

      const doubleTap = Gesture.Tap()
        .enabled(zoomed)
        .numberOfTaps(2)
        .onEnd(() => {
          scale.value = withTiming(1, { duration: 180 });
          tx.value = withTiming(0, { duration: 180 });
          ty.value = withTiming(0, { duration: 180 });
          runOnJS(report)(1);
        });

      return Gesture.Race(doubleTap, Gesture.Simultaneous(pinch, pan));
    }, [zoomed, report, scale, tx, ty, px, py, w, h, startX, startY, startScale]);

    // Web: ctrl + wheel / trackpad pinch, zooming around the pointer.
    useEffect(() => {
      if (Platform.OS !== 'web') return;
      const el = frame.current as unknown as HTMLElement | null;
      if (!el || typeof el.addEventListener !== 'function') return;
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const prev = scale.value;
        const s = Math.min(MAX_SCALE, Math.max(1, prev * Math.exp(-e.deltaY * 0.01)));
        const fx = e.clientX - rect.left - rect.width / 2;
        const fy = e.clientY - rect.top - rect.height / 2;
        const p = (fx - tx.value) / prev;
        const q = (fy - ty.value) / prev;
        scale.value = s;
        tx.value = clampT(fx - s * p, s, rect.width);
        ty.value = clampT(fy - s * q, s, rect.height);
        report(s);
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [scale, tx, ty, report]);

    const animated = useAnimatedStyle(() => ({
      transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
    }));

    const video = (
      <Animated.View style={[StyleSheet.absoluteFill, animated]}>
        {player ? (
          <StreamVideoView
            style={StyleSheet.absoluteFill}
            player={player}
            allowsPictureInPicture
            fullscreenOptions={FULLSCREEN_OPTIONS}
            contentFit="contain"
            nativeControls
            // A SurfaceView ignores view transforms on Android, so the
            // zoomed picture would not scale. TextureView follows them.
            surfaceType="textureView"
            enhance={enhance}
          />
        ) : null}
      </Animated.View>
    );

    // The detector stays mounted either way: swapping it in and out would
    // remount the video, which restarts playback on web.
    return (
      <View ref={frame} style={StyleSheet.absoluteFill} onLayout={onLayout} collapsable={false}>
        <GestureDetector gesture={gesture}>
          <View style={StyleSheet.absoluteFill} collapsable={false}>
            {video}
          </View>
        </GestureDetector>
      </View>
    );
  }),
);
