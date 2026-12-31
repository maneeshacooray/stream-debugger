// Reads the latest Stream Debugger release from GitHub's public REST API.
// No token: unauthenticated requests get 60 calls an hour per IP, which is
// plenty for one check per launch.

export const RELEASE_REPO = 'maneeshacooray/stream-debugger';
const LATEST_URL = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`;

export interface ReleaseInfo {
  version: string; // "1.6.0", without the leading v
  tag: string;
  apkUrl: string;
  apkName: string;
  apkSize: number; // bytes, from the release asset
  pageUrl: string;
}

interface GhAsset {
  name: string;
  size: number;
  state?: string;
  browser_download_url: string;
}

interface GhRelease {
  tag_name: string;
  html_url: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GhAsset[];
}

/** "v1.5.0" / "1.5.0-beta.1" -> [1, 5, 0]; null when it isn't a version. */
export function parseVersion(v: string | null | undefined): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec((v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Positive when a is newer than b, 0 when equal or either can't be read. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** The release's APK: the CI uploads stream-debugger.apk; fall back to any .apk. */
export function pickApk(assets: GhAsset[] | undefined): GhAsset | null {
  const apks = (assets ?? []).filter((a) => /\.apk$/i.test(a.name) && (a.state ?? 'uploaded') === 'uploaded');
  return apks.find((a) => /^stream-debugger.*\.apk$/i.test(a.name)) ?? apks[0] ?? null;
}

export class ReleaseCheckError extends Error {}

/**
 * Latest published release that has an APK, or null when the newest release
 * has none (e.g. the build is still uploading).
 */
export async function fetchLatestRelease(timeoutMs = 15000): Promise<ReleaseInfo | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(LATEST_URL, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: ctrl.signal,
    });
  } catch {
    throw new ReleaseCheckError("Couldn't reach GitHub. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 404) return null; // no published release yet
  if (res.status === 403 || res.status === 429) {
    throw new ReleaseCheckError('GitHub is limiting update checks from this network. Try again in an hour.');
  }
  if (!res.ok) throw new ReleaseCheckError(`GitHub answered ${res.status}. Try again later.`);

  const rel = (await res.json()) as GhRelease;
  if (rel.draft || rel.prerelease) return null;
  const version = parseVersion(rel.tag_name);
  const apk = pickApk(rel.assets);
  if (!version || !apk) return null;
  return {
    version: version.join('.'),
    tag: rel.tag_name,
    apkUrl: apk.browser_download_url,
    apkName: apk.name,
    apkSize: apk.size,
    pageUrl: rel.html_url,
  };
}
