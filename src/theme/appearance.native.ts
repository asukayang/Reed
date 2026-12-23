import { useMemo, useSyncExternalStore } from 'react';
import { Appearance, AppState } from 'react-native';
import { useReaderStore } from '../store/reader';
import type { ReaderSettings, ReaderTheme } from '../core/types';

function subscribe(update: () => void) {
  const appearance = Appearance.addChangeListener(update);
  const foreground = AppState.addEventListener('change', state => {
    if (state === 'active') update();
  });
  return () => { appearance.remove(); foreground.remove(); };
}

const systemDark = () => Appearance.getColorScheme() === 'dark';

export function useAppTheme(): ReaderTheme {
  const dark = useSyncExternalStore(subscribe, systemDark, () => false);
  const preference = useReaderStore(s => s.settings.appAppearance);
  if (preference === 'light') return 'paper';
  if (preference === 'dark') return 'dark';
  return dark ? 'dark' : 'paper';
}

// Only the resolved color reaches the renderer. Never write system changes to disk.
export function useReadingSettings(): ReaderSettings {
  const saved = useReaderStore(s => s.settings);
  const dark = useSyncExternalStore(subscribe, systemDark, () => false);
  const theme = saved.followSystemTheme ? (dark ? 'dark' : 'paper') : saved.theme;
  return useMemo(() => saved.theme === theme ? saved : { ...saved, theme }, [saved, theme]);
}
