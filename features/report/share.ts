import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { buildExportFile, type ExportKind } from './export';

// Android (and iOS): write the file to the cache and open the system share
// sheet on it, so it can go to mail, chat or Files as an attachment. The old
// JSON export shared the text as a message, which long sessions outgrew.

// Keep only the newest few exports in the cache.
async function pruneCache(dir: string, keep = 4) {
  const names = await FileSystem.readDirectoryAsync(dir).catch(() => [] as string[]);
  if (names.length <= keep) return;
  const infos = await Promise.all(
    names.map(async (n) => {
      const info = await FileSystem.getInfoAsync(dir + n).catch(() => null);
      return { n, at: info && info.exists ? info.modificationTime : 0 };
    }),
  );
  const old = infos.sort((a, b) => b.at - a.at).slice(keep);
  await Promise.all(old.map(({ n }) => FileSystem.deleteAsync(dir + n, { idempotent: true }).catch(() => {})));
}

export async function shareSession(kind: ExportKind): Promise<{ error?: string }> {
  const file = buildExportFile(kind);
  if (!(await Sharing.isAvailableAsync())) return { error: 'Sharing is not available on this device.' };
  const dir = `${FileSystem.cacheDirectory}exports/`;
  try {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
    await pruneCache(dir);
    const uri = dir + file.name;
    await FileSystem.writeAsStringAsync(uri, file.text);
    await Sharing.shareAsync(uri, {
      mimeType: file.mime,
      dialogTitle: kind === 'report' ? 'Share session report' : 'Share session JSON',
      UTI: kind === 'report' ? 'public.html' : 'public.json',
    });
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'The file could not be shared.' };
  }
}
