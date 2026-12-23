import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { EbookReaderProps } from '../core/types';

/** Windows/Expo Web resolves EbookReader.web.tsx. iOS WebView bridge is outside W0. */
export default function EbookReader({ book, onBack }: EbookReaderProps) {
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 }}>
    <Text>{book.title}</Text>
    <Text>电子书阅读目前仅支持 Windows。</Text>
    <Pressable onPress={onBack} accessibilityRole="button"><Text>返回书架</Text></Pressable>
  </View>;
}
