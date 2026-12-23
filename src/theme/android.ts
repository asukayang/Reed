import type { ReaderTheme } from '../core/types';
import type { NativePalette } from './native';
import tokens from '../../src/shared/design/android-m3e/android-m3e-tokens.json';

export const { layout, shapes, typography, motion } = tokens;
export const getAndroidColors = (theme: ReaderTheme) => tokens.colorSchemes[theme];

export function androidPalette(theme: ReaderTheme, cover: NativePalette): NativePalette {
  const c = getAndroidColors(theme);
  // Keep decorative tokens separate from text. The paper primary and sepia secondary text
  // need a slightly darker tone for ordinary text on their reference surfaces.
  return {
    ...cover, bg: c.surface, surface: c.surfaceContainer, surfaceHover: c.surfaceContainerHigh,
    card: c.surfaceContainerLow, text: c.onSurface,
    textMuted: theme === 'sepia' ? '#695B49' : c.onSurfaceVariant, textFaint: c.onSurfaceMuted,
    border: c.outlineVariant, accent: theme === 'paper' ? '#A94D2F' : c.primary,
    accentSoft: c.primaryContainer, onAccent: c.onPrimary,
    onAccentSoft: c.onPrimaryContainer, controlSurface: c.surfaceContainerHigh,
    errorContainer: c.errorContainer, onErrorContainer: c.onErrorContainer, scrim: c.scrim,
  };
}
