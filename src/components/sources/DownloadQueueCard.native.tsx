import { Fragment, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useDavStore } from '../../store/dav';
import { formatBytes, type DownloadTask } from '../../core/webdav-types';
import type { NativePalette } from '../../theme/native';
import {
  Card,
  Divider,
  PillButton,
  ProgressBar,
  STATUS_LABEL,
  SectionLabel,
  errorText,
  isTaskActive,
  taskPercent,
  useBookCache,
  type SourcesStyles,
} from './shared.native';

function taskPriority(status: DownloadTask['status']): number {
  if (isTaskActive(status)) return 0;
  if (status === 'failed' || status === 'cancelled') return 1;
  return 2;
}

function QueueRow({
  task,
  p,
  s,
}: {
  task: DownloadTask;
  p: NativePalette;
  s: SourcesStyles;
}) {
  const active = isTaskActive(task.status);
  const completed = task.status === 'completed';
  const failed = task.status === 'failed';
  const cancelled = task.status === 'cancelled';
  const pct = taskPercent(task);
  const { cache, clearing, clear } = useBookCache(completed ? task.bookId : null);

  const sizeText = task.totalBytes != null
    ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`
    : task.isDirectory
      ? '图片目录'
      : task.downloadedBytes > 0
        ? formatBytes(task.downloadedBytes)
        : null;

  const completedSize = task.totalBytes != null
    ? formatBytes(task.totalBytes)
    : task.isDirectory
      ? '图片目录'
      : task.downloadedBytes > 0
        ? formatBytes(task.downloadedBytes)
        : null;

  const canClearCache = completed && !!cache?.cached && !!cache.hasRemote;

  return <View style={localStyles.item}>
    <View style={localStyles.headRow}>
      <View style={s.rowBody}>
        <Text style={s.rowTitle} numberOfLines={1}>{task.name}</Text>
        {active ? <Text style={s.rowMeta} numberOfLines={1}>
          {STATUS_LABEL[task.status]}
          {pct !== null ? ` · ${pct}%` : ''}
          {sizeText ? ` · ${sizeText}` : ''}
        </Text> : null}
        {failed ? <Text style={s.rowDanger} numberOfLines={2}>
          {task.error || STATUS_LABEL.failed}
        </Text> : null}
        {cancelled ? <Text style={s.rowMeta} numberOfLines={1}>
          {STATUS_LABEL.cancelled}
        </Text> : null}
        {completed ? <Text style={s.rowMeta} numberOfLines={1}>
          {cache
            ? cache.cached
              ? `本地已缓存${completedSize ? ` · ${completedSize}` : ''}`
              : '未缓存'
            : `已完成${completedSize ? ` · ${completedSize}` : ''}`}
        </Text> : null}
      </View>

      {active ? <Pressable
        accessibilityRole="button"
        accessibilityLabel={`取消下载 ${task.name}`}
        onPress={() => {
          void useDavStore.getState().cancelDownload(task.id)
            .catch(e => useDavStore.setState({ error: errorText(e) }));
        }}
        style={({ pressed }) => [s.textAction, pressed && { opacity: 0.65 }]}
      >
        <Text style={s.rowAccentText}>取消</Text>
      </Pressable> : null}

      {failed || cancelled ? <PillButton
        label="重试"
        compact
        p={p}
        s={s}
        onPress={() => {
          void useDavStore.getState().retryDownload(task.id)
            .catch(e => useDavStore.setState({ error: errorText(e) }));
        }}
      /> : null}

      {canClearCache ? <PillButton
        label={clearing ? '清理中…' : '清理缓存'}
        compact
        disabled={clearing}
        p={p}
        s={s}
        onPress={() => void clear()}
      /> : null}
    </View>

    {active ? <ProgressBar percent={pct} s={s} /> : null}
  </View>;
}

export function DownloadQueueCard({
  downloads,
  p,
  s,
}: {
  downloads: DownloadTask[];
  p: NativePalette;
  s: SourcesStyles;
}) {
  const ordered = useMemo(() => {
    const reversed = [...downloads].reverse();
    return reversed.sort((a, b) => taskPriority(a.status) - taskPriority(b.status));
  }, [downloads]);

  const title = downloads.length ? `下载队列 (${downloads.length})` : '下载队列';

  return <>
    <SectionLabel text={title} s={s} />
    <Card s={s}>
      {ordered.length ? ordered.map((task, index) => <Fragment key={task.id}>
        {index > 0 ? <Divider s={s} /> : null}
        <QueueRow task={task} p={p} s={s} />
      </Fragment>) : <View style={s.row}>
        <Text style={s.rowMeta}>暂无下载任务。</Text>
      </View>}
    </Card>
  </>;
}

const localStyles = StyleSheet.create({
  item: {
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  headRow: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
});
