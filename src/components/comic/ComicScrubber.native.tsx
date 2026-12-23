import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { AccessibilityActionEvent, GestureResponderEvent, LayoutChangeEvent } from 'react-native';
import { clamp } from '../../core/comic';
import { isAndroid, type NativePalette } from '../../theme/native';

const KNOB = isAndroid ? 10 : 22;

export interface ComicScrubberProps {
  p: NativePalette;
  page: number;
  count: number;
  onPreview: (pageIndex: number | null) => void;
  onCommit: (pageIndex: number) => void;
}

/** 漫画底部拖动进度条：按下与拖动实时预览页码，松手跳转，中断取消。 */
export function ComicScrubber({ p, page, count, onPreview, onCommit }: ComicScrubberProps) {
  const [width, setWidth] = useState(0);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const drag = useRef({ startX: 0, startPageX: 0 });

  const ratioForX = (x: number) => {
    const usable = Math.max(1, width - KNOB);
    return clamp((x - KNOB / 2) / usable, 0, 1);
  };
  const pageForRatio = (ratio: number) => (count <= 1 ? 0 : Math.round(ratio * (count - 1)));

  const onGrant = (event: GestureResponderEvent) => {
    const startX = event.nativeEvent.locationX;
    const ratio = ratioForX(startX);
    drag.current = { startX, startPageX: event.nativeEvent.pageX };
    setDragRatio(ratio);
    onPreview(pageForRatio(ratio));
  };

  const onMove = (event: GestureResponderEvent) => {
    const x = drag.current.startX + (event.nativeEvent.pageX - drag.current.startPageX);
    const ratio = ratioForX(x);
    setDragRatio(ratio);
    onPreview(pageForRatio(ratio));
  };

  const onRelease = (event: GestureResponderEvent) => {
    const x = drag.current.startX + (event.nativeEvent.pageX - drag.current.startPageX);
    const ratio = ratioForX(x);
    setDragRatio(null);
    onPreview(null);
    onCommit(pageForRatio(ratio));
  };

  const onTerminate = () => {
    setDragRatio(null);
    onPreview(null);
  };

  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (count <= 1) return;
    if (event.nativeEvent.actionName === 'increment') onCommit(clamp(page + 1, 0, count - 1));
    else if (event.nativeEvent.actionName === 'decrement') onCommit(clamp(page - 1, 0, count - 1));
  };

  const settledRatio = count <= 1 ? 1 : clamp(page / (count - 1), 0, 1);
  const ratio = dragRatio ?? settledRatio;
  const usable = Math.max(0, width - KNOB);
  const knobLeft = usable * ratio;
  const fillWidth = width > 0 ? knobLeft + KNOB / 2 : 0;
  const currentNow = dragRatio === null ? page + 1 : pageForRatio(dragRatio) + 1;

  return (
    <View
      style={s.hit}
      accessibilityRole="adjustable"
      accessibilityLabel="阅读进度"
      accessibilityValue={{ min: 1, max: Math.max(1, count), now: currentNow }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={onAccessibilityAction}
      onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={onGrant}
      onResponderMove={onMove}
      onResponderRelease={onRelease}
      onResponderTerminate={onTerminate}
    >
      <View pointerEvents="none" style={[s.track, isAndroid && { backgroundColor: p.border }]}>
        {isAndroid && <View style={{position: 'absolute', right: 2, top: 3, width: 4, height: 4, borderRadius: 2, backgroundColor: p.accent}} />}
        <View style={[s.fill, { width: fillWidth, backgroundColor: p.accent }]} />
      </View>
      {width > 0 ? (
        <View
          pointerEvents="none"
          style={[
            s.knob,
            {
              left: knobLeft,
              backgroundColor: isAndroid ? p.accent : p.surfaceHover,
              borderColor: isAndroid ? p.accent : dragRatio === null ? 'rgba(255, 255, 255, 0.58)' : 'rgba(255, 255, 255, 0.85)',
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  hit: { flex: 1, height: isAndroid ? 48 : 44, justifyContent: 'center' },
  track: { height: isAndroid ? 10 : 5, borderRadius: 999, backgroundColor: 'rgba(228, 226, 221, 0.22)', overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 999 },
  knob: {
    position: 'absolute',
    width: KNOB,
    height: isAndroid ? 32 : 22,
    borderRadius: KNOB / 2,
    borderWidth: 1,
    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.45)',
  },
});
