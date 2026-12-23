import { createContext, useContext, useEffect, useState, type ReactNode, type ComponentProps } from 'react';
import { AccessibilityInfo, Animated, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { motion, shapes } from '../../theme/android';
import type { NativePalette } from '../../theme/native';

const Preferences = createContext({ solid: true, reduced: true });
export const useMotionPreferences = () => useContext(Preferences);
export function MotionProvider({children}: {children: ReactNode}) {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReduced(value); });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => { active = false; subscription.remove(); };
  }, []);
  return <Preferences.Provider value={{solid: true, reduced}}>{children}</Preferences.Provider>;
}

type SymbolName = NonNullable<Extract<ComponentProps<typeof SymbolView>['name'], {android?: unknown}>['android']>;
const symbols: Record<string, SymbolName> = {
  'books.vertical': 'import_contacts', 'books.vertical.fill': 'auto_stories', booksVertical: 'auto_stories',
  externaldrive: 'cloud', 'externaldrive.fill': 'cloud', magnifyingglass: 'search',
  xmark: 'close', 'xmark.circle.fill': 'cancel', 'chevron.left': 'arrow_back', 'chevron.right': 'chevron_right', 'chevron.down': 'expand_more', 'chevron.up': 'expand_less',
  plus: 'add', minus: 'remove', 'circle.lefthalf.filled': 'contrast', 'circle.righthalf.filled': 'contrast',
  'list.bullet': 'format_list_bulleted', 'list.bullet.rectangle': 'list_alt', bookmark: 'bookmark_border', 'bookmark.fill': 'bookmark',
  bookmarks: 'bookmarks', 'bookmark.square': 'bookmarks', 'arrow.clockwise': 'refresh', 'arrow.triangle.2.circlepath': 'sync',
  folder: 'folder_open', 'folder.fill': 'folder', doc: 'description', 'doc.text': 'description', 'doc.fill': 'description',
  'book.closed': 'book', book: 'book', icloud: 'cloud', 'icloud.and.arrow.down': 'cloud_download', 'icloud.and.arrow.up': 'cloud_upload',
  'arrow.down.circle': 'download', 'arrow.up.circle': 'upload', 'eye.slash': 'visibility_off', trash: 'delete', checkmark: 'check',
  ellipsis: 'more_horiz', 'ellipsis.circle': 'more_horiz', laptopcomputer: 'devices', 'exclamationmark.circle': 'error',
  'exclamationmark.triangle': 'warning', 'arrow.left': 'arrow_back', 'arrow.right': 'arrow_forward', pencil: 'edit',
  'arrow.up': 'arrow_upward', 'arrow.down': 'arrow_downward', 'photo.on.rectangle': 'photo_library', photo: 'image',
  'rectangle.split.2x1': 'view_column', 'rectangle.portrait': 'article', 'arrow.left.arrow.right': 'swap_horiz',
  'text.alignleft': 'format_align_left', house: 'home', 'house.fill': 'home', 'sun.max': 'light_mode', 'sun.max.fill': 'light_mode',
  'moon.fill': 'dark_mode', paintpalette: 'palette', 'square.and.arrow.down': 'download', 'square.and.arrow.up': 'upload',
  'arrow.uturn.left': 'undo', 'arrow.up.left': 'north_west', keyboard: 'keyboard', lock: 'lock', 'lock.fill': 'lock',
  star: 'star_border', 'star.fill': 'star',
};
export function Icon({name, color, size = 21}: {name: string; color: string; size?: number}) {
  if (name.startsWith('textformat')) {
    return <Text aria-hidden allowFontScaling={false} style={{color, fontSize: size * .76, fontWeight: '600'}}>Aa</Text>;
  }
  return <SymbolView name={{android: symbols[name] ?? 'circle'}} size={size} tintColor={color} />;
}

type SurfaceProps = {p: NativePalette; children: ReactNode; style?: StyleProp<ViewStyle>; comic?: boolean};
export function Surface({ p, children, style }: SurfaceProps) {
  return <View style={[styles.surface, { backgroundColor: p.controlSurface ?? p.surfaceHover }, style]}>{children}</View>;
}

type ButtonProps = {p: NativePalette; name: string; label: string; onPress: () => void; active?: boolean; disabled?: boolean};
export function IconButton({p, name, label, onPress, active, disabled}: ButtonProps) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }}
    disabled={disabled} onPress={onPress} style={({pressed}) => [styles.target, {
      opacity: disabled ? .38 : 1, backgroundColor: active || pressed ? p.accentSoft : 'transparent',
    }]}>
    <Icon name={name} color={active ? p.onAccentSoft ?? p.text : p.text} />
  </Pressable>;
}

type GroupItem = { value: string; label: string };
function Choice({p, item, selected, onChange, edge}: {p: NativePalette; item: GroupItem; selected: boolean; onChange: (value: string) => void; edge: 'start'|'end'|'middle'}) {
  const {reduced} = useMotionPreferences();
  const [active] = useState(() => new Animated.Value(selected ? 1 : 0));
  useEffect(() => {
    if (reduced) { active.setValue(selected ? 1 : 0); return; }
    const a = Animated.spring(active, {toValue: selected ? 1 : 0, stiffness: motion.spatialFast.stiffness, damping: 50, mass: 1, useNativeDriver: false});
    a.start();
    return () => a.stop();
  }, [active, reduced, selected]);
  const inner = active.interpolate({inputRange: [0, 1], outputRange: [8, 40], extrapolate: 'clamp'});
  const outer = active.interpolate({inputRange: [0, 1], outputRange: [18, 40], extrapolate: 'clamp'});
  const left = edge === 'start' ? outer : inner;
  const right = edge === 'end' ? outer : inner;
  return <Pressable accessibilityRole="tab" accessibilityState={{selected}} onPress={() => onChange(item.value)} style={styles.choice}>
    {({pressed}) => <Animated.View style={[styles.choiceSurface, {
      backgroundColor: selected || pressed ? p.accentSoft : p.surface,
      borderTopLeftRadius: left, borderBottomLeftRadius: left, borderTopRightRadius: right, borderBottomRightRadius: right,
    }]}>
      <Text style={{ textAlign: 'center', color: selected ? p.onAccentSoft ?? p.text : p.text, fontSize: 14, fontWeight: selected ? '700' : '500' }}>{item.label}</Text>
    </Animated.View>}
  </Pressable>;
}
export function ConnectedGroup({ p, items, value, onChange }: { p: NativePalette; items: readonly GroupItem[]; value: string; onChange: (value: string) => void }) {
  return <View style={styles.group}>{items.map((item, i) => <Choice key={item.value} p={p} item={item} selected={item.value === value} onChange={onChange} edge={i === 0 ? 'start' : i + 1 === items.length ? 'end' : 'middle'} />)}</View>;
}

export function BottomSheet({ p, title, onClose, children, fraction = .55, scroll = true }: Omit<SurfaceProps, 'style'> & { title: string; onClose: () => void; fraction?: number; scroll?: boolean }) {
  const { reduced } = useMotionPreferences();
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [offset] = useState(() => new Animated.Value(0));
  const restore = () => {
    if (reduced) offset.setValue(0);
    else Animated.spring(offset, {toValue: 0, damping: 44, stiffness: motion.spatialDefault.stiffness, useNativeDriver: true}).start();
  };
  const drag = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderMove: (_, g) => { if (!reduced) offset.setValue(Math.max(0,g.dy)); },
    onPanResponderTerminate: restore,
    onPanResponderRelease: (_, g) => {
      if (g.dy > 75 || g.vy > 1.1) onClose();
      else { if (g.dy < -50 || g.vy < -1.1) setExpanded(true); restore(); }
    },
  });
  return <Modal transparent statusBarTranslucent navigationBarTranslucent visible animationType={reduced ? 'fade' : 'slide'} onRequestClose={onClose}>
    <View style={{flex: 1, justifyContent: 'flex-end', paddingTop: insets.top + 4}}>
      <Pressable accessible={false} onPress={onClose} style={[StyleSheet.absoluteFill, {backgroundColor: p.scrim ?? '#00000066'}]} />
      <Animated.View accessibilityViewIsModal style={{alignSelf: 'center', width: '100%', maxWidth: 660, flexShrink: 1,
        height: Math.max(270, height * (expanded ? .95 : Math.min(.93, fraction * Math.max(1, fontScale)))), transform: [{translateY: offset}]}}>
        <View style={[styles.sheet, {backgroundColor: p.surface,
          paddingHorizontal: Math.max(16, insets.left, insets.right), paddingBottom: Math.max(12, insets.bottom)}]}>
          <View {...drag.panHandlers}>
            <View style={{width: 36, height: 4, marginTop: 10, alignSelf: 'center', borderRadius: 4, backgroundColor: p.textMuted}} />
            <View style={{flexDirection: 'row', alignItems: 'center', minHeight: 52}}>
              <Text accessibilityRole="header" style={{flex: 1, color: p.text, fontSize: 22, fontWeight: '600'}}>{title}</Text>
              <IconButton p={p} name="xmark" label="关闭" onPress={onClose} />
            </View>
          </View>
          {scroll ? <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{paddingBottom: 12}}>{children}</ScrollView> : children}
        </View>
      </Animated.View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  surface: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderRadius: shapes.full},
  target: {width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center'},
  group: {flexDirection: 'row', gap: 3},
  choice: {flex: 1, minHeight: 48, justifyContent: 'center'},
  choiceSurface: {flexGrow: 1, paddingHorizontal: 3, paddingVertical: 5, justifyContent: 'center', minHeight: 36},
  sheet: {flex: 1, borderTopLeftRadius: shapes.extraLarge, borderTopRightRadius: shapes.extraLarge},
});
