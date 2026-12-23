import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ReaderTheme } from '../../core/types';
import type { NativePalette } from '../../theme/native';
import { Glass, Icon, IconButton, Sheet } from '../mobile-ui';
import { dangerColor, type PasswordState } from './EbookTypes.native';

export function EbookStatusOverlay({
  p,
  bookTitle,
  error,
  onBack,
}: {
  p: NativePalette;
  bookTitle: string;
  error: string;
  onBack: () => void;
}) {
  const insets = useSafeAreaInsets();
  const sideLeft = Math.max(16, insets.left);

  return (
    <View style={[StyleSheet.absoluteFill, s.overlay, { backgroundColor: p.bg }]}>
      <View style={[s.topBar, { top: insets.top + 6, left: sideLeft }]}>
        <Glass p={p} style={s.orb}>
          <IconButton p={p} name="chevron.left" label="返回书架" onPress={onBack} />
        </Glass>
      </View>

      {error ? (
        <View style={s.center} accessibilityRole="alert">
          <Icon name="doc.text" color={p.accent} size={38} />
          <Text style={[s.heading, { color: p.text }]}>无法打开这本书</Text>
          <Text style={[s.subtext, { color: p.textMuted }]}>
            {bookTitle} · {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={onBack}
            style={({ pressed }) => [s.primaryPill, { backgroundColor: p.accent }, pressed && s.pressed]}
          >
            <Text style={[s.primaryPillText, { color: p.onAccent }]}>返回书架</Text>
          </Pressable>
        </View>
      ) : (
        <View style={s.center} accessibilityRole="alert">
          <Text style={[s.loadingText, { color: p.textMuted }]}>正在打开…</Text>
        </View>
      )}
    </View>
  );
}

export function EbookPdfPasswordOverlay({
  p,
  theme,
  bookTitle,
  state,
  attempt,
  onSubmit,
  onCancel,
}: {
  p: NativePalette;
  theme: ReaderTheme;
  bookTitle: string;
  state: Exclude<PasswordState, 'none'>;
  attempt: number;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [password, setPassword] = useState('');
  const [dismissedAttempt, setDismissedAttempt] = useState<number | null>(null);
  const sheetOpen = dismissedAttempt !== attempt;
  const danger = dangerColor(theme);
  const sideLeft = Math.max(16, insets.left);
  const sideRight = Math.max(16, insets.right);
  const busy = state === 'submitting';

  const submit = () => {
    if (!password || busy) return;
    const value = password;
    setPassword('');
    onSubmit(value);
  };

  return (
    <View style={[StyleSheet.absoluteFill, s.overlay, { backgroundColor: p.bg }]}>
      <View style={[s.topBar, s.topSpread, { top: insets.top + 6, left: sideLeft, right: sideRight }]}>
        <Glass p={p} style={s.orb}>
          <IconButton p={p} name="chevron.left" label="返回书架" onPress={onCancel} />
        </Glass>
        <Text style={[s.fileName, { color: p.textMuted }]} numberOfLines={1}>
          {bookTitle}
        </Text>
      </View>

      <View style={s.center}>
        <Icon name="lock" color={p.accent} size={36} />
        <Text style={[s.heading, { color: p.text }]}>此 PDF 需要密码</Text>
        <Text style={[s.subtext, { color: p.textMuted }]} numberOfLines={2}>
          {bookTitle}
        </Text>
        {state === 'retry' ? (
          <Text accessibilityRole="alert" style={[s.errorHint, { color: danger }]}>
            密码不正确，请重试
          </Text>
        ) : null}
        {!sheetOpen ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setDismissedAttempt(null)}
            style={({ pressed }) => [s.primaryPill, { backgroundColor: p.accent }, pressed && s.pressed]}
          >
            <Text style={[s.primaryPillText, { color: p.onAccent }]}>输入密码</Text>
          </Pressable>
        ) : null}
      </View>

      {sheetOpen ? (
        <Sheet p={p} title="输入密码" onClose={() => setDismissedAttempt(attempt)} fraction={0.34}>
          <View style={[s.inputCard, { backgroundColor: p.card }]}>
            <Text style={[s.inputLabel, { color: p.text }]}>文档密码</Text>
            <TextInput
              accessibilityLabel="PDF 密码"
              style={[s.passwordInput, { color: p.text }]}
              value={password}
              onChangeText={value => {
                if (!busy) setPassword(value);
              }}
              secureTextEntry
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              placeholder="请输入密码"
              placeholderTextColor={p.textFaint}
              onSubmitEditing={submit}
            />
          </View>
          {state === 'retry' ? (
            <Text accessibilityRole="alert" style={[s.sheetError, { color: danger }]}>
              密码不正确，请重试
            </Text>
          ) : null}
          <View style={s.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={onCancel}
              style={({ pressed }) => [s.secondaryPill, { backgroundColor: p.border }, pressed && s.pressed]}
            >
              <Text style={[s.secondaryPillText, { color: p.text }]}>取消</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!password || busy}
              onPress={submit}
              style={({ pressed }) => [
                s.primaryPill,
                s.actionPill,
                { backgroundColor: p.accent },
                pressed && s.pressed,
                (!password || busy) && s.disabled,
              ]}
            >
              <Text style={[s.primaryPillText, { color: p.onAccent }]}>{busy ? '打开中…' : '打开'}</Text>
            </Pressable>
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

export function EbookPageJumpSheet({
  p,
  theme,
  currentPage,
  pageCount,
  onJump,
  onClose,
}: {
  p: NativePalette;
  theme: ReaderTheme;
  currentPage: number;
  pageCount: number;
  onJump: (page: number) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => (currentPage > 0 ? String(currentPage) : ''));
  const parsed = draft.length > 0 ? Number(draft) : NaN;
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= pageCount;
  const outOfRange = draft.length > 0 && !valid;
  const danger = dangerColor(theme);

  const commit = () => {
    if (!valid) return;
    onJump(parsed);
  };

  return (
    <Sheet p={p} title="跳转到指定页" onClose={onClose} fraction={0.34}>
      <View style={[s.inputCard, { backgroundColor: p.card }]}>
        <Text style={[s.inputLabel, { color: p.text }]}>页码</Text>
        <TextInput
          accessibilityLabel="PDF 页码"
          style={[s.pageInput, { color: p.accent }]}
          value={draft}
          onChangeText={value => setDraft(value.replace(/[^0-9]/g, ''))}
          keyboardType="number-pad"
          returnKeyType="go"
          autoFocus
          selectTextOnFocus
          placeholder={String(Math.max(1, currentPage))}
          placeholderTextColor={p.textFaint}
          onSubmitEditing={commit}
        />
        <Text style={[s.pageTotal, { color: p.textMuted }]}>/ {pageCount}</Text>
      </View>
      {outOfRange ? (
        <Text style={[s.sheetError, { color: danger }]}>请输入 1–{pageCount} 之间的页码</Text>
      ) : null}
      <View style={s.actions}>
        <Pressable
          accessibilityRole="button"
          onPress={onClose}
          style={({ pressed }) => [s.secondaryPill, { backgroundColor: p.border }, pressed && s.pressed]}
        >
          <Text style={[s.secondaryPillText, { color: p.text }]}>取消</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={valid ? `跳转到第 ${parsed} 页` : '跳转'}
          disabled={!valid}
          onPress={commit}
          style={({ pressed }) => [
            s.primaryPill,
            s.actionPill,
            { backgroundColor: p.accent },
            pressed && s.pressed,
            !valid && s.disabled,
          ]}
        >
          <Text style={[s.primaryPillText, { color: p.onAccent }]}>跳转</Text>
        </Pressable>
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  overlay: {
    zIndex: 30,
  },
  topBar: {
    position: 'absolute',
    zIndex: 31,
    flexDirection: 'row',
    alignItems: 'center',
  },
  topSpread: {
    justifyContent: 'space-between',
    gap: 12,
  },
  orb: {
    width: 48,
    height: 48,
    padding: 2,
  },
  fileName: {
    flexShrink: 1,
    fontSize: 13,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  heading: {
    fontSize: 19,
    fontWeight: '700',
    marginTop: 14,
    textAlign: 'center',
  },
  subtext: {
    fontSize: 13.5,
    lineHeight: 20,
    marginTop: 8,
    textAlign: 'center',
    maxWidth: 300,
  },
  loadingText: {
    fontSize: 14,
  },
  errorHint: {
    fontSize: 13,
    marginTop: 10,
    textAlign: 'center',
  },
  inputCard: {
    borderRadius: 20,
    borderCurve: 'continuous',
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 4,
  },
  inputLabel: {
    fontSize: 15,
    fontWeight: '500',
  },
  passwordInput: {
    flex: 1,
    minHeight: 44,
    fontSize: 15,
    textAlign: 'right',
    paddingVertical: 0,
  },
  pageInput: {
    flex: 1,
    minHeight: 44,
    fontSize: 18,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    paddingVertical: 0,
  },
  pageTotal: {
    fontSize: 14,
    fontVariant: ['tabular-nums'],
  },
  sheetError: {
    fontSize: 12.5,
    marginTop: 8,
    paddingHorizontal: 4,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
  },
  primaryPill: {
    minHeight: 44,
    borderRadius: 999,
    borderCurve: 'continuous',
    paddingHorizontal: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 22,
  },
  actionPill: {
    marginTop: 0,
    minWidth: 88,
  },
  primaryPillText: {
    fontSize: 15,
    fontWeight: '600',
  },
  secondaryPill: {
    minHeight: 44,
    minWidth: 84,
    borderRadius: 999,
    borderCurve: 'continuous',
    paddingHorizontal: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryPillText: {
    fontSize: 15,
    fontWeight: '500',
  },
  pressed: {
    opacity: 0.72,
  },
  disabled: {
    opacity: 0.42,
  },
});
