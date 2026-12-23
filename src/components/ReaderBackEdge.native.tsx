import { isAndroid } from '../theme/native';
import { useRef } from 'react';
import { View } from 'react-native';

// Keep this strip outside WebView and below the floating controls. Use the same
// save-before-leaving path as the back button instead of popping the stack first.
export function ReaderBackEdge({ onBack }: { onBack: () => void }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  if (isAndroid) return null;
  return <View
    style={{ position: 'absolute', left: 0, width: 24, top: 0, bottom: 0 }}
    onStartShouldSetResponder={() => true}
    onResponderGrant={({ nativeEvent: e }) => {
      start.current = e.touches.length === 1 ? { x: e.pageX, y: e.pageY } : null;
    }}
    onResponderStart={({ nativeEvent: e }) => { if (e.touches.length > 1) start.current = null; }}
    onResponderTerminate={() => { start.current = null; }}
    onResponderRelease={({ nativeEvent: e }) => {
      const from = start.current;
      start.current = null;
      if (!from) return;
      const dx = e.pageX - from.x;
      if (dx >= 52 && dx > Math.abs(e.pageY - from.y) * 1.5) onBack();
    }}
  />;
}
