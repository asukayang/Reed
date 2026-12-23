import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { isAndroid, type NativePalette } from '../theme/native';
import { Glass, Icon } from './mobile-ui';

type Action = { icon: string; title: string; label?: string; run: () => void; active?: boolean; disabled?: boolean };

export function useWideDock(horizontalInsets: number) {
  const { width, height } = useWindowDimensions();
  return isAndroid && width > height && width - horizontalInsets >= 620;
}

export const wideDockStyle = StyleSheet.create({
  panel: { flexDirection: 'row', alignItems: 'center', maxWidth: 900, paddingVertical: 4, gap: 16 },
  navigation: { flex: 1 },
  actions: { width: '43%', borderLeftWidth: StyleSheet.hairlineWidth, paddingLeft: 8 },
});

export function ReaderActions({ p, actions, wide }: { p: NativePalette; actions: Action[]; wide?: boolean }) {
  return <View style={[{ flexDirection: 'row', borderColor: p.border }, wide ? wideDockStyle.actions : { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 4 }]}>
    {actions.map(({ icon, title, label, run, active, disabled }) => {
      const color = active ? p.accent : p.text;
      return <Pressable key={label ?? title} accessibilityRole="button" accessibilityLabel={label ?? title}
        android_ripple={{ color: p.accentSoft }} accessibilityState={{ disabled, selected: active }}
        disabled={disabled} onPress={run} style={({ pressed }) => ({ flex: 1, minHeight: 55, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', gap: 4, opacity: disabled ? .35 : pressed ? .6 : 1 })}>
        <Icon name={icon} color={color} size={21} />
        <Text adjustsFontSizeToFit numberOfLines={1} style={{ fontSize: 12, color }}>{title}</Text>
      </Pressable>;
    })}
  </View>;
}

export function ReturnPosition({ p, bottom, onPress }: { p: NativePalette; bottom: number; onPress: () => void }) {
  return <View pointerEvents="box-none" style={{ position: 'absolute', zIndex: 22, bottom, left: 0, right: 0, alignItems: 'center' }}>
    <Glass p={p}><Pressable accessibilityRole="button" accessibilityLabel="返回原位置" onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 17, minHeight: isAndroid ? 48 : 44 }}>
      <Icon name="arrow.uturn.left" size={17} color={p.accent} /><Text style={{ color: p.accent }}>返回原位置</Text>
    </Pressable></Glass>
  </View>;
}
