import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import type { SFSymbol } from 'expo-symbols';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { nativePalette, type NativePalette } from '../../theme/native';
import tokens from '../../../src/shared/design/ios-liquid-glass/ios-liquid-glass-tokens.json';

// Metro can serve clients built before these three view managers were linked.
// Don't evaluate the JS wrappers (which call requireNativeView) on those builds.
const linked = (name: string) => Platform.OS === 'ios' && !!requireOptionalNativeModule(name);
/* eslint-disable @typescript-eslint/no-require-imports -- native view registration must be conditional */
const glass = linked('ExpoGlassEffect') ? require('expo-glass-effect') as typeof import('expo-glass-effect') : null;
const GlassView = glass?.isGlassEffectAPIAvailable() && glass.isLiquidGlassAvailable() ? glass.GlassView : null;
const BlurView = linked('ExpoBlur') ? (require('expo-blur') as typeof import('expo-blur')).BlurView : null;
const SymbolView = linked('SymbolModule') ? (require('expo-symbols') as typeof import('expo-symbols')).SymbolView : null;
/* eslint-enable @typescript-eslint/no-require-imports */
const Preferences = createContext({ solid: true, reduced: true });
export const useGlassPreferences = () => useContext(Preferences);
export function GlassProvider({ children }: { children: ReactNode }) {
  const [solid, setSolid] = useState(true);
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let live = true;
    if (Platform.OS === 'ios') void AccessibilityInfo.isReduceTransparencyEnabled().then(v => { if (live) setSolid(v); });
    void AccessibilityInfo.isReduceMotionEnabled().then(v => { if (live) setReduced(v); });
    const alpha = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setSolid);
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => { live = false; alpha.remove(); motion.remove(); };
  }, []);
  return <Preferences.Provider value={{ solid, reduced }}>{children}</Preferences.Provider>;
}

type Surface = { p: NativePalette; children: ReactNode; style?: StyleProp<ViewStyle>; comic?: boolean };
export function Glass({ p, children, style, comic }: Surface) {
  const { solid } = useGlassPreferences();
  const key = p === nativePalette('dark') ? (comic ? 'comic' : 'dark') : p === nativePalette('sage') ? 'sage' : p === nativePalette('sepia') ? 'sepia' : 'paper';
  const m = tokens.materials[key];
  const scheme = key === 'dark' || key === 'comic' ? 'dark' : 'light';
  const opaque = solid || (!GlassView && !BlurView);
  const radius = StyleSheet.flatten(style)?.borderRadius ?? 999;
  return <View style={[styles.glass, { borderColor: opaque ? p.border : m.specularRim, backgroundColor: opaque ? m.reduceTransparencySurface : 'transparent', boxShadow: `0 5px 17px ${m.shadowColor}` }, style]}>
    {!opaque && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden', borderCurve: 'continuous' }]}>
      {GlassView ? <GlassView colorScheme={scheme} glassEffectStyle={comic ? 'clear' : 'regular'} tintColor={m.glassTint} style={[StyleSheet.absoluteFill, { borderRadius: radius }]} /> : BlurView && <BlurView style={StyleSheet.absoluteFill} tint={scheme} intensity={m.fallbackBlurIntensity} />}
      {!GlassView && <View style={[StyleSheet.absoluteFill, { backgroundColor: m.fallbackSurface }]} />}
    </View>}
    {children}
  </View>;
}

const glyph: Record<string, string> = {
  booksVertical: '▥', 'books.vertical': '▥', 'books.vertical.fill': '▥', externaldrive: '▤', 'externaldrive.fill': '▤', magnifyingglass: '⚲', xmark: '×', 'xmark.circle.fill': '⊗', 'chevron.left': '‹', 'chevron.right': '›', 'chevron.down': '⌄', plus: '＋', minus: '−', 'circle.lefthalf.filled': '◐', 'circle.righthalf.filled': '◑', 'list.bullet': '☰', 'list.bullet.rectangle': '☰', bookmark: '☆', 'bookmark.fill': '★', bookmarks: '☷', 'bookmark.square': '☷', textformat: 'Aa', 'textformat.size': 'Aa', 'arrow.clockwise': '↻', 'arrow.triangle.2.circlepath': '↻', folder: '▱', 'folder.fill': '▰', doc: '▯', 'doc.text': '▤', 'doc.fill': '▯', 'book.closed': '▥', book: '▥', icloud: '☁', 'icloud.and.arrow.down': '↓', 'icloud.and.arrow.up': '↑', 'arrow.down.circle': '↓', 'arrow.up.circle': '↑', 'eye.slash': '隐', trash: '删', checkmark: '✓', ellipsis: '•••', 'ellipsis.circle': '•••', laptopcomputer: '▱', 'exclamationmark.circle': '!', 'exclamationmark.triangle': '⚠', 'arrow.left': '←', 'arrow.right': '→', pencil: '编', 'arrow.up': '↑', 'arrow.down': '↓', 'photo.on.rectangle': '▧', photo: '▧', 'rectangle.split.2x1': '◫', 'rectangle.portrait': '▯', 'arrow.left.arrow.right': '⇄', 'text.alignleft': '☰', 'house': '⌂', 'house.fill': '⌂', 'sun.max': '☼', 'sun.max.fill': '☼', 'moon.fill': '◐', 'paintpalette': '◐', 'square.and.arrow.down': '↓', 'square.and.arrow.up': '↑', 'arrow.uturn.left': '↶', 'arrow.up.left': '↖', 'keyboard': '⌨', 'lock': '▣', 'lock.fill': '▣', 'star': '☆', 'star.fill': '★',
};
export function Icon({ name, color, size = 21 }: { name: string; color: string; size?: number }) {
  if (SymbolView) return <SymbolView name={name as SFSymbol} size={size} tintColor={color} weight="medium" />;
  return <Text allowFontScaling={false} style={{ color, fontSize: size, textAlign: 'center' }}>{glyph[name] ?? '◇'}</Text>;
}
export function IconButton({ p, name, label, onPress, active, disabled }: { p: NativePalette; name: string; label: string; onPress: () => void; active?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.touch, { opacity: disabled ? .38 : 1, backgroundColor: pressed || active ? p.accentSoft : 'transparent' }]}>
    <Icon name={name} color={active ? p.accent : p.text} />
  </Pressable>;
}
export function Segment({ p, items, value, onChange }: { p: NativePalette; items: readonly { value: string; label: string }[]; value: string; onChange: (value: string) => void }) {
  return <View style={[styles.segment, { backgroundColor: p.border }]}>{items.map(item => {
    const selected = item.value === value;
    return <Pressable key={item.value} accessibilityRole="tab" accessibilityState={{ selected }} onPress={() => onChange(item.value)} style={[styles.choice, selected && { backgroundColor: p.card, boxShadow: '0 1px 4px #00000018' }]}>
      <Text style={{ textAlign: 'center', color: selected ? p.text : p.textMuted, fontSize: 14, fontWeight: selected ? '600' : '400' }}>{item.label}</Text>
    </Pressable>;
  })}</View>;
}

export function Sheet({ p, title, onClose, children, fraction = .55, comic, scroll = true }: Omit<Surface, 'style'> & { title: string; onClose: () => void; fraction?: number; scroll?: boolean }) {
  const { reduced } = useGlassPreferences();
  const { height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [offset] = useState(() => new Animated.Value(0));
  function restore() {
    Animated.spring(offset, { ...tokens.motion.sheetPresent, toValue: 0, useNativeDriver: true }).start();
  }
  const drag = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 5 && g.dy > Math.abs(g.dx),
    onPanResponderMove: (_, g) => { if (!reduced) offset.setValue(Math.max(0, g.dy)); },
    onPanResponderTerminationRequest: () => false,
    onPanResponderTerminate: restore,
    onPanResponderRelease: (_, g) => { if (g.dy > 75 || g.vy > 1.1) onClose(); else restore(); },
  });
  return <Modal transparent visible animationType={reduced ? 'fade' : 'slide'} onRequestClose={onClose} supportedOrientations={['portrait','landscape','landscape-left','landscape-right','portrait-upside-down']}>
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end', paddingTop: insets.top + 6 }}>
      <Pressable accessibilityLabel="关闭面板" accessibilityRole="button" onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: '#100d0a24' }]} />
      <Animated.View accessibilityViewIsModal onAccessibilityEscape={onClose} style={{ alignSelf: 'center', width: '100%', maxWidth: 660, maxHeight: '100%', flexShrink: 1, height: Math.max(280, height * Math.min(.94, fraction * Math.max(1, fontScale))), transform: [{ translateY: offset }] }}>
        <Glass p={p} comic={comic} style={{ flex: 1, flexDirection: 'column', alignItems: 'stretch', borderRadius: 36, paddingHorizontal: Math.max(16, insets.left, insets.right), paddingBottom: Math.max(12, insets.bottom) }}>
          <View {...drag.panHandlers} style={{ paddingTop: 9, paddingBottom: 7 }}>
            <View style={{ alignSelf: 'center', width: 38, height: 5, borderRadius: 4, backgroundColor: p.textFaint, opacity: .55 }} />
            <View style={{ flexDirection: 'row', alignItems: 'center' }}><Text accessibilityRole="header" style={{ flex: 1, color: p.text, fontSize: 20, fontWeight: '600' }}>{title}</Text><IconButton p={p} name="xmark" label="关闭" onPress={onClose} /></View>
          </View>
          {scroll ? <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingBottom: 10 }}>{children}</ScrollView> : children}
        </Glass>
      </Animated.View>
    </KeyboardAvoidingView>
  </Modal>;
}
const styles = StyleSheet.create({
  glass: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderRadius: 999, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
  touch: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  segment: { flexDirection: 'row', padding: 4, borderRadius: 24 },
  choice: { flex: 1, minHeight: 44, paddingVertical: 5, justifyContent: 'center', borderRadius: 22 },
});
