import { Pressable, StyleSheet, useWindowDimensions, Text, View } from 'react-native';
import type { ReaderSettings, ReaderTheme, TxtEncoding } from '../../core/types';
import { isAndroid, type NativePalette } from '../../theme/native';
import { Segment, Sheet } from '../mobile-ui';
import { clamp } from './EbookTypes.native';

export interface EbookAppearanceSheetProps {
  p: NativePalette;
  isPdf: boolean;
  settings: ReaderSettings;
  canScroll: boolean;
  textEncoding: TxtEncoding | null;
  canChangeEncoding: boolean;
  onSettingsChange: (patch: Partial<ReaderSettings>) => void;
  onEncodingChange?: (encoding: TxtEncoding) => void;
  onClose: () => void;
}

const THEME_OPTIONS: readonly { id: ReaderTheme | 'system'; label: string; swatch: string; ring: string }[] = [
  { id: 'system', label: '跟随系统', swatch: '#FAF9F6', ring: 'rgba(128,128,128,0.4)' },
  { id: 'paper', label: '素纸', swatch: '#FAF9F6', ring: 'rgba(31, 30, 28, 0.16)' },
  { id: 'sepia', label: '暖羊皮', swatch: '#F4ECD8', ring: 'rgba(43, 36, 28, 0.18)' },
  { id: 'sage', label: '松烟绿', swatch: '#E6EFE8', ring: 'rgba(28, 42, 33, 0.18)' },
  { id: 'dark', label: '墨夜', swatch: '#141416', ring: 'rgba(255, 255, 255, 0.22)' },
];

const FONT_ITEMS = [
  { value: 'system', label: '系统字体' },
  { value: 'serif', label: '宋体' },
  { value: 'kai', label: '楷体' },
  { value: 'sans', label: '黑体' },
] as const;

const ENCODING_ITEMS = [
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030' },
  { value: 'big5', label: 'BIG5' },
  { value: 'utf-16le', label: 'UTF-16LE' },
  { value: 'utf-16be', label: 'UTF-16BE' },
] as const;

const stepValue = (value: number, delta: number, min: number, max: number, digits = 0) =>
  Number(clamp(value + delta, min, max).toFixed(digits));

function Stepper({
  p,
  label,
  display,
  decLabel,
  incLabel,
  canDec,
  canInc,
  onDec,
  onInc,
}: {
  p: NativePalette;
  label: string;
  display: string;
  decLabel: string;
  incLabel: string;
  canDec: boolean;
  canInc: boolean;
  onDec: () => void;
  onInc: () => void;
}) {
  return (
    <View style={s.stepperCol}>
      <Text style={[s.sectionLabel, { color: p.textMuted }]}>{label}</Text>
      <View style={[s.stepperTrack, { backgroundColor: p.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={decLabel}
          disabled={!canDec}
          onPress={onDec}
          style={({ pressed }) => [s.stepBtn, pressed && { opacity: 0.6 }, !canDec && s.disabled]}
        >
          <Text style={[s.stepGlyph, { color: p.text }]}>−</Text>
        </Pressable>
        <View style={[s.stepPill, { backgroundColor: p.card }]}>
          <Text style={[s.stepValue, { color: p.text }]} numberOfLines={1} adjustsFontSizeToFit>
            {display}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={incLabel}
          disabled={!canInc}
          onPress={onInc}
          style={({ pressed }) => [s.stepBtn, pressed && { opacity: 0.6 }, !canInc && s.disabled]}
        >
          <Text style={[s.stepGlyph, { color: p.text }]}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function EbookAppearanceSheet({
  p,
  isPdf,
  settings,
  canScroll,
  textEncoding,
  canChangeEncoding,
  onSettingsChange,
  onEncodingChange,
  onClose,
}: EbookAppearanceSheetProps) {
  const {width} = useWindowDimensions();
  const modes = [
    { value: 'slide', label: '平移' },
    { value: 'cover', label: '覆盖' },
    { value: 'instant', label: '无动画' },
    { value: 'scrolled', label: '连续滚动' },
  ] as const;

  const fraction = isPdf ? 0.36 : textEncoding ? 0.64 : 0.56;

  return (
    <Sheet p={p} title={isPdf ? '主题' : '排版'} onClose={onClose} fraction={fraction}>
      <View style={[s.card, { backgroundColor: p.card }]}>
        <View style={s.block}>
          <Text style={[s.sectionLabel, { color: p.textMuted }]}>阅读主题</Text>
          <View style={s.swatches}>
            {THEME_OPTIONS.map(option => {
              const selected = (settings.followSystemTheme ? 'system' : settings.theme) === option.id;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="radio"
                  accessibilityLabel={option.label}
                  accessibilityState={{ checked: selected }}
                  onPress={() => onSettingsChange(option.id === 'system' ? { followSystemTheme: true }
                    : { theme: option.id, followSystemTheme: false })}
                  style={s.swatchBtn}
                >
                  <View
                    style={[
                      s.swatchRing,
                      selected
                        ? { borderColor: p.accent, borderWidth: 2 }
                        : { borderColor: 'transparent', borderWidth: 2 },
                    ]}
                  >
                    <View
                      style={[
                        s.swatchDot,
                        { backgroundColor: option.swatch, borderColor: option.ring, overflow: 'hidden' },
                      ]}
                    >
                      {option.id === 'system' && <View style={{ width: '50%', height: '100%', backgroundColor: '#141416' }} />}
                    </View>
                  </View>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={[
                      s.swatchLabel,
                      { color: selected ? p.accent : p.text, fontWeight: selected ? '600' : '400' },
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {isPdf ? (
          <Text style={[s.pdfHint, { color: p.textMuted }]}>PDF 保留原始版式，使用底部栏缩放和跳页。</Text>
        ) : (
          <>
            <View style={s.block}>
              <View style={s.fontHeader}>
                <Text style={[s.sectionLabel, { color: p.textMuted }]}>正文字体</Text>
                {canScroll && (
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityLabel="字体加粗"
                    accessibilityState={{ checked: !!settings.fontBold }}
                    hitSlop={6}
                    style={[s.boldToggle, { backgroundColor: settings.fontBold ? p.text : p.border }]}
                    onPress={() => onSettingsChange({ fontBold: !settings.fontBold })}
                  >
                    <Text style={{ color: settings.fontBold ? p.bg : p.text, fontWeight: '700', fontSize: 14 }}>加粗</Text>
                  </Pressable>
                )}
              </View>
              <Segment
                p={p}
                items={FONT_ITEMS}
                value={settings.fontFamily}
                onChange={value => onSettingsChange({ fontFamily: value as ReaderSettings['fontFamily'] })}
              />
            </View>

            <View style={s.stepperRow}>
              <Stepper
                p={p}
                label="字号"
                display={`${settings.fontSize}px`}
                decLabel="减小字号"
                incLabel="增大字号"
                canDec={settings.fontSize > 14}
                canInc={settings.fontSize < 28}
                onDec={() => onSettingsChange({ fontSize: stepValue(settings.fontSize, -1, 14, 28) })}
                onInc={() => onSettingsChange({ fontSize: stepValue(settings.fontSize, 1, 14, 28) })}
              />
              <Stepper
                p={p}
                label="行高"
                display={settings.lineHeight.toFixed(2)}
                decLabel="减小行高"
                incLabel="增大行高"
                canDec={settings.lineHeight > 1.5}
                canInc={settings.lineHeight < 2.2}
                onDec={() => onSettingsChange({ lineHeight: stepValue(settings.lineHeight, -0.05, 1.5, 2.2, 2) })}
                onInc={() => onSettingsChange({ lineHeight: stepValue(settings.lineHeight, 0.05, 1.5, 2.2, 2) })}
              />
            </View>

            {canScroll && <View style={s.block}>
              <Text style={[s.sectionLabel, { color: p.textMuted }]}>翻页模式</Text>
              <Segment
                p={p}
                items={modes}
                value={settings.turnMode ?? 'slide'}
                onChange={value => onSettingsChange({ turnMode: value as ReaderSettings['turnMode'] })}
              />
            </View>}

            {isAndroid && width >= 840 && settings.turnMode !== 'scrolled' ? <View style={s.block}>
              <Text style={[s.sectionLabel, { color: p.textMuted }]}>页面栏数</Text>
              <Segment p={p} items={[{value: 'single', label: '单栏'}, {value: 'double', label: '双栏'}]}
                value={settings.layout === 'double' ? 'double' : 'single'}
                onChange={value => onSettingsChange({ layout: value === 'double' ? 'double' : 'single' })} />
            </View> : null}

            {textEncoding ? (
              <View style={[s.block, !canChangeEncoding && s.disabled]} pointerEvents={canChangeEncoding ? 'auto' : 'none'}>
                <Text style={[s.sectionLabel, { color: p.textMuted }]}>文本编码</Text>
                <Segment
                  p={p}
                  items={ENCODING_ITEMS}
                  value={textEncoding}
                  onChange={value => onEncodingChange?.(value as TxtEncoding)}
                />
              </View>
            ) : null}
          </>
        )}
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderCurve: 'continuous',
    padding: 14,
    gap: 14,
    marginTop: 4,
  },
  block: {
    gap: 8,
  },
  fontHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  boldToggle: { paddingHorizontal: 14, height: 32, borderRadius: 16, justifyContent: 'center' },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  swatches: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'flex-start',
  },
  swatchBtn: {
    flex: 1,
    minHeight: 62,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  swatchRing: {
    width: 44,
    height: 44,
    borderRadius: 22,
    padding: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchDot: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
  },
  swatchLabel: {
    fontSize: 12.5,
  },
  stepperRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  stepperCol: {
    flex: 1,
    minWidth: 142,
    gap: 8,
  },
  stepperTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 24,
    padding: 4,
  },
  stepBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepGlyph: {
    fontSize: 17,
    fontWeight: '500',
  },
  stepPill: {
    flex: 1,
    minHeight: 38,
    borderRadius: 20,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 1px 4px #00000018',
  },
  stepValue: {
    fontSize: 13.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  pdfHint: {
    fontSize: 13,
    lineHeight: 19,
  },
  disabled: {
    opacity: 0.4,
  },
});
