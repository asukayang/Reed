import { useRef, type ReactNode } from 'react';
import { View, type GestureResponderEvent } from 'react-native';

type Contact = { id: number; x: number; y: number; time: number; moved: boolean };

// Observe UIKit touches on the parent, not DOM events in a sandboxed chapter.
// No responder capture or overlay: WKWebView still receives selection and link touches.
export function ReaderSurface({
  children,
  enabled,
  onTap,
  onTurn,
  onScrollGesture,
}: {
  children: ReactNode;
  enabled: boolean;
  onTap(): void;
  onTurn(direction: 'previous' | 'next'): void;
  onScrollGesture?(phase: 'start' | 'previous' | 'next'): void;
}) {
  const start = useRef<Contact | null>(null);
  const cancel = () => {
    start.current = null;
  };
  const begin = ({ nativeEvent: e }: GestureResponderEvent) => {
    const t = e.touches[0];
    start.current =
      enabled && e.touches.length === 1 && t
        ? { id: t.identifier, x: t.pageX, y: t.pageY, time: e.timestamp ?? Date.now(), moved: false }
        : null;
    if (start.current) onScrollGesture?.('start');
  };
  const move = ({ nativeEvent: e }: GestureResponderEvent) => {
    const s = start.current,
      t = e.touches[0];
    if (!enabled || !s || e.touches.length !== 1 || t.identifier !== s.id) return cancel();
    const dx = Math.abs(t.pageX - s.x),
      dy = Math.abs(t.pageY - s.y);
    if (!onScrollGesture && dy > 15 && dy > dx * 1.4) return cancel();
    if (Math.hypot(dx, dy) > 10) s.moved = true;
  };
  const end = ({ nativeEvent: e }: GestureResponderEvent) => {
    const s = start.current;
    cancel();
    if (!enabled || !s || e.touches.length) return;
    const t = Array.from(e.changedTouches).find((touch) => touch.identifier === s.id);
    if (!t) return;
    const dx = t.pageX - s.x,
      dy = t.pageY - s.y,
      elapsed = (e.timestamp ?? Date.now()) - s.time;
    if (!s.moved && Math.hypot(dx, dy) <= 10 && elapsed < 400) onTap();
    else if (onScrollGesture) {
      if (Math.abs(dy) >= 32 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        onScrollGesture(dy < 0 ? 'next' : 'previous');
      }
    } else if (Math.abs(dx) >= (elapsed < 250 ? 20 : 32) && Math.abs(dx) > Math.abs(dy) * 1.15) {
      onTurn(dx < 0 ? 'next' : 'previous');
    }
  };
  return (
    <View
      testID="reader-native-page-surface"
      collapsable={false}
      style={{ flex: 1 }}
      onTouchStart={begin}
      onTouchMove={move}
      onTouchCancel={cancel}
      onTouchEnd={end}
    >
      {children}
    </View>
  );
}
