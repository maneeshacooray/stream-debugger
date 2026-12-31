import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { compareVersions, fetchLatestRelease, ReleaseCheckError, type ReleaseInfo } from './github';

// In-app updater, Android only. Checks the latest GitHub release, downloads
// its APK into the app's cache and hands it to Android's package installer.
// Android always shows its own Install screen for a normal app, and only
// accepts the update when it is signed with the same key as the installed app.

export const updatesSupported = Platform.OS === 'android';

const PREFS_KEY = '@stream_debugger/updates_v1';
const AUTO_CHECK_EVERY_MS = 60 * 60 * 1000; // at most one launch check an hour
const APK_MIME = 'application/vnd.android.package-archive';
const FLAG_GRANT_READ_URI_PERMISSION = 1;
const PACKAGE_ID = Constants.expoConfig?.android?.package ?? 'com.streamdebugger.app';

export const installedVersion: string = Constants.expoConfig?.version ?? '0.0.0';

export type CheckResult = 'upToDate' | 'available' | 'error';

interface Prefs {
  autoCheck: boolean;
  skippedVersion?: string;
  lastCheckAt?: number;
  lastResult?: CheckResult;
  lastLatest?: string; // newest version seen on GitHub at the last check
}

export type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'upToDate'; latest: string | null }
  | { kind: 'available'; release: ReleaseInfo }
  | { kind: 'downloading'; release: ReleaseInfo; received: number; total: number }
  | { kind: 'ready'; release: ReleaseInfo; fileUri: string; note?: string }
  | { kind: 'installing'; release: ReleaseInfo; fileUri: string }
  | { kind: 'error'; message: string; release?: ReleaseInfo; fileUri?: string; canOpenSettings?: boolean };

export interface UpdateState {
  status: UpdateStatus;
  /** The launch prompt was closed with Later or Skip; Settings still shows the update. */
  dismissed: boolean;
  prefs: Prefs;
}

let state: UpdateState = { status: { kind: 'idle' }, dismissed: false, prefs: { autoCheck: true } };
const listeners = new Set<() => void>();
let prefsLoaded: Promise<void> | null = null;
let download: FileSystem.DownloadResumable | null = null;

function set(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function setStatus(status: UpdateStatus) {
  set({ status });
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useUpdater(): UpdateState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

function loadPrefs(): Promise<void> {
  if (!prefsLoaded) {
    prefsLoaded = AsyncStorage.getItem(PREFS_KEY)
      .then((raw) => {
        if (raw) set({ prefs: { ...state.prefs, ...(JSON.parse(raw) as Partial<Prefs>) } });
      })
      .catch(() => {
        // keep defaults
      });
  }
  return prefsLoaded;
}

async function savePrefs(patch: Partial<Prefs>) {
  set({ prefs: { ...state.prefs, ...patch } });
  try {
    await AsyncStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
  } catch {
    // not fatal: the preference applies for this session
  }
}

const updatesDir = () => `${FileSystem.cacheDirectory ?? ''}updates/`;
const apkPath = (r: ReleaseInfo) => `${updatesDir()}stream-debugger-${r.version}.apk`;

async function clearDownloads(keep?: string) {
  try {
    const dir = updatesDir();
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) return;
    for (const name of await FileSystem.readDirectoryAsync(dir)) {
      if (dir + name !== keep) await FileSystem.deleteAsync(dir + name, { idempotent: true });
    }
  } catch {
    // cache cleanup is best effort
  }
}

function busy() {
  const k = state.status.kind;
  return k === 'checking' || k === 'downloading' || k === 'installing';
}

/**
 * Looks for a newer release. `manual` ignores the hourly limit and a skipped
 * version, and is what the Settings button uses.
 */
export async function checkForUpdate({ manual = false }: { manual?: boolean } = {}) {
  if (!updatesSupported || busy()) return;
  await loadPrefs();
  if (!manual) {
    if (!state.prefs.autoCheck) return;
    const last = state.prefs.lastCheckAt ?? 0;
    if (Date.now() - last < AUTO_CHECK_EVERY_MS) return;
  }

  setStatus({ kind: 'checking' });
  try {
    const latest = await fetchLatestRelease();
    const newer = !!latest && compareVersions(latest.version, installedVersion) > 0;
    await savePrefs({ lastCheckAt: Date.now(), lastResult: newer ? 'available' : 'upToDate', lastLatest: latest?.version });
    if (!latest || !newer) {
      await clearDownloads();
      setStatus({ kind: 'upToDate', latest: latest?.version ?? null });
      return;
    }
    const skipped = !manual && state.prefs.skippedVersion === latest.version;
    set({ dismissed: skipped });

    // Reuse a finished download of the same version.
    const fileUri = apkPath(latest);
    await clearDownloads(fileUri);
    const info = await FileSystem.getInfoAsync(fileUri);
    if (info.exists && 'size' in info && info.size === latest.apkSize) {
      setStatus({ kind: 'ready', release: latest, fileUri });
    } else {
      setStatus({ kind: 'available', release: latest });
    }
  } catch (e) {
    const message = e instanceof ReleaseCheckError ? e.message : "Couldn't check for updates.";
    await savePrefs({ lastCheckAt: Date.now(), lastResult: 'error' });
    // A failed background check stays quiet; only show it when asked.
    if (manual) setStatus({ kind: 'error', message });
    else setStatus({ kind: 'idle' });
  }
}

export async function downloadUpdate() {
  const s = state.status;
  const release = s.kind === 'available' || s.kind === 'error' ? s.release : undefined;
  if (!release || busy()) return;

  const fileUri = apkPath(release);
  set({ dismissed: false });
  setStatus({ kind: 'downloading', release, received: 0, total: release.apkSize });
  try {
    await FileSystem.makeDirectoryAsync(updatesDir(), { intermediates: true });
    await FileSystem.deleteAsync(fileUri, { idempotent: true });
    download = FileSystem.createDownloadResumable(release.apkUrl, fileUri, {}, (p) => {
      if (state.status.kind !== 'downloading') return;
      setStatus({
        kind: 'downloading',
        release,
        received: p.totalBytesWritten,
        total: p.totalBytesExpectedToWrite > 0 ? p.totalBytesExpectedToWrite : release.apkSize,
      });
    });
    const res = await download.downloadAsync();
    download = null;
    if (!res) return; // cancelled; cancelDownload() already set the state
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);

    const info = await FileSystem.getInfoAsync(fileUri);
    if (!info.exists || !('size' in info) || info.size !== release.apkSize) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true });
      throw new Error('size mismatch');
    }
    setStatus({ kind: 'ready', release, fileUri });
    await installUpdate();
  } catch (e) {
    download = null;
    if (state.status.kind !== 'downloading') return; // cancelled mid-flight
    await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    const msg = e instanceof Error && e.message === 'size mismatch'
      ? "The download didn't finish cleanly. Try again."
      : "The download failed. Check your connection and try again.";
    setStatus({ kind: 'error', message: msg, release });
  }
}

export async function cancelDownload() {
  const s = state.status;
  if (s.kind !== 'downloading') return;
  setStatus({ kind: 'available', release: s.release });
  const d = download;
  download = null;
  try {
    await d?.cancelAsync();
  } catch {
    // already stopped
  }
  await FileSystem.deleteAsync(apkPath(s.release), { idempotent: true }).catch(() => {});
}

/** Opens Android's installer on the downloaded APK. The user taps Install there. */
export async function installUpdate() {
  const s = state.status;
  let release: ReleaseInfo | undefined;
  let fileUri: string | undefined;
  if (s.kind === 'ready' || s.kind === 'error') {
    release = s.release;
    fileUri = s.fileUri;
  }
  if (!release || !fileUri) return;

  setStatus({ kind: 'installing', release, fileUri });
  try {
    const contentUri = await FileSystem.getContentUriAsync(fileUri);
    // On success Android replaces the app and this process ends, so this
    // only returns when the user backs out of the installer.
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      type: APK_MIME,
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
    setStatus({ kind: 'ready', release, fileUri, note: 'Install was cancelled. Tap Install to try again.' });
  } catch {
    setStatus({
      kind: 'error',
      release,
      fileUri,
      canOpenSettings: true,
      message: "Android didn't open the installer. Allow installs from Stream Debugger, then tap Install again.",
    });
  }
}

/** Android's "Install unknown apps" page for this app. */
export async function openInstallSettings() {
  try {
    await IntentLauncher.startActivityAsync('android.settings.MANAGE_UNKNOWN_APP_SOURCES', { data: `package:${PACKAGE_ID}` });
  } catch {
    try {
      await IntentLauncher.startActivityAsync('android.settings.SECURITY_SETTINGS');
    } catch {
      // nothing else to open
    }
  }
}

export function dismiss() {
  set({ dismissed: true });
}

export async function skipVersion() {
  const s = state.status;
  if (s.kind !== 'available' && s.kind !== 'ready') return;
  await savePrefs({ skippedVersion: s.release.version });
  set({ dismissed: true });
}

export async function setAutoCheck(on: boolean) {
  await loadPrefs();
  await savePrefs({ autoCheck: on });
}

/** Loads saved preferences so Settings shows them before the first check. */
export function initUpdater() {
  if (updatesSupported) loadPrefs();
}
