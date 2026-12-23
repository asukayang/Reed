import { useMemo, useSyncExternalStore } from 'react';
import { useReaderStore } from '../store/reader';

const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function subscribe(notify: () => void) {
  media?.addEventListener('change', notify);
  return () => media?.removeEventListener('change', notify);
}
function useSystemPaper() {
  return useSyncExternalStore(subscribe, () => !!media?.matches, () => false) ? 'dark' : 'paper';
}
export function useAppTheme() {
  const appearance = useReaderStore(s => s.settings.appAppearance);
  const system = useSystemPaper();
  return appearance === 'system' ? system : appearance === 'dark' ? 'dark' : 'paper';
}
export function useReadingSettings() {
  const saved = useReaderStore(s => s.settings);
  const system = useSystemPaper();
  const theme = saved.followSystemTheme ? system : saved.theme;
  return useMemo(() => saved.theme === theme ? saved : { ...saved, theme }, [saved, theme]);
}
