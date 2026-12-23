import { Platform, StyleSheet } from 'react-native';
import type { ReaderTheme } from '../core/types';

import { androidPalette } from './android';

export const isAndroid = Platform.OS === 'android';

/* Paper & Ink 既有令牌（docs/design/design-tokens.json）的原生对应值。只搬运数值，不另立视觉。 */
export interface NativePalette {
  bg: string;
  surface: string;
  surfaceHover: string;
  card: string;
  text: string;
  textMuted: string;
  textFaint: string;
  border: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  generatedCover: string;
  generatedInk: string;
  onAccentSoft?: string;
  controlSurface?: string;
  errorContainer?: string;
  onErrorContainer?: string;
  scrim?: string;
}

const PALETTE: Record<ReaderTheme, NativePalette> = {
  paper: { bg: '#FAF9F6', surface: '#F2F0EB', surfaceHover: '#EAE6DD', card: '#FFFFFF', text: '#1F1E1C', textMuted: '#6E6A63', textFaint: '#A39E93', border: 'rgba(31, 30, 28, 0.08)', accent: '#B85D3B', accentSoft: 'rgba(184, 93, 59, 0.12)', onAccent: '#FFFFFF', generatedCover: '#eae0cc', generatedInk: '#44392b' },
  sepia: { bg: '#F4ECD8', surface: '#EAE0C8', surfaceHover: '#E1D5B9', card: '#FBF5E6', text: '#2B241C', textMuted: '#7A6C58', textFaint: '#A79882', border: 'rgba(43, 36, 28, 0.10)', accent: '#9C5A2B', accentSoft: 'rgba(156, 90, 43, 0.14)', onAccent: '#FFFFFF', generatedCover: '#e6d9bd', generatedInk: '#44392b' },
  sage: { bg: '#E6EFE8', surface: '#DAE5DC', surfaceHover: '#CFDCD1', card: '#F1F6F2', text: '#1C2A21', textMuted: '#5B6E60', textFaint: '#899D8E', border: 'rgba(28, 42, 33, 0.09)', accent: '#3A7553', accentSoft: 'rgba(58, 117, 83, 0.14)', onAccent: '#FFFFFF', generatedCover: '#d6e3d8', generatedInk: '#1C2A21' },
  dark: { bg: '#141416', surface: '#1E1E22', surfaceHover: '#28282D', card: '#1B1B1F', text: '#E4E2DD', textMuted: '#8E8C86', textFaint: '#5D5B56', border: 'rgba(255, 255, 255, 0.08)', accent: '#D4825E', accentSoft: 'rgba(212, 130, 94, 0.16)', onAccent: '#141416', generatedCover: '#1E1E22', generatedInk: '#E4E2DD' },
};

const ANDROID = Object.fromEntries(Object.entries(PALETTE).map(([key, p]) => [key, androidPalette(key as ReaderTheme, p)])) as Record<ReaderTheme, NativePalette>;
export const nativePalette = (theme: ReaderTheme): NativePalette => (isAndroid ? ANDROID : PALETTE)[theme];

/** 每个主题生成一次的基础样式；组件用 useMemo(theme) 取，不在渲染期新建。 */
export const baseStyles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingBottom: 40 },
  row: { flexDirection: 'row', alignItems: 'center' },
  grow: { flex: 1, minWidth: 0 },
  center: { alignItems: 'center', justifyContent: 'center' },
  card: { borderWidth: 1, borderRadius: 12, padding: 16 },
  sectionTitle: { fontSize: 15, fontWeight: '600', marginBottom: 12 },
  field: { fontSize: 12, gap: 5 },
  fieldLabel: { fontSize: 12 },
  input: { borderWidth: 1, borderRadius: 9, paddingVertical: 8, paddingHorizontal: 10, fontSize: 13 },
  cardText: { fontSize: 13.5, fontWeight: '600' },
  meta: { fontSize: 11.5 },
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 30 },
  overlaySheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: 14, borderTopRightRadius: 14, padding: 12, paddingBottom: 28, zIndex: 31 },
  overlayAction: { paddingVertical: 13, paddingHorizontal: 14, borderRadius: 8 },
  overlayActionText: { fontSize: 14 },
});

export type BaseStyles = typeof baseStyles;
