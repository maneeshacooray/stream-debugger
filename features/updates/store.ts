import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import { useSyncExternalStore } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';

import {
  ApkDownload,
  type ApkDownloadProgress,
  type ApkDownloadStatus,
  ERROR_INSUFFICIENT_SPACE,
  PAUSED_QUEUED_FOR_WIFI,
  PAUSED_WAITING_FOR_NETWORK,
  PAUSED_WAITING_TO_RETRY,
} from '@/modules/apk-download';

import { compareVersions, fetchLatestRelease, ReleaseCheckError, type ReleaseInfo } from './github';

// In-app updater, Android only. Checks the latest GitHub release, downloads
// its APK into the app's cache and hands it to Android's package installer.
// Android always shows its own Install screen for a normal app, and only
// accepts the update when it is signed with the same key as the installed app.
//
// The download goes through Android's DownloadManager (modules/apk-download),
// so it keeps going when the app is switched away from or the screen turns
// off, and survives the app's process being stopped. Builds without that
// module download in-process with expo-file-system instead.
//
// Progress shows in a notification the app posts itself, which Android 16 also
// shows as a status bar chip (a Live Update). That needs the notification
// permission; without it, DownloadManager shows its own plain notification.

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
  /** A DownloadManager download still in progress, so a restarted app can pick it back up. */
  pendingDownload?: {
    id: number;
    release: ReleaseInfo;
    /** Progress is in the app's own notification, not DownloadManager's. */
    ownNotification?: boolean;
  };
}

export type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'upToDate'; latest: string | null }
  | { kind: 'available'; release: ReleaseInfo }
  | { kind: 'downloading'; release: ReleaseInfo; received: number; total: number; waiting?: string }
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
let watchTimer: ReturnType<typeof setInterval> | null = null;
let watchTick: (() => void) | null = null;
let installWhenActive = false;
let resumed: Promise<void> | null = null;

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
  await resumePendingDownload();
  if (busy()) return;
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
      await dropPendingDownload();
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

  set({ dismissed: false });
  setStatus({ kind: 'downloading', release, received: 0, total: release.apkSize });
  if (ApkDownload && (await startSystemDownload(release))) return;
  await downloadInProcess(release);
}

const DOWNLOAD_FAILED = 'The download failed. Check your connection and try again.';
const DOWNLOAD_INCOMPLETE = "The download didn't finish cleanly. Try again.";

/** Whether the app can post its own progress notification. Asks for the permission if Android will still show the question. */
async function allowOwnNotification(): Promise<boolean> {
  if (!ApkDownload) return false;
  try {
    if (Number(Platform.Version) >= 33) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    }
    return ApkDownload.canShowProgress();
  } catch {
    return false;
  }
}

/** Hands the download to DownloadManager. False if it couldn't take it. */
async function startSystemDownload(release: ReleaseInfo): Promise<boolean> {
  if (!ApkDownload) return false;
  const native = ApkDownload;
  const start = (quiet: boolean) =>
    native.start(
      release.apkUrl,
      `stream-debugger-${release.version}.apk`,
      `Stream Debugger ${release.version}`,
      'Downloading the update',
      APK_MIME,
      quiet,
    );
  let ownNotification = await allowOwnNotification();
  if (state.status.kind !== 'downloading') return true; // cancelled at the permission question
  let id: number;
  try {
    await FileSystem.makeDirectoryAsync(updatesDir(), { intermediates: true });
    await FileSystem.deleteAsync(apkPath(release), { idempotent: true });
    await dropPendingDownload();
    if (state.status.kind !== 'downloading') return true; // cancelled while it was starting
    id = start(ownNotification);
    if (ownNotification && !native.showProgress(id, release.version, release.apkSize)) {
      // Nothing would show the progress, so let DownloadManager do it.
      native.remove(id);
      ownNotification = false;
      id = start(false);
    }
  } catch {
    // DownloadManager is missing or turned off on this phone.
    return false;
  }
  await savePrefs({ pendingDownload: { id, release, ownNotification } });
  watchSystemDownload(id, release);
  return true;
}

function pausedReason(reason: number): string {
  switch (reason) {
    case PAUSED_WAITING_FOR_NETWORK:
      return 'Waiting for a connection';
    case PAUSED_QUEUED_FOR_WIFI:
      return 'Waiting for Wi-Fi';
    case PAUSED_WAITING_TO_RETRY:
      return 'Connection dropped, retrying';
    default:
      return 'Paused';
  }
}

function stopWatching() {
  if (watchTimer) clearInterval(watchTimer);
  watchTimer = null;
  watchTick = null;
}

/**
 * Follows a DownloadManager download. The transfer itself doesn't depend on
 * this: while the app is in the background the ticks may stop, and the next
 * one after it comes back catches up.
 */
function watchSystemDownload(id: number, release: ReleaseInfo) {
  stopWatching();
  const tick = () => {
    const s = state.status;
    if (s.kind !== 'downloading' || s.release.version !== release.version) {
      stopWatching();
      return;
    }
    let p: ApkDownloadProgress;
    try {
      p = ApkDownload!.query(id);
    } catch {
      p = { status: 'failed', received: 0, total: 0, reason: 0 };
    }
    switch (p.status) {
      case 'pending':
      case 'running':
      case 'paused':
        setStatus({
          kind: 'downloading',
          release,
          received: p.received,
          total: p.total > 0 ? p.total : release.apkSize,
          waiting: p.status === 'paused' ? pausedReason(p.reason) : undefined,
        });
        return;
      case 'successful':
        stopWatching();
        finishSystemDownload(id, release);
        return;
      case 'missing':
        // Cleared from outside the app, e.g. from Android's Downloads list.
        stopWatching();
        savePrefs({ pendingDownload: undefined });
        setStatus({ kind: 'available', release });
        return;
      default:
        stopWatching();
        dropPendingDownload();
        setStatus({
          kind: 'error',
          release,
          message:
            p.reason === ERROR_INSUFFICIENT_SPACE
              ? "There isn't enough free storage for the update. Free some up and try again."
              : DOWNLOAD_FAILED,
        });
    }
  };
  watchTick = tick;
  watchTimer = setInterval(tick, 500);
  tick();
}

async function finishSystemDownload(id: number, release: ReleaseInfo) {
  const fileUri = apkPath(release);
  try {
    const bytes = await ApkDownload!.moveTo(id, fileUri);
    await savePrefs({ pendingDownload: undefined });
    if (bytes !== release.apkSize) throw new Error('size mismatch');
  } catch (e) {
    await dropPendingDownload();
    await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    if (state.status.kind !== 'downloading') return; // cancelled meanwhile
    const incomplete = e instanceof Error && e.message === 'size mismatch';
    setStatus({ kind: 'error', release, message: incomplete ? DOWNLOAD_INCOMPLETE : DOWNLOAD_FAILED });
    return;
  }
  if (state.status.kind !== 'downloading') {
    // cancelled while the file was being moved
    await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    return;
  }
  setStatus({ kind: 'ready', release, fileUri });
  await installWhenForeground();
}

/** Cancels and forgets a DownloadManager download, if one is recorded. */
async function dropPendingDownload() {
  const p = state.prefs.pendingDownload;
  if (!p) return;
  try {
    ApkDownload?.remove(p.id);
  } catch {
    // already gone
  }
  await savePrefs({ pendingDownload: undefined });
}

/**
 * Picks up a DownloadManager download that was still running when the app's
 * process was stopped. Runs once per launch.
 */
function resumePendingDownload(): Promise<void> {
  if (!resumed) {
    resumed = (async () => {
      await loadPrefs();
      const p = state.prefs.pendingDownload;
      if (!p) return;
      if (!ApkDownload || compareVersions(p.release.version, installedVersion) <= 0) {
        await dropPendingDownload();
        return;
      }
      let status: ApkDownloadStatus;
      try {
        status = ApkDownload.query(p.id).status;
      } catch {
        status = 'missing';
      }
      if (status === 'missing' || status === 'failed' || busy()) {
        await dropPendingDownload();
        return;
      }
      set({ dismissed: false });
      setStatus({ kind: 'downloading', release: p.release, received: 0, total: p.release.apkSize });
      if (p.ownNotification && status !== 'successful') {
        try {
          // The service that shows it may have stopped with the app's process.
          if (ApkDownload.canShowProgress()) ApkDownload.showProgress(p.id, p.release.version, p.release.apkSize);
        } catch {
          // the in-app panel still shows progress
        }
      }
      watchSystemDownload(p.id, p.release);
    })();
  }
  return resumed;
}

/**
 * Android won't open the installer for an app in the background, so a
 * download that finishes while the app is away waits until it's back.
 */
async function installWhenForeground() {
  if (AppState.currentState === 'active') {
    installWhenActive = false;
    await installUpdate();
  } else {
    installWhenActive = true;
  }
}

function onAppStateChange(next: string) {
  if (next !== 'active') return;
  watchTick?.();
  if (installWhenActive && state.status.kind === 'ready') {
    installWhenActive = false;
    installUpdate();
  }
}

/** The original in-process download, for builds without the DownloadManager module. */
async function downloadInProcess(release: ReleaseInfo) {
  const fileUri = apkPath(release);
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
    await installWhenForeground();
  } catch (e) {
    download = null;
    if (state.status.kind !== 'downloading') return; // cancelled mid-flight
    await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    const msg = e instanceof Error && e.message === 'size mismatch' ? DOWNLOAD_INCOMPLETE : DOWNLOAD_FAILED;
    setStatus({ kind: 'error', message: msg, release });
  }
}

export async function cancelDownload() {
  const s = state.status;
  if (s.kind !== 'downloading') return;
  setStatus({ kind: 'available', release: s.release });
  stopWatching();
  await dropPendingDownload();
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

let appStateSub: { remove: () => void } | null = null;

/**
 * Loads saved preferences so Settings shows them before the first check, and
 * picks up a download that was running when the app was last closed.
 */
export function initUpdater() {
  if (!updatesSupported) return;
  if (!appStateSub) appStateSub = AppState.addEventListener('change', onAppStateChange);
  resumePendingDownload();
}
