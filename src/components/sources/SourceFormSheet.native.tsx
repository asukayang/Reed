import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native';
import { Sheet } from '../mobile-ui';
import { useDavStore } from '../../store/dav';
import type { SaveDavSource } from '../../core/webdav-types';
import type { NativePalette } from '../../theme/native';
import { Card, Divider, ErrorAlert, PillButton, dangerColor, errorText, isDarkPalette, type SourcesStyles } from './shared.native';

export interface SourceFormSheetProps {
  initial: SaveDavSource | null;
  p: NativePalette;
  s: SourcesStyles;
  onDone: () => void;
  onClose: () => void;
  onTestResult?: (sourceId: string, result: { ok: boolean; error?: string }) => void;
}

function FormRow({
  label,
  value,
  onChange,
  placeholder,
  secure,
  autoCapitalize = 'none',
  keyboardType,
  p,
  dark,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secure?: boolean;
  autoCapitalize?: 'none' | 'sentences';
  keyboardType?: KeyboardTypeOptions;
  p: NativePalette;
  dark: boolean;
}) {
  return <View style={localStyles.fieldRow}>
    <Text style={[localStyles.fieldLabel, { color: p.textMuted }]}>{label}</Text>
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={p.textMuted}
      secureTextEntry={secure}
      autoCapitalize={autoCapitalize}
      autoCorrect={false}
      keyboardType={keyboardType}
      keyboardAppearance={dark ? 'dark' : 'light'}
      accessibilityLabel={label}
      style={[localStyles.fieldInput, { color: p.text }]}
    />
  </View>;
}

export function SourceFormSheet({
  initial,
  p,
  s,
  onDone,
  onClose,
  onTestResult,
}: SourceFormSheetProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [endpointUrl, setEndpointUrl] = useState(initial?.endpointUrl ?? '');
  const [username, setUsername] = useState(initial?.username ?? '');
  const [password, setPassword] = useState('');
  const [rootPath, setRootPath] = useState(initial?.rootPath ?? '');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);

  const dark = isDarkPalette(p);
  const editingId = initial?.id ?? null;
  const anyBusy = busy || testing || removing;
  const unsavedConnection = endpointUrl !== initial?.endpointUrl || username !== (initial?.username ?? '')
    || rootPath !== (initial?.rootPath ?? '') || password !== '';

  async function submit() {
    setBusy(true);
    setError(null);
    setTestNotice(null);
    try {
      await useDavStore.getState().saveSource({
        id: editingId,
        name,
        endpointUrl,
        username,
        rootPath,
        password: password === '' ? null : password,
      });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function testExisting() {
    if (!editingId) return;
    setTesting(true);
    setError(null);
    setTestNotice(null);
    try {
      await useDavStore.getState().testSource(editingId);
      useDavStore.setState({ error: null });
      setTestNotice('连接正常');
      onTestResult?.(editingId, { ok: true });
    } catch (e) {
      const msg = errorText(e);
      setError(msg);
      onTestResult?.(editingId, { ok: false, error: msg });
    } finally {
      setTesting(false);
    }
  }

  async function removeExisting() {
    if (!editingId) return;
    setRemoving(true);
    setError(null);
    try {
      await useDavStore.getState().removeSource(editingId);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRemoving(false);
    }
  }

  return <Sheet
    p={p}
    title={editingId ? '编辑 WebDAV' : '添加 WebDAV'}
    onClose={onClose}
    fraction={editingId ? 0.78 : 0.68}
  >
    <Card s={s} inSheet style={localStyles.card}>
      <FormRow
        label="名称"
        value={name}
        onChange={setName}
        placeholder="例如：坚果云 · 个人书库"
        autoCapitalize="sentences"
        p={p}
        dark={dark}
      />
      <Divider s={s} />
      <FormRow
        label="服务地址"
        value={endpointUrl}
        onChange={setEndpointUrl}
        placeholder="https://dav.jianguoyun.com/dav/"
        keyboardType="url"
        p={p}
        dark={dark}
      />
      <Divider s={s} />
      <FormRow
        label="用户名"
        value={username}
        onChange={setUsername}
        placeholder="reader@example.org"
        p={p}
        dark={dark}
      />
      <Divider s={s} />
      <FormRow
        label="应用密码"
        value={password}
        onChange={setPassword}
        placeholder={editingId ? '留空保留已有密码' : '应用密码（可选）'}
        secure
        p={p}
        dark={dark}
      />
      <Divider s={s} />
      <FormRow
        label="书籍根目录"
        value={rootPath}
        onChange={setRootPath}
        placeholder="例如：/books 或留空为服务根目录"
        p={p}
        dark={dark}
      />
    </Card>

    {error ? <ErrorAlert message={error} onDismiss={() => setError(null)} s={s} /> : null}
    {testNotice ? <Text style={[s.rowMeta, s.accentColor, localStyles.notice]}>{testNotice}</Text> : null}

    <View style={localStyles.actions}>
      <PillButton label="取消" onPress={onClose} p={p} s={s} disabled={anyBusy} neutral />
      <PillButton
        label={busy ? '保存中…' : '保存'}
        onPress={() => void submit()}
        p={p}
        s={s}
        primary
        disabled={anyBusy || !name.trim() || !endpointUrl.trim()}
      />
    </View>

    {editingId ? <Card s={s} inSheet style={localStyles.manageCard}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: anyBusy || unsavedConnection }}
        disabled={anyBusy || unsavedConnection}
        onPress={() => void testExisting()}
        style={({ pressed }) => [s.row, pressed && !anyBusy && { opacity: 0.72 }, (anyBusy || unsavedConnection) && s.pillDisabled]}
      >
        <Text style={[s.rowTitle, s.accentColor]}>{testing ? '正在测试连接…' : '测试连接'}</Text>
      </Pressable>
      <Divider s={s} />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: anyBusy }}
        disabled={anyBusy}
        onPress={() => void removeExisting()}
        style={({ pressed }) => [s.row, pressed && !anyBusy && { opacity: 0.72 }, anyBusy && s.pillDisabled]}
      >
        <Text style={[s.rowTitle, { color: dangerColor(p) }]}>{removing ? '移除中…' : '移除书源'}</Text>
      </Pressable>
    </Card> : null}
  </Sheet>;
}

const localStyles = StyleSheet.create({
  card: { marginTop: 4 },
  fieldRow: {
    minHeight: 58,
    paddingHorizontal: 14,
    paddingVertical: 9,
    justifyContent: 'center',
    gap: 3,
  },
  fieldLabel: { fontSize: 11.5, lineHeight: 15, fontWeight: '500' },
  fieldInput: {
    fontSize: 15,
    lineHeight: 20,
    minHeight: 26,
    paddingVertical: 2,
    paddingHorizontal: 0,
  },
  notice: { marginTop: 10, paddingHorizontal: 4 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 14,
  },
  manageCard: { marginTop: 16 },
});
