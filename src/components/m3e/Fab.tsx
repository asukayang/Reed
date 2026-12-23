import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import type { NativePalette } from '../../theme/native';
import { Icon } from '../mobile-ui';

export function Fab({p, icon, label, text, disabled, onPress, style, expanded}: {
  p: NativePalette; icon: string; label: string; text?: string; disabled?: boolean; expanded?: boolean; onPress: () => void; style?: StyleProp<ViewStyle>;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled, expanded}}
    disabled={disabled} onPress={onPress} style={({pressed}) => [s.base, {
      backgroundColor: p.accentSoft, opacity: disabled ? .56 : pressed ? .78 : 1, borderRadius: expanded ? 28 : 17,
    }, text ? {paddingHorizontal: 18} : {width: 56}, style]}>
    <Icon name={icon} color={p.onAccentSoft ?? p.text} size={24}/>
    {text ? <Text style={{color: p.onAccentSoft ?? p.text, fontSize: 14, fontWeight: '700'}}>{text}</Text> : null}
  </Pressable>;
}
const s = StyleSheet.create({
  base: {minWidth: 56, minHeight: 56, gap: 8, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', elevation: 3},
});
