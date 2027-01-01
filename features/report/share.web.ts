import { buildExportFile, type ExportKind } from './export';

// Web: phones and tablets get the browser's share sheet with the file when it
// supports sharing files; everywhere else the file downloads.

function download(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export async function shareSession(kind: ExportKind): Promise<{ error?: string }> {
  const file = buildExportFile(kind);
  const blob = new Blob([file.text], { type: file.mime });
  const touch = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
  if (touch && typeof File !== 'undefined' && typeof navigator.canShare === 'function') {
    const f = new File([blob], file.name, { type: file.mime });
    if (navigator.canShare({ files: [f] })) {
      try {
        await navigator.share({ files: [f], title: file.name });
        return {};
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') return {};
        // Fall through to a download.
      }
    }
  }
  download(file.name, blob);
  return {};
}
