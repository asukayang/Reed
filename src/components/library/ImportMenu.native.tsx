import { useEffect, useMemo, useState } from 'react';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isAndroid, type NativePalette } from '../../theme/native';
import { Fab } from '../m3e/Fab';
import { Glass, Icon, useGlassPreferences } from '../mobile-ui';

const MENU_WIDTH = 216;

function makeStyles(p: NativePalette) {
  return StyleSheet.create({
    backdrop: { backgroundColor: 'transparent' },
    anchor: { position: 'absolute', width: MENU_WIDTH },
    glass: {
      flexDirection: 'column',
      alignItems: 'stretch',
      justifyContent: 'flex-start',
      borderRadius: 24,
      paddingVertical: 6,
      paddingHorizontal: 8,
    },
    scroll: { width: '100%' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      minHeight: 46,
      paddingHorizontal: 10,
      borderRadius: 16,
      borderCurve: 'continuous',
    },
    rowPressed: { backgroundColor: p.accentSoft },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: p.border,
      marginHorizontal: 10,
    },
    label: { flex: 1, fontSize: 15, fontWeight: '500', color: p.text },
  });
}

export interface ImportMenuProps {
  visible: boolean;
  top: number;
  right: number;
  bottom?: number;
  p: NativePalette;
  busy: boolean;
  onClose: () => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
}

export function ImportMenu({
  visible,
  top,
  right, bottom,
  p,
  busy,
  onClose,
  onImportFiles,
  onImportFolder,
}: ImportMenuProps) {
  const { reduced } = useGlassPreferences();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const s = useMemo(() => makeStyles(p), [p]);
  const [progress] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!visible) {
      progress.setValue(0);
      return;
    }
    if (reduced) {
      Animated.timing(progress, { toValue: 1, duration: 120, useNativeDriver: true }).start();
    } else {
      progress.setValue(0);
      Animated.spring(progress, { toValue: 1, damping: 24, stiffness: 320, useNativeDriver: true }).start();
    }
  }, [visible, reduced, progress]);

  if (!visible) return null;

  const maxHeight = Math.max(112, height - (bottom ?? top) - insets.bottom - 16);
  const animStyle = reduced
    ? { opacity: progress }
    : {
        opacity: progress,
        transform: [
          { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) },
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }) },
        ],
      };

  return (
    <Modal
      transparent
      visible
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent={isAndroid}
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right', 'portrait-upside-down']}
    >
      <Pressable
        style={[StyleSheet.absoluteFill, s.backdrop]}
        accessibilityRole="button"
        accessibilityLabel="关闭导入菜单"
        onPress={onClose}
      />
      <Animated.View
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        style={[s.anchor, bottom === undefined ? { top, right } : { bottom, right }, animStyle]}
      >
        <Glass p={p} style={[s.glass, { maxHeight }, isAndroid && {backgroundColor: 'transparent', paddingHorizontal: 0}]}>
          <ScrollView style={s.scroll} bounces={false} keyboardShouldPersistTaps="handled">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="导入本地文件"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={onImportFiles}
              style={({ pressed }) => [s.row, isAndroid && {backgroundColor: p.accentSoft, minHeight: 48, borderRadius: 24}, pressed && s.rowPressed, busy && { opacity: 0.45 }]}
            >
              <Icon name="doc" color={p.text} size={19} />
              <Text style={s.label}>导入本地文件</Text>
            </Pressable>
            <View style={isAndroid ? {height: 8} : s.divider} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="导入图片文件夹"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={onImportFolder}
              style={({ pressed }) => [s.row, pressed && s.rowPressed, busy && { opacity: 0.45 }]}
            >
              <Icon name="folder" color={p.text} size={19} />
              <Text style={s.label}>导入图片文件夹</Text>
            </Pressable>
          </ScrollView>
        </Glass>
        {isAndroid && <Fab p={p} icon="xmark" label="关闭导入菜单" expanded onPress={onClose} style={{alignSelf: 'flex-end', marginTop: 8}} />}
      </Animated.View>
    </Modal>
  );
}
