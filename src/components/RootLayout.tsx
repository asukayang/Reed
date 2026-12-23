import { useEffect } from 'react';
import { AppState, View } from 'react-native';
import { Stack, useSegments } from 'expo-router';
import { GlassProvider, useGlassPreferences } from './mobile-ui';
import { isAndroid, nativePalette } from '../theme/native';
import { useAppTheme, useReadingSettings } from '../theme/appearance.native';
import { getReaderNative } from '../../modules/pure-reader-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { setReaderForeground } from '../adapters/platform';
import { flushSettings, useReaderStore } from '../store/reader';
import { useDavStore } from '../store/dav';
import { captureActiveScroll, progressWriter } from '../store/progress';

/** Native lifecycle is a disk barrier, never a promise that iOS will keep executing in the background. */
export default function RootLayout() {
  useEffect(() => {
    let disposed = false;
    let lifecycle = Promise.resolve();
    const report = (error: unknown) => useReaderStore.setState({ error: String(error) });
    const update = (active: boolean) => {
      lifecycle = lifecycle.catch(report).then(async () => {
        if (disposed) return;
        if (active) {
          await useReaderStore.getState().initialize();
          await useDavStore.getState().initialize();
          await setReaderForeground(true);
          if (!disposed) await Promise.all([
            useReaderStore.getState().refresh(),
            useDavStore.getState().checkSync(),
          ]);
        } else {
          // Core also records continuously. Never wait for a network upload here.
          try {
            await captureActiveScroll();
            await Promise.all([progressWriter.flush(), flushSettings()]);
          } finally { await setReaderForeground(false); }
        }
      }).catch(report);
    };
    update(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', state => update(state === 'active'));
    return () => { disposed = true; subscription.remove(); };
  }, []);

  return <SafeAreaProvider><GlassProvider><Navigation /></GlassProvider></SafeAreaProvider>;
}

function Navigation() {
  const { reduced } = useGlassPreferences();
  const theme = useAppTheme();
  const reading = useReadingSettings();
  const segments = useSegments();
  const barTheme = segments[0] === 'reader' ? reading.theme : theme;
  useEffect(() => {
    if (!isAndroid) return;
    const apply = () => getReaderNative().setNavigationBarDarkIcons?.(barTheme !== 'dark');
    apply();
    const resume = AppState.addEventListener('change', state => { if (state === 'active') apply(); });
    const focus = AppState.addEventListener('focus', apply);
    return () => { resume.remove(); focus.remove(); };
  }, [barTheme]);
  return <View style={{ flex: 1, backgroundColor: nativePalette(theme).bg }}>
    <Stack screenOptions={({ route }) => {
      const surface = route.name.startsWith('reader/') ? reading.theme : theme;
      return { headerShown: false, contentStyle: { backgroundColor: nativePalette(surface).bg },
        statusBarStyle: isAndroid ? undefined : surface === 'dark' ? 'light' : 'dark',
        animation: reduced ? 'fade' : 'default', gestureEnabled: false };
    }}>
      <Stack.Screen name="sources" options={{ gestureEnabled: !isAndroid }} />
    </Stack>
  </View>;
}
