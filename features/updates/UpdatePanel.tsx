import { usePathname } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/features/tracks/Text';
import { mono, type Tokens, useTokens } from '@/features/tracks/tokens';

import {
  cancelDownload,
  dismiss,
  downloadUpdate,
  installedVersion,
  installUpdate,
  openInstallSettings,
  skipVersion,
  type UpdateStatus,
  updatesSupported,
  useUpdater,
} from './store';

const mb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;

/** Headline, detail line and progress for an update status that carries a release. */
export function describe(status: UpdateStatus): { title: string; detail?: string; bad?: boolean; progress?: number } | null {
  switch (status.kind) {
    case 'available':
      return { title: `Stream Debugger ${status.release.version} is available`, detail: `You have ${installedVersion} · ${mb(status.release.apkSize)} download` };
    case 'downloading': {
      const pct = status.total > 0 ? status.received / status.total : 0;
      const detail = `${mb(status.received)} of ${mb(status.total)} · ${status.waiting ?? `${Math.floor(pct * 100)}%`}`;
      return { title: `Downloading ${status.release.version}`, detail, progress: pct };
    }
    case 'ready':
      return { title: `${status.release.version} is ready to install`, detail: status.note ?? 'Android will ask you to confirm. The first time, it may ask you to allow installs from Stream Debugger.' };
    case 'installing':
      return { title: `Opening the installer for ${status.release.version}` };
    case 'error':
      return status.release ? { title: `Update to ${status.release.version} stopped`, detail: status.message, bad: true } : { title: status.message, bad: true };
    default:
      return null;
  }
}

/** The buttons for the current step. `inline` drops Later, which only makes sense on the launch prompt. */
export function UpdateActions({ tk, status, inline }: { tk: Tokens; status: UpdateStatus; inline?: boolean }) {
  const later = inline ? null : <Btn tk={tk} label="Later" onPress={dismiss} />;
  switch (status.kind) {
    case 'available':
      return (
        <Buttons>
          <Btn tk={tk} label="Update" primary onPress={downloadUpdate} />
          {later}
          <Btn tk={tk} label="Skip this version" onPress={skipVersion} />
        </Buttons>
      );
    case 'downloading':
      return (
        <Buttons>
          <Btn tk={tk} label="Cancel" onPress={cancelDownload} />
        </Buttons>
      );
    case 'ready':
      return (
        <Buttons>
          <Btn tk={tk} label="Install" primary onPress={installUpdate} />
          {later}
        </Buttons>
      );
    case 'error':
      if (!status.release) return null;
      return (
        <Buttons>
          {status.fileUri ? (
            <Btn tk={tk} label="Install" primary onPress={installUpdate} />
          ) : (
            <Btn tk={tk} label="Try again" primary onPress={downloadUpdate} />
          )}
          {status.canOpenSettings && <Btn tk={tk} label="Allow installs" onPress={openInstallSettings} />}
          {later}
        </Buttons>
      );
    default:
      return null;
  }
}

/**
 * Launch prompt: a small panel over the bottom of the screen when a newer
 * release is out. Android only; Later hides it until the next launch.
 */
export function UpdateBar() {
  const tk = useTokens();
  const insets = useSafeAreaInsets();
  const { status, dismissed } = useUpdater();
  const path = usePathname();
  // Settings has its own Updates section; don't show the same controls twice.
  if (!updatesSupported || dismissed || path === '/settings') return null;
  if (status.kind === 'error' && !status.release) return null;
  const d = describe(status);
  if (!d) return null;

  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', paddingHorizontal: 12 }]}>
      <View
        accessibilityRole="alert"
        style={[styles.panel, { marginBottom: insets.bottom + 12, backgroundColor: tk.surface, borderColor: tk.line }]}
      >
        <Body tk={tk} d={d} />
        <UpdateActions tk={tk} status={status} />
      </View>
    </View>
  );
}

export function Body({ tk, d }: { tk: Tokens; d: NonNullable<ReturnType<typeof describe>> }) {
  return (
    <View style={{ gap: 3 }}>
      <Text style={{ color: d.bad ? tk.bad : tk.text, fontSize: 14, fontWeight: '500' }}>{d.title}</Text>
      {d.detail ? <Text style={{ color: d.bad ? tk.text2 : tk.text3, fontSize: 12, fontFamily: d.progress != null ? mono : undefined }}>{d.detail}</Text> : null}
      {d.progress != null && (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: Math.floor(d.progress * 100) }}
          style={[styles.track, { backgroundColor: tk.line }]}
        >
          <View style={{ flex: Math.min(1, d.progress), backgroundColor: tk.select }} />
          <View style={{ flex: Math.max(0, 1 - d.progress) }} />
        </View>
      )}
    </View>
  );
}

function Buttons({ children }: { children: React.ReactNode }) {
  return <View style={styles.buttons}>{children}</View>;
}

function Btn({ tk, label, onPress, primary }: { tk: Tokens; label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      hitSlop={6}
      style={primary ? [styles.primary, { backgroundColor: tk.invertBg }] : styles.text}
    >
      <Text style={{ color: primary ? tk.invertText : tk.text2, fontSize: 13, fontWeight: primary ? '500' : '400' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 12, gap: 10, borderWidth: 1, borderRadius: 6, maxWidth: 560, width: '100%', alignSelf: 'center' },
  track: { height: 2, marginTop: 6, flexDirection: 'row', overflow: 'hidden' },
  buttons: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  primary: { height: 32, paddingHorizontal: 14, borderRadius: 6, justifyContent: 'center' },
  text: { minHeight: 32, paddingHorizontal: 6, justifyContent: 'center' },
});
