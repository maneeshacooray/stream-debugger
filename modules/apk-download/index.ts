import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

// JS side of modules/apk-download (Android only). Null on web, iOS, and in
// builds made before the module existed, so callers fall back to the
// in-process download.

export type ApkDownloadStatus = 'pending' | 'running' | 'paused' | 'successful' | 'failed' | 'missing';

export interface ApkDownloadProgress {
  status: ApkDownloadStatus;
  received: number;
  total: number;
  /** DownloadManager's COLUMN_REASON: why a download is paused or failed. */
  reason: number;
}

interface ApkDownloadNative {
  /** Whether the app may post the progress notification itself. */
  canShowProgress(): boolean;
  /** `quiet` hides DownloadManager's own notification; follow it with showProgress. */
  start(url: string, fileName: string, title: string, description: string, mimeType: string, quiet: boolean): number;
  /**
   * Shows progress in the app's own notification until the download ends, and
   * as a status bar chip where Android 16 Live Updates are on. False if
   * Android wouldn't start it.
   */
  showProgress(id: number, version: string, size: number): boolean;
  query(id: number): ApkDownloadProgress;
  moveTo(id: number, destination: string): Promise<number>;
  remove(id: number): number;
}

export const ApkDownload: ApkDownloadNative | null =
  Platform.OS === 'android' ? requireOptionalNativeModule<ApkDownloadNative>('ApkDownload') : null;

// DownloadManager reason codes the updater explains.
export const PAUSED_WAITING_TO_RETRY = 1;
export const PAUSED_WAITING_FOR_NETWORK = 2;
export const PAUSED_QUEUED_FOR_WIFI = 3;
export const ERROR_INSUFFICIENT_SPACE = 1006;
