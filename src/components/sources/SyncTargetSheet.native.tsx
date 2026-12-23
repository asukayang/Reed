import { Fragment, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icon, Sheet } from '../mobile-ui';
import { useDavStore } from '../../store/dav';
import type { DavSource, SyncStatus } from '../../core/webdav-types';
import type { NativePalette } from '../../theme/native';
import {
  Card,
  Divider,
  ErrorAlert,
  PillButton,
  SectionLabel,
  SYNC_LABEL,
  errorText,
  formatShortTime,
  hostLabel,
  isDarkPalette,
  type SourcesStyles,
} from './shared.native';

export interface SyncTargetSheetProps {
  sources: DavSource[];
  sync: SyncStatus | null;
  p: NativePalette;
  s: SourcesStyles;
  onClose: () => void;
  onAddSource: () => void;
}

export function SyncTargetSheet({
  sources,
  sync,
  p,
  s,
  onClose,
  onAddSource,
}: SyncTargetSheetProps) {
  const target = sync?.target ?? null;
  const [sourceId, setSourceId] = useState(target?.sourceId ?? '');
  const [rootPath, setRootPath] = useState(target?.rootPath ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dark = isDarkPalette(p);
  const targetName = target
    ? sources.find(item => item.id === target.sourceId)?.name ?? target.sourceId
    : null;
  const lastTime = formatShortTime(sync?.lastSuccessAt ?? null);

  async function applyTarget() {
    if (!sourceId) return;
    setBusy(true);
    setError(null);
    try {
      await useDavStore.getState().setSyncTarget({ sourceId, rootPath });
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function clearTarget() {
    setBusy(true);
    setError(null);
    try {
      await useDavStore.getState().setSyncTarget(null);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return <Sheet p={p} title="阅读记录同步" onClose={onClose} fraction={0.68}>
    {target ? <Card s={s} inSheet style={localStyles.summaryCard}>
      <View style={s.row}>
        <View style={s.rowBody}>
          <Text style={s.rowTitle} numberOfLines={1}>
            当前目标：{targetName} / {target.rootPath || '服务根目录'}
          </Text>
          <Text style={s.rowMeta}>
            {sync ? SYNC_LABEL[sync.state] : '…'}
            {sync?.pendingCount ? ` · 待同步 ${sync.pendingCount} 项` : ''}
            {lastTime ? ` · 最近成功 ${lastTime}` : ''}
          </Text>
        </View>
      </View>
    </Card> : null}

    <SectionLabel text="同步书源" s={s} />
    <Card s={s} inSheet>
      {sources.length ? sources.map((source, index) => {
        const selected = sourceId === source.id;
        return <Fragment key={source.id}>
          {index > 0 ? <Divider s={s} /> : null}
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            onPress={() => {
              setSourceId(source.id);
              setRootPath(source.rootPath);
            }}
            style={({ pressed }) => [s.row, pressed && { opacity: 0.72 }]}
          >
            <Icon name="externaldrive" color={selected ? p.accent : p.textMuted} size={18} />
            <View style={s.rowBody}>
              <Text style={[s.rowTitle, selected && s.accentColor]} numberOfLines={1}>{source.name}</Text>
              <Text style={s.rowMeta} numberOfLines={1}>{hostLabel(source.endpointUrl)}</Text>
            </View>
            {selected ? <Icon name="checkmark" color={p.accent} size={16} /> : null}
          </Pressable>
        </Fragment>;
      }) : <>
        <View style={s.row}>
          <Text style={s.rowMeta}>尚未添加 WebDAV 书源。</Text>
        </View>
        <Divider s={s} />
        <Pressable
          accessibilityRole="button"
          onPress={onAddSource}
          style={({ pressed }) => [s.row, pressed && { opacity: 0.72 }]}
        >
          <Text style={s.rowAccentText}>＋ 添加 WebDAV 书源</Text>
        </Pressable>
      </>}
    </Card>

    <SectionLabel text="同步目录" s={s} />
    <Card s={s} inSheet>
      <View style={localStyles.inputBox}>
        <TextInput
          value={rootPath}
          onChangeText={setRootPath}
          placeholder="可写目录（留空为服务根目录）"
          placeholderTextColor={p.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardAppearance={dark ? 'dark' : 'light'}
          accessibilityLabel="同步目录"
          style={[localStyles.input, { color: p.text }]}
        />
      </View>
    </Card>

    {error ? <ErrorAlert message={error} onDismiss={() => setError(null)} s={s} /> : null}

    <View style={localStyles.actions}>
      <PillButton
        label="取消同步"
        onPress={() => void clearTarget()}
        p={p}
        s={s}
        disabled={!target || busy}
        neutral
      />
      <PillButton
        label={busy ? '保存中…' : '设为同步目录'}
        onPress={() => void applyTarget()}
        p={p}
        s={s}
        primary
        disabled={!sourceId || busy}
      />
    </View>
  </Sheet>;
}

const localStyles = StyleSheet.create({
  summaryCard: { marginTop: 4 },
  inputBox: {
    minHeight: 48,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  input: {
    fontSize: 15,
    lineHeight: 20,
    minHeight: 34,
    paddingVertical: 6,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 16,
  },
});
