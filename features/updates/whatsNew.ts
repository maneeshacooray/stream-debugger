import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

import notesByVersion from '@/constants/releaseNotes.json';

import { installedVersion } from './store';

// "What's new" after an update: shown once, on the first launch of a new
// version, using the bundled notes in constants/releaseNotes.json (the same
// file the release workflow turns into the GitHub release text).

const LAST_SEEN_KEY = '@stream_debugger/last_seen_version';
// Keys that only exist once the app has been opened before. Their presence
// tells an update apart from a fresh install on the first run of this code.
const EARLIER_RUN_KEYS = ['@stream_debugger/initialized_v2', '@stream_debugger/updates_v1'];

const notes = notesByVersion as Record<string, string[]>;

export function releaseNotesFor(version: string): string[] {
  return notes[version] ?? [];
}

// Read at import time, before the stream store's first-run setup can write
// its keys, so a fresh install isn't mistaken for an update.
const firstRead: Promise<{ lastSeen: string | null; ranBefore: boolean }> = AsyncStorage.multiGet([LAST_SEEN_KEY, ...EARLIER_RUN_KEYS])
  .then((pairs) => ({
    lastSeen: pairs[0][1],
    ranBefore: pairs.slice(1).some(([, v]) => v != null),
  }))
  .catch(() => ({ lastSeen: installedVersion, ranBefore: false }));

async function markSeen() {
  try {
    await AsyncStorage.setItem(LAST_SEEN_KEY, installedVersion);
  } catch {
    // shows again next launch; harmless
  }
}

/** Notes to show for the installed version, or null; plus a dismiss callback. */
export function useWhatsNew(): { version: string; notes: string[] } | null {
  const [show, setShow] = useState<string[] | null>(null);

  useEffect(() => {
    let alive = true;
    firstRead.then(({ lastSeen, ranBefore }) => {
      if (!alive || lastSeen === installedVersion) return;
      const updated = lastSeen != null || ranBefore;
      const list = releaseNotesFor(installedVersion);
      if (updated && list.length > 0) setShow(list);
      else markSeen();
    });
    return () => {
      alive = false;
    };
  }, []);

  return show ? { version: installedVersion, notes: show } : null;
}

export function dismissWhatsNew() {
  return markSeen();
}
