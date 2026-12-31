import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';

import type { SessionSummary } from './summary';

// Saved sessions for compare mode. Only summaries are kept (a few hundred
// bytes each), newest first.

const KEY = '@stream_debugger/saved_sessions_v1';
const MAX = 30;

let list: SessionSummary[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function load() {
  if (loaded || loading) return loading;
  loading = AsyncStorage.getItem(KEY)
    .then((raw) => {
      const parsed = raw ? JSON.parse(raw) : [];
      list = Array.isArray(parsed) ? parsed : [];
    })
    .catch(() => {
      list = [];
    })
    .finally(() => {
      loaded = true;
      loading = null;
      emit();
    });
  return loading;
}

async function persist() {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // kept in memory for this run
  }
}

export async function saveSummary(s: SessionSummary) {
  await load();
  list = [s, ...list.filter((x) => x.id !== s.id)].slice(0, MAX);
  emit();
  await persist();
}

export async function removeSummary(id: string) {
  await load();
  list = list.filter((x) => x.id !== id);
  emit();
  await persist();
}

export async function renameSummary(id: string, name: string) {
  await load();
  list = list.map((x) => (x.id === id ? { ...x, name } : x));
  emit();
  await persist();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useSavedSessions(): { sessions: SessionSummary[]; loaded: boolean } {
  useEffect(() => {
    load();
  }, []);
  const sessions = useSyncExternalStore(subscribe, () => list, () => list);
  const isLoaded = useSyncExternalStore(subscribe, () => loaded, () => loaded);
  return { sessions, loaded: isLoaded };
}

export async function clearSummaries() {
  await load();
  list = [];
  emit();
  await persist();
}
