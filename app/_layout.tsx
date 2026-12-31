import { Geist_400Regular, Geist_500Medium, Geist_600SemiBold } from '@expo-google-fonts/geist';
import { GeistMono_400Regular, GeistMono_500Medium, GeistMono_600SemiBold } from '@expo-google-fonts/geist-mono';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useThemeMode } from '../config/streams';
import { useAppTheme } from '../constants/appTheme';
import { UpdateBar } from '../features/updates/UpdatePanel';
import { WhatsNewBar } from '../features/updates/WhatsNewBar';
import { checkForUpdate, initUpdater } from '../features/updates/store';

SplashScreen.preventAutoHideAsync().catch(() => {
  // splash already hidden (e.g. fast refresh)
});

export default function RootLayout() {
  const themeMode = useThemeMode();
  const theme = useAppTheme(themeMode);
  // Font keys double as fontFamily names; see features/tracks/tokens.ts.
  const [loaded, error] = useFonts({
    Geist_400Regular,
    Geist_500Medium,
    Geist_600SemiBold,
    GeistMono_400Regular,
    GeistMono_500Medium,
    GeistMono_600SemiBold,
  });

  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync().catch(() => {});
  }, [loaded, error]);

  // Android only: look for a newer GitHub release once the app is up.
  // Skipped in development builds, which a release APK can't replace.
  useEffect(() => {
    initUpdater();
    if (__DEV__) return;
    const t = setTimeout(() => {
      checkForUpdate();
    }, 3000);
    return () => clearTimeout(t);
  }, []);

  // If the fonts fail to load, render anyway with the system fallbacks.
  if (!loaded && !error) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <Stack screenOptions={{ headerShown: false, animation: 'fade' }}>
          <Stack.Screen name="index" />
        </Stack>
        <StatusBar style={theme.isDark ? 'light' : 'dark'} />
        <WhatsNewBar />
        <UpdateBar />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
