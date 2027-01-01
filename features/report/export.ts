import Constants from 'expo-constants';

import { sessionStore } from '@/features/session/store';

import { buildReportHtml, type SessionExport } from './html';

// What Export writes: the HTML report for people, or the raw JSON for
// scripts and Compare. share.ts / share.web.ts hand the file to the system.

export type ExportKind = 'report' | 'json';

export interface ExportFile {
  name: string;
  mime: string;
  text: string;
}

export function currentExport(): SessionExport {
  return sessionStore.toExport({
    app: { name: Constants.expoConfig?.name ?? 'Stream Debugger', version: Constants.expoConfig?.version ?? null },
  }) as SessionExport;
}

function stamp(ts: number) {
  return new Date(ts).toISOString().replace(/[:.]/g, '-');
}

function hostSlug(url: string) {
  const m = /^[a-z]+:\/\/([^/:]+)/i.exec(url);
  return (m ? m[1] : 'stream').replace(/[^a-z0-9.-]/gi, '_').slice(0, 48);
}

export function buildExportFile(kind: ExportKind, s: SessionExport = currentExport()): ExportFile {
  if (kind === 'json') {
    return { name: `session-${stamp(s.startedAt)}.json`, mime: 'application/json', text: JSON.stringify(s, null, 2) };
  }
  return { name: `report-${hostSlug(s.url)}-${stamp(s.startedAt)}.html`, mime: 'text/html', text: buildReportHtml(s) };
}

/** True when there's something worth exporting: a stream was loaded and played. */
export function hasSession(s: SessionExport = currentExport()) {
  return !!s.url && s.samples.length > 0;
}
