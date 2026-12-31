import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

// Display-only picture enhancement: a sharpen and upscale pass applied to
// what you see, never to what the player decodes or measures. Off by
// default, because this is a debugging tool and the raw picture is the
// reference. Remembered across launches.

export type EnhanceLevel = 'off' | 'low' | 'medium' | 'high';

export const ENHANCE_LEVELS: EnhanceLevel[] = ['off', 'low', 'medium', 'high'];

export const ENHANCE_LABEL: Record<EnhanceLevel, string> = {
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

// Sharpening amount handed to the shader (0 = upscale only, 1 = strongest).
export const ENHANCE_SHARPNESS: Record<EnhanceLevel, number> = {
  off: 0,
  low: 0.25,
  medium: 0.6,
  high: 1,
};

// Where the pass can run: web (WebGL over the <video>) and Android (an
// ExoPlayer video effect). iOS has no implementation.
export const enhanceSupported = Platform.OS === 'web' || Platform.OS === 'android';

const KEY = '@stream_debugger/enhance_v1';
const LAST_KEY = '@stream_debugger/enhance_last_v1';
let level: EnhanceLevel | null = null;
// The last level that wasn't Off, so the player's quick toggle can switch
// between the raw picture and the enhanced one.
let last: EnhanceLevel = 'medium';
const listeners = new Set<(v: EnhanceLevel) => void>();

function isLevel(v: unknown): v is EnhanceLevel {
  return typeof v === 'string' && (ENHANCE_LEVELS as string[]).includes(v);
}

function load() {
  AsyncStorage.multiGet([KEY, LAST_KEY])
    .then(([[, v], [, l]]) => {
      if (isLevel(l) && l !== 'off') last = l;
      if (level !== null) return; // set before storage answered
      level = isLevel(v) ? v : 'off';
      listeners.forEach((fn) => fn(level as EnhanceLevel));
    })
    .catch(() => {
      if (level === null) level = 'off';
    });
}

export function setEnhanceLevel(v: EnhanceLevel) {
  level = v;
  if (v !== 'off') last = v;
  listeners.forEach((fn) => fn(v));
  AsyncStorage.multiSet([
    [KEY, v],
    [LAST_KEY, last],
  ]).catch(() => {});
}

export function toggleEnhance() {
  setEnhanceLevel((level ?? 'off') === 'off' ? last : 'off');
}

export function useEnhanceLevel(): EnhanceLevel {
  const [v, setV] = useState<EnhanceLevel>(level ?? 'off');
  useEffect(() => {
    listeners.add(setV);
    if (level === null) load();
    else setV(level);
    return () => {
      listeners.delete(setV);
    };
  }, []);
  return enhanceSupported ? v : 'off';
}

// Whether the pass is actually running, for the player's badge. The
// player view reports 'failed' when it can't run here (no WebGL, a
// cross-origin video on web), and the raw picture shows instead.
export type EnhanceStatus = { failed: false } | { failed: true; reason: string };
let status: EnhanceStatus = { failed: false };
const statusListeners = new Set<(s: EnhanceStatus) => void>();

export function reportEnhanceStatus(s: EnhanceStatus) {
  if (s.failed === status.failed && (!s.failed || (status.failed && s.reason === status.reason))) return;
  status = s;
  statusListeners.forEach((fn) => fn(s));
}

export function useEnhanceStatus(): EnhanceStatus {
  const [s, setS] = useState(status);
  useEffect(() => {
    statusListeners.add(setS);
    setS(status);
    return () => {
      statusListeners.delete(setS);
    };
  }, []);
  return s;
}
