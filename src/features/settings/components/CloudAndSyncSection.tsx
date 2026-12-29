import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { type Href, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import Svg, { Path } from 'react-native-svg';

import { Button } from '@/src/components/ui';
import { AnimatedAccordion } from '@/src/components/ui/AnimatedAccordion';
import type { PowerLogDatabase } from '@/src/db/types';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { getPrograms } from '@/src/repositories';
import { useAuthStore } from '@/src/stores/useAuthStore';
import {
  checkSyncState,
  createInitialCloudBackup,
  flushAutoSync,
  overwriteCloudWithLocal,
  subscribeToSyncStatus,
} from '@/src/services/autoSyncService';
import {
  countCompletedWorkouts,
  getCurrentDbMeta,
  type DatabaseSnapshotMeta,
} from '@/src/services/backupRecoveryService';
import {
  buildBackupCsvContent,
  buildSheetsBackupPayload,
  getAIProxyStatus,
  getGoogleSheetsBackupStatus,
  getSheetsBackupPrefs,
  setSheetsAutoSyncEnabled,
  syncBackupToGoogleSheets,
  type AIProxyStatus,
  type SheetsBackupPrefs,
} from '@/src/services/googleSheetsBackupService';
import {
  getCloudBackupCheckSuccessMessage,
  getCloudBackupStatusLabel,
} from '@/src/services/cloudBackupStatus';
import {
  restoreCloudSnapshotById,
  restoreLatestCloudSnapshot,
} from '@/src/services/cloudSnapshotRestoreService';
import { exportBackupFile, importBackupFile } from '@/src/services/localBackupFileService';
import {
  isWorkoutInProgressForRestore,
  resetClientRuntimeAfterRestore,
} from '@/src/services/restoreRuntimeService';
import {
  createSnapshotUploadPayload,
  formatSnapshotSize,
} from '@/src/services/snapshotBackupService';
import {
  getLocalSyncStatus,
  listCloudSnapshots,
  type RemoteSnapshotMeta,
} from '@/src/services/syncService';
import { isWebAccessEnabled, logoutWebAccess } from '@/src/services/webAccessService';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';
import { MOTION_DURATION, MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { CollapsibleSettingsCard } from './CollapsibleSettingsCard';

interface CloudAndSyncSectionProps {
  db: PowerLogDatabase | null;
  includeSystemCards?: boolean;
}

const formatTime = (value: string | null | undefined): string => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatShortTime = (value: string): string => formatTime(value);

const snapshotTimeValue = (value: string): number => {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
};

const confirmAction = (message: string): boolean => {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm(message);
  }
  return false;
};

const showAlert = (title: string, message?: string): void => {
  if (typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(message ? `${title}\n\n${message}` : title);
  }
};

const appendActiveWorkoutWarning = (message: string): string => {
  if (isWorkoutInProgressForRestore()) {
    return `${message}\n\n⚠️ 当前有进行中的训练，继续恢复/导入将中止该训练并替换全部本机数据。`;
  }
  return message;
};

const CHEVRON_ROTATE_DURATION_MS = 380;
const CHEVRON_ROTATE_EASING = Easing.bezier(0.32, 0.72, 0, 1);
const MEDIAPIPE_CACHE_NAME = 'powerlog-mediapipe-v1';

interface MediaPipeCacheStats {
  fileCount: number;
  totalBytes: number;
}

const inspectMediaPipeCache = async (): Promise<MediaPipeCacheStats> => {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !('caches' in window)) {
    return { fileCount: 0, totalBytes: 0 };
  }

  try {
    const hasCache =
      typeof window.caches.has === 'function'
        ? await window.caches.has(MEDIAPIPE_CACHE_NAME)
        : true;
    if (!hasCache) {
      return { fileCount: 0, totalBytes: 0 };
    }

    const cache = await window.caches.open(MEDIAPIPE_CACHE_NAME);
    const requests = await cache.keys();
    let totalBytes = 0;

    for (const req of requests) {
      try {
        const res = await cache.match(req);
        if (!res) continue;
        const headerLen = res.headers.get('content-length');
        const parsedLen = headerLen ? Number(headerLen) : NaN;
        if (Number.isFinite(parsedLen) && parsedLen > 0) {
          totalBytes += parsedLen;
        } else {
          const blob = await res.clone().blob();
          totalBytes += blob.size;
        }
      } catch {
        // Ignore individual unreadable cache entries.
      }
    }

    return { fileCount: requests.length, totalBytes };
  } catch {
    return { fileCount: 0, totalBytes: 0 };
  }
};

export function AccessSecurityCard() {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const authEmail = useAuthStore((state) => state.email);

  const [webLocking, setWebLocking] = useState(false);
  const [webLockError, setWebLockError] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<AIProxyStatus | null>(null);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const ai = await getAIProxyStatus();
      if (!mounted) return;
      setAiStatus(ai);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const handleLockWebApp = async () => {
    if (!isWebAccessEnabled || webLocking) return;
    setWebLocking(true);
    setWebLockError(null);
    try {
      await logoutWebAccess();
    } catch {
      setWebLockError('无法退出登录，请稍后重试。');
      setWebLocking(false);
    }
  };

  const aiTone =
    aiStatus == null
      ? theme.textSecondary
      : aiStatus.configured
        ? theme.success
        : theme.warning;

  const aiModelDisplay =
    aiStatus == null
      ? ''
      : aiStatus.proModel === aiStatus.flashModel
        ? aiStatus.proModel
        : `${aiStatus.proModel} / ${aiStatus.flashModel}`;

  const aiHeadline =
    aiStatus == null
      ? 'Google AI Studio (Gemini) 代理'
      : aiStatus.configured
        ? `已连接 · ${aiModelDisplay}`
        : '待配置 GEMINI_API_KEY';

  return (
    <CollapsibleSettingsCard
      title="AI 教练与访问安全"
      summary={
        aiStatus?.configured
          ? `${aiModelDisplay} · ${authEmail ?? 'Cloudflare Access'}`
          : 'Google AI Studio · Cloudflare Access'
      }
      badge={aiStatus?.configured ? '已连接' : '待配置'}
      badgeTone={aiStatus?.configured ? 'success' : 'warning'}
    >
      <View style={styles.statusRow}>
        <View style={[styles.statusDot, { backgroundColor: aiTone }]} />
        <Text style={styles.statusHeadline}>{aiHeadline}</Text>
      </View>
      <Text style={styles.cardText}>
        API Key 仅保存在 Cloudflare Access 后的服务端，浏览器不保存任何密钥。当前账号：
        {authEmail ?? '已认证用户'}。
      </Text>
      {isWebAccessEnabled ? (
        <>
          <Button
            title="退出 Cloudflare 登录"
            onPress={() => void handleLockWebApp()}
            loading={webLocking}
            variant="dangerSoft"
            size="md"
            fullWidth
          />
          {webLockError ? <Text style={styles.errorText}>{webLockError}</Text> : null}
        </>
      ) : null}
    </CollapsibleSettingsCard>
  );
}

export function MediaPipeCacheCard() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase().startsWith('zh');
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const supportsMediaPipeCache =
    Platform.OS === 'web' && typeof window !== 'undefined' && 'caches' in window;
  const [mediaPipeCacheStats, setMediaPipeCacheStats] = useState<MediaPipeCacheStats | null>(null);
  const [mediaPipeCacheBusy, setMediaPipeCacheBusy] = useState(false);

  const refreshMediaPipeCache = useCallback(async () => {
    if (!supportsMediaPipeCache) return;
    setMediaPipeCacheBusy(true);
    try {
      const stats = await inspectMediaPipeCache();
      setMediaPipeCacheStats(stats);
    } finally {
      setMediaPipeCacheBusy(false);
    }
  }, [supportsMediaPipeCache]);

  const handleClearMediaPipeCache = useCallback(async () => {
    if (!supportsMediaPipeCache || mediaPipeCacheBusy) return;
    const confirmed = confirmAction(
      isZh
        ? '确认清理动作识别离线模型缓存？清理后下次使用动作分析时将重新下载模型文件。'
        : 'Clear the offline Form Check model cache? Models will be re-downloaded on next use.',
    );
    if (!confirmed) return;

    setMediaPipeCacheBusy(true);
    try {
      await window.caches.delete(MEDIAPIPE_CACHE_NAME);
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.controller?.postMessage({ type: 'CLEAR_MEDIAPIPE_CACHE' });
      }
      const stats = await inspectMediaPipeCache();
      setMediaPipeCacheStats(stats);
      showAlert(
        isZh ? '缓存已清理' : 'Cache Cleared',
        isZh
          ? '动作识别离线模型缓存已清空。'
          : 'Form Check offline model cache has been cleared.',
      );
    } catch (error) {
      showAlert(
        isZh ? '清理失败' : 'Clear Failed',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setMediaPipeCacheBusy(false);
    }
  }, [isZh, mediaPipeCacheBusy, supportsMediaPipeCache]);

  useEffect(() => {
    if (supportsMediaPipeCache) {
      void refreshMediaPipeCache();
    }
  }, [refreshMediaPipeCache, supportsMediaPipeCache]);

  if (!supportsMediaPipeCache) {
    return null;
  }

  return (
    <CollapsibleSettingsCard
      title={isZh ? '动作识别离线模型缓存' : 'Form Check Offline Model Cache'}
      summary={
        mediaPipeCacheStats == null
          ? isZh
            ? '正在检测离线模型缓存…'
            : 'Checking model cache…'
          : mediaPipeCacheStats.fileCount > 0
            ? isZh
              ? `已缓存 ${mediaPipeCacheStats.fileCount} 个文件 · ${(mediaPipeCacheStats.totalBytes / (1024 * 1024)).toFixed(1)} MB`
              : `${mediaPipeCacheStats.fileCount} files · ${(mediaPipeCacheStats.totalBytes / (1024 * 1024)).toFixed(1)} MB`
            : isZh
              ? '暂无缓存文件（打开动作分析后自动缓存）'
              : 'No cached model files yet'
      }
      badge={
        mediaPipeCacheStats == null
          ? isZh
            ? '检测中'
            : 'Checking'
          : mediaPipeCacheStats.fileCount > 0
            ? `${(mediaPipeCacheStats.totalBytes / (1024 * 1024)).toFixed(1)} MB`
            : isZh
              ? '未缓存'
              : 'Empty'
      }
      badgeTone={mediaPipeCacheStats && mediaPipeCacheStats.fileCount > 0 ? 'success' : 'default'}
    >
      <View style={styles.statusTilesRow}>
        <View style={styles.statusTile}>
          <Text style={styles.tileLabel} numberOfLines={1}>
            {isZh ? '已缓存文件' : 'Cached Files'}
          </Text>
          <Text style={styles.tileValue} numberOfLines={1}>
            {mediaPipeCacheStats == null
              ? '—'
              : isZh
                ? `${mediaPipeCacheStats.fileCount} 个`
                : String(mediaPipeCacheStats.fileCount)}
          </Text>
        </View>
        <View style={styles.statusTile}>
          <Text style={styles.tileLabel} numberOfLines={1}>
            {isZh ? '预计占用空间' : 'Estimated Size'}
          </Text>
          <Text style={styles.tileValue} numberOfLines={1}>
            {mediaPipeCacheStats == null
              ? '—'
              : `${(mediaPipeCacheStats.totalBytes / (1024 * 1024)).toFixed(1)} MB`}
          </Text>
        </View>
      </View>

      {mediaPipeCacheStats && mediaPipeCacheStats.fileCount === 0 ? (
        <Text style={styles.metaText}>
          {isZh
            ? '当前尚未缓存 MediaPipe 动作识别模型；进入「动作分析」页面后会自动下载并离线缓存。'
            : 'No MediaPipe model files cached yet. Opening Form Check will automatically download and cache them for offline use.'}
        </Text>
      ) : null}

      <View style={styles.buttonRow}>
        <Button
          title={isZh ? '刷新' : 'Refresh'}
          onPress={() => void refreshMediaPipeCache()}
          loading={mediaPipeCacheBusy}
          disabled={mediaPipeCacheBusy}
          variant="secondary"
          size="md"
          style={styles.rowButton}
        />
        <Button
          title={isZh ? '清理模型缓存' : 'Clear Cache'}
          onPress={() => void handleClearMediaPipeCache()}
          loading={mediaPipeCacheBusy}
          disabled={mediaPipeCacheBusy || !mediaPipeCacheStats || mediaPipeCacheStats.fileCount === 0}
          variant="dangerSoft"
          size="md"
          style={styles.rowButton}
        />
      </View>
    </CollapsibleSettingsCard>
  );
}

export function CloudAndSyncSection({
  db,
  includeSystemCards = true,
}: CloudAndSyncSectionProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const reducedMotion = useReducedMotion();

  const authRole = useAuthStore((state) => state.role);
  const isOwner = Platform.OS !== 'web' || authRole === 'owner';

  const [sheetsConfigured, setSheetsConfigured] = useState<boolean | null>(null);
  const [sheetsBusy, setSheetsBusy] = useState(false);
  const [sheetsMessage, setSheetsMessage] = useState<string | null>(null);
  const [sheetsError, setSheetsError] = useState<string | null>(null);
  const [sheetsPrefs, setSheetsPrefs] = useState<SheetsBackupPrefs>(() =>
    getSheetsBackupPrefs(),
  );

  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [remoteSnapshot, setRemoteSnapshot] = useState<RemoteSnapshotMeta | null>(
    () => getLocalSyncStatus().latestSnapshot ?? null,
  );
  const [syncStatusMeta, setSyncStatusMeta] = useState(() => getLocalSyncStatus());

  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  const [historySnapshots, setHistorySnapshots] = useState<RemoteSnapshotMeta[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [restoringSnapshotId, setRestoringSnapshotId] = useState<string | null>(null);
  const [localDbMeta, setLocalDbMeta] = useState<DatabaseSnapshotMeta | null>(null);
  const [advancedExpanded, setAdvancedExpanded] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const syncBusyRef = useRef(false);
  const chevronProgress = useRef(new Animated.Value(advancedExpanded ? 1 : 0)).current;

  const refreshLocalDbMeta = async () => {
    try {
      const meta = await getCurrentDbMeta();
      setLocalDbMeta(meta ?? null);
    } catch {
      // Best-effort local metadata for comparison UI only.
    }
  };

  useEffect(() => {
    let mounted = true;
    void (async () => {
      if (!isOwner) {
        // Google Sheets backup is restricted to the owner; leave status unconfigured.
        setSheetsConfigured(null);
        return;
      }
      const sheets = await getGoogleSheetsBackupStatus();
      if (!mounted) return;
      setSheetsConfigured(sheets.configured);
    })();
    return () => {
      mounted = false;
    };
  }, [isOwner]);

  useEffect(() => {
    return subscribeToSyncStatus(() => {
      const next = getLocalSyncStatus();
      setSyncStatusMeta(next);
      setRemoteSnapshot(next.latestSnapshot ?? null);
    });
  }, []);

  useEffect(() => {
    let mounted = true;

    if (!db) {
      setLocalDbMeta(null);
      return () => {
        mounted = false;
      };
    }

    void (async () => {
      try {
        const meta = await getCurrentDbMeta();
        if (mounted) setLocalDbMeta(meta ?? null);
      } catch {
        if (mounted) setLocalDbMeta(null);
      }
    })();

    return () => {
      mounted = false;
    };
  }, [db]);

  useEffect(() => {
    if (Platform.OS === 'web') return;

    if (reducedMotion) {
      chevronProgress.setValue(advancedExpanded ? 1 : 0);
      return;
    }

    const animation = Animated.timing(chevronProgress, {
      toValue: advancedExpanded ? 1 : 0,
      duration: CHEVRON_ROTATE_DURATION_MS,
      easing: CHEVRON_ROTATE_EASING,
      useNativeDriver: true,
    });
    animation.start();

    return () => {
      animation.stop();
    };
  }, [advancedExpanded, chevronProgress, reducedMotion]);

  const loadHistorySnapshots = async () => {
    if (loadingHistory) return;
    setLoadingHistory(true);
    try {
      const snapshots = await listCloudSnapshots();
      const sorted = [...snapshots].sort(
        (a, b) => snapshotTimeValue(b.createdAt) - snapshotTimeValue(a.createdAt),
      );
      const recent = sorted.slice(0, 10);
      setHistorySnapshots(recent);
      if (recent[0]) setRemoteSnapshot(recent[0]);
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : '加载云端历史快照失败。');
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (advancedExpanded && historySnapshots.length === 0) {
      void loadHistorySnapshots();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advancedExpanded]);

  const handleToggleAdvanced = () => {
    triggerHapticSelection();
    const next = !advancedExpanded;
    setAdvancedExpanded(next);
    if (next && historySnapshots.length === 0) {
      void loadHistorySnapshots();
    }
  };

  const handleSyncToGoogleSheets = async () => {
    if (!isOwner || !db || sheetsBusy) return;
    setSheetsBusy(true);
    setSheetsMessage(null);
    setSheetsError(null);
    try {
      const result = await syncBackupToGoogleSheets(db);
      const sheetLabel = result.spreadsheetName ? `「${result.spreadsheetName}」` : 'Google 表格';
      setSheetsMessage(
        `已同步备份到 ${sheetLabel}（写入 ${result.rowsWritten ?? 0} 条训练组记录 · ${new Date(result.syncedAt).toLocaleTimeString()}）。`,
      );
    } catch (error) {
      setSheetsError(error instanceof Error ? error.message : 'Google 表格备份失败。');
    } finally {
      setSheetsPrefs(getSheetsBackupPrefs());
      setSheetsBusy(false);
    }
  };

  const handleExportSheetsCsv = async () => {
    if (!db || sheetsBusy) return;
    setSheetsBusy(true);
    setSheetsMessage(null);
    setSheetsError(null);
    try {
      const payload = await buildSheetsBackupPayload(db);
      const csv = buildBackupCsvContent(payload);
      if (typeof document !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `ironbase-rpe-backup-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
      }
      setSheetsMessage(`已导出 CSV 备份（共 ${payload.workoutRows.length} 条训练组记录）。`);
    } catch (error) {
      setSheetsError(error instanceof Error ? error.message : '导出 CSV 失败。');
    } finally {
      setSheetsBusy(false);
    }
  };

  const runSyncAction = async (action: () => Promise<string>) => {
    if (syncBusyRef.current) return;
    syncBusyRef.current = true;
    setSyncBusy(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      setSyncMessage(await action());
      setSyncStatusMeta(getLocalSyncStatus());
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : t('settings.cloudSyncFailed'));
    } finally {
      syncBusyRef.current = false;
      setSyncBusy(false);
    }
  };

  const handleCheckCloudSnapshot = () =>
    runSyncAction(async () => {
      const status = await checkSyncState();
      setRemoteSnapshot(status.latestSnapshot ?? null);
      return getCloudBackupCheckSuccessMessage(status);
    });

  const handleUploadSnapshot = () =>
    runSyncAction(async () => {
      const checked = await checkSyncState();
      setRemoteSnapshot(checked.latestSnapshot ?? null);
      if (checked.state === 'initial-backup-required') {
        if (!db) throw new Error('本机数据库尚未准备好。');
        const [payload, completedWorkouts, programs] = await Promise.all([
          createSnapshotUploadPayload(),
          countCompletedWorkouts(),
          getPrograms(db),
        ]);
        const confirmation = [
          '确认使用当前本机数据创建第一份云端备份？',
          '',
          `本机计划：${programs.length}`,
          `已完成训练：${completedWorkouts}`,
          `快照大小：${formatSnapshotSize(payload.bytes.byteLength)}`,
        ].join('\n');
        const uploaded = await createInitialCloudBackup(() => confirmAction(confirmation));
        if (!uploaded) return '已取消创建第一份云端备份。';
        setRemoteSnapshot(uploaded);
        return '已创建第一份云端备份。';
      }
      if (
        checked.state === 'needs-choice' ||
        checked.state === 'conflict' ||
        checked.state === 'remote-update'
      ) {
        throw new Error('云端与本机数据需要手动选择，未自动覆盖。');
      }
      const uploaded = await flushAutoSync();
      const status = getLocalSyncStatus();
      setRemoteSnapshot(status.latestSnapshot ?? null);
      if (
        status.state === 'needs-choice' ||
        status.state === 'conflict' ||
        status.state === 'remote-update'
      ) {
        throw new Error('云端与本机数据需要手动选择，未自动覆盖。');
      }
      return uploaded ? '云备份已上传。' : '云备份状态已是最新。';
    });

  const handleRestoreSnapshot = () => {
    const sizeInfo = remoteSnapshot
      ? `\n\n${t('backupRecovery.cloudSnapshotSize')}: ${formatSnapshotSize(remoteSnapshot.sizeBytes)}`
      : '';
    if (
      !confirmAction(appendActiveWorkoutWarning(t('settingsExtras.restoreConfirm') + sizeInfo))
    ) {
      return;
    }
    void runSyncAction(async () => {
      const restored = await restoreLatestCloudSnapshot();
      setRemoteSnapshot(restored.meta);
      setSyncStatusMeta(getLocalSyncStatus());
      await resetClientRuntimeAfterRestore({ reloadWeb: true });
      await refreshLocalDbMeta();
      return t('settingsExtras.restoredCloudBackup', { backupId: restored.backupId });
    });
  };

  const handleOverwriteCloud = () => {
    if (!confirmAction('确认使用本机数据覆盖云端备份？此操作不会删除本机数据。')) return;
    void runSyncAction(async () => {
      const meta = await overwriteCloudWithLocal();
      setRemoteSnapshot(meta);
      return '已使用本机数据更新云端备份。';
    });
  };

  const handleRestoreSnapshotById = (snapshot: RemoteSnapshotMeta) => {
    if (syncBusyRef.current) return;

    const confirmed = confirmAction(
      appendActiveWorkoutWarning(
        `确认回滚到 ${formatTime(snapshot.createdAt)} 的云端快照？\n\n当前本机数据会先自动生成恢复点，然后替换为所选快照。`,
      ),
    );
    if (!confirmed) return;

    syncBusyRef.current = true;
    setSyncBusy(true);
    setRestoringSnapshotId(snapshot.id);
    setSyncError(null);
    setSyncMessage(null);

    void (async () => {
      try {
        const restored = await restoreCloudSnapshotById(snapshot.id);
        setRemoteSnapshot(restored.meta);
        setSyncStatusMeta(getLocalSyncStatus());
        await resetClientRuntimeAfterRestore({ reloadWeb: true });
        await refreshLocalDbMeta();
        const successMessage = `已回滚到 ${formatTime(restored.meta.createdAt)} 的云端快照，恢复点：${restored.backupId}。`;
        setSyncMessage(successMessage);
        showAlert('恢复成功', successMessage);
      } catch (error) {
        const message = error instanceof Error ? error.message : '云端历史快照恢复失败。';
        setSyncError(message);
        showAlert('恢复失败', message);
      } finally {
        setRestoringSnapshotId(null);
        syncBusyRef.current = false;
        setSyncBusy(false);
      }
    })();
  };

  const runBackupAction = async (action: () => Promise<string>) => {
    setBackupBusy(true);
    setBackupError(null);
    setBackupMessage(null);
    try {
      setBackupMessage(await action());
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : t('settingsExtras.backupActionFailed'));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleExportBackup = () =>
    runBackupAction(async () => {
      const filename = await exportBackupFile();
      return t('settingsExtras.exportedFile', { filename });
    });

  const handleImportBackup = (file: File) =>
    runBackupAction(async () => {
      const confirmed = confirmAction(
        appendActiveWorkoutWarning(
          '确认导入所选 .sqlite 备份文件？当前本机数据会先自动备份，然后被替换为导入文件内容。',
        ),
      );
      if (!confirmed) return '';
      const backup = await importBackupFile(file);
      await resetClientRuntimeAfterRestore({ reloadWeb: true });
      await refreshLocalDbMeta();
      return t('settingsExtras.importedBackup', { backupId: backup.backupId });
    });

  const cloudState = syncStatusMeta.state;

  const cloudStatusLabel = (() => {
    switch (cloudState) {
      case 'synced':
        return '已同步';
      case 'pending':
      case 'uploading':
        return '待上传';
      case 'remote-update':
        return '云端有更新';
      case 'conflict':
      case 'needs-choice':
        return '存在冲突';
      case 'initial-backup-required':
        return '待首次备份';
      case 'checking':
        return '检查中';
      case 'offline':
        return '离线';
      case 'error':
        return '同步异常';
      case 'unavailable':
        return '云端不可用';
      default:
        return getCloudBackupStatusLabel(cloudState) || '待上传';
    }
  })();

  const cloudBadgeTone: 'primary' | 'success' | 'warning' | 'danger' = (() => {
    if (cloudState === 'conflict' || cloudState === 'error' || cloudState === 'unavailable') {
      return 'danger';
    }
    if (
      cloudState === 'remote-update' ||
      cloudState === 'needs-choice' ||
      cloudState === 'initial-backup-required'
    ) {
      return 'warning';
    }
    if (cloudState === 'synced') return 'success';
    return 'primary';
  })();

  const cloudStateTone =
    cloudState === 'synced'
      ? theme.success
      : cloudState === 'conflict' ||
          cloudState === 'needs-choice' ||
          cloudState === 'remote-update' ||
          cloudState === 'error' ||
          cloudState === 'unavailable'
        ? theme.danger
        : theme.warning;

  const lastCloudSyncAt =
    syncStatusMeta.lastSyncedAt ??
    syncStatusMeta.lastManualUploadAt ??
    syncStatusMeta.lastAutoUploadAt ??
    syncStatusMeta.lastRestoreAt ??
    null;

  const cloudTileMeta = lastCloudSyncAt
    ? formatTime(lastCloudSyncAt)
    : remoteSnapshot
      ? formatSnapshotSize(remoteSnapshot.sizeBytes)
      : '暂无同步记录';

  const sheetsStatusLabel =
    sheetsConfigured == null ? '检查中…' : sheetsConfigured ? '已连接' : '未配置';

  const sheetsTileTimeLabel = sheetsPrefs.lastSyncedAt
    ? formatShortTime(sheetsPrefs.lastSyncedAt)
    : sheetsPrefs.autoSyncOnWorkoutComplete
      ? '练完自动推送'
      : '手动同步';

  const sheetsTileMeta =
    sheetsPrefs.lastRowsWritten != null
      ? `${sheetsTileTimeLabel} · ${sheetsPrefs.lastRowsWritten} 行`
      : sheetsTileTimeLabel;

  const sheetsTone =
    sheetsConfigured === true
      ? theme.success
      : sheetsConfigured === false
        ? theme.warning
        : theme.textSecondary;

  const showConflictBox =
    cloudState === 'conflict' || cloudState === 'needs-choice' || cloudState === 'remote-update';

  const latestSnapshot = syncStatusMeta.latestSnapshot ?? remoteSnapshot;

  const localDbSummary = localDbMeta
    ? `${localDbMeta.workoutSessionCount} 次训练 · ${formatSnapshotSize(localDbMeta.sizeBytes)}`
    : '本地 SQLite';

  const cloudLatestSummary = latestSnapshot
    ? `${formatTime(latestSnapshot.createdAt)} · ${formatSnapshotSize(latestSnapshot.sizeBytes)}`
    : '暂无';

  const cloudLatestSha = latestSnapshot?.sha256.slice(0, 8) ?? '—';

  const syncSummary = isOwner
    ? `Cloudflare 云快照 · Google 表格${
        sheetsConfigured
          ? sheetsPrefs.autoSyncOnWorkoutComplete
            ? '自动同步'
            : '已连接'
          : '未配置'
      }`
    : 'Cloudflare 云快照';

  const chevronRotate = chevronProgress.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '90deg'],
  });

  const renderChevron = () => {
    const chevron = (
      <Svg width={16} height={16} viewBox="0 0 24 24">
        <Path
          d="M9 6l6 6-6 6"
          stroke={theme.textSecondary}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </Svg>
    );

    if (Platform.OS === 'web') {
      return (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            transform: `rotate(${advancedExpanded ? 90 : 0}deg)`,
            transition: reducedMotion
              ? 'none'
              : `transform ${CHEVRON_ROTATE_DURATION_MS}ms ${MOTION_EASE.smooth}`,
            willChange: 'transform',
          }}
        >
          {chevron}
        </span>
      );
    }

    return (
      <Animated.View
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          transform: [{ rotate: chevronRotate }],
        }}
      >
        {chevron}
      </Animated.View>
    );
  };

  const cloudSyncCard = (
    <CollapsibleSettingsCard
      title="数据同步与多重备份"
      summary={syncSummary}
      badge={cloudStatusLabel}
      badgeTone={cloudBadgeTone}
    >
      <View style={styles.statusTilesRow}>
          <View style={styles.statusTile}>
            <Text style={styles.tileLabel} numberOfLines={1}>
              Cloudflare 云快照
            </Text>
            <View style={styles.tileValueRow}>
              <View style={[styles.tileDot, { backgroundColor: cloudStateTone }]} />
              <Text style={styles.tileValue} numberOfLines={1}>
                {cloudStatusLabel}
              </Text>
            </View>
            <Text
              style={styles.tileMeta}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.82}
            >
              {cloudTileMeta}
            </Text>
          </View>
          {isOwner ? (
            <View style={styles.statusTile}>
              <Text style={styles.tileLabel} numberOfLines={1}>
                Google 表格镜像
              </Text>
              <View style={styles.tileValueRow}>
                <View style={[styles.tileDot, { backgroundColor: sheetsTone }]} />
                <Text style={styles.tileValue} numberOfLines={1}>
                  {sheetsStatusLabel}
                </Text>
              </View>
              <Text
                style={styles.tileMeta}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.82}
              >
                {sheetsTileMeta}
              </Text>
            </View>
          ) : null}
        </View>

        {isOwner ? (
          <View style={styles.toggleRow}>
            <View style={styles.toggleTextWrap}>
              <Text style={styles.toggleLabel}>练完自动同步 Google 表格</Text>
              <Text style={styles.toggleSubtitle}>完成训练后静默备份，不阻塞记录</Text>
            </View>
            <Switch
              value={sheetsPrefs.autoSyncOnWorkoutComplete}
              onValueChange={(value) => setSheetsPrefs(setSheetsAutoSyncEnabled(value))}
            />
          </View>
        ) : null}

        <View style={styles.buttonRow}>
          <Button
            title="立即备份云端"
            onPress={handleUploadSnapshot}
            loading={syncBusy}
            disabled={syncBusy}
            size="md"
            style={styles.rowButton}
          />
          {isOwner ? (
            <Button
              title="立即同步表格"
              onPress={() => void handleSyncToGoogleSheets()}
              loading={sheetsBusy}
              disabled={!db || sheetsBusy}
              variant="secondary"
              size="md"
              style={styles.rowButton}
            />
          ) : null}
        </View>

        {syncStatusMeta.state === 'error' && syncStatusMeta.lastError ? (
          <Text style={styles.errorText}>检查失败：{syncStatusMeta.lastError}</Text>
        ) : null}
        {syncStatusMeta.state === 'initial-backup-required' ? (
          <Text style={styles.metaText}>
            云端暂无备份，请确认本机数据后手动创建首次备份。
          </Text>
        ) : null}

        {showConflictBox ? (
          <View style={styles.conflictBox}>
            <Text style={styles.conflictTitle}>需要选择保留版本</Text>
            <View style={styles.compareRow}>
              <View style={styles.compareCol}>
                <Text style={styles.compareLabel} numberOfLines={1}>
                  本机数据
                </Text>
                <Text
                  style={styles.compareValue}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                >
                  {localDbSummary}
                </Text>
                <Text
                  style={styles.compareMeta}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                >
                  上次 {syncStatusMeta.lastSyncedAt ? formatTime(syncStatusMeta.lastSyncedAt) : '无'}
                </Text>
              </View>
              <View style={styles.compareCol}>
                <Text style={styles.compareLabel} numberOfLines={1}>
                  云端最新
                </Text>
                <Text
                  style={styles.compareValue}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                >
                  {cloudLatestSummary}
                </Text>
                <Text
                  style={styles.compareMeta}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.82}
                >
                  SHA: {cloudLatestSha}
                </Text>
              </View>
            </View>
            <View style={styles.buttonRow}>
              <Button
                title="拉取云端版本"
                onPress={handleRestoreSnapshot}
                loading={syncBusy}
                variant="danger"
                size="md"
                style={styles.rowButton}
              />
              <Button
                title="用本机覆盖云端"
                onPress={handleOverwriteCloud}
                loading={syncBusy}
                variant="dangerSoft"
                size="md"
                style={styles.rowButton}
              />
            </View>
          </View>
        ) : null}

        {syncMessage ? <Text style={styles.savedText}>{syncMessage}</Text> : null}
        {syncError ? (
          <Text style={styles.errorText}>
            {t('settingsExtras.cloudSyncFailed')}: {syncError}
          </Text>
        ) : null}
        {sheetsMessage ? <Text style={styles.savedText}>{sheetsMessage}</Text> : null}
        {sheetsError ? <Text style={styles.errorText}>{sheetsError}</Text> : null}

        <Pressable
          onPress={handleToggleAdvanced}
          style={styles.accordionHeader}
          accessibilityRole="button"
          accessibilityState={{ expanded: advancedExpanded }}
        >
          <Text style={styles.accordionTitle}>时光机历史快照与高级恢复</Text>
          {renderChevron()}
        </Pressable>

        <AnimatedAccordion
          expanded={advancedExpanded}
          openDuration={MOTION_DURATION.accordionOpen}
          closeDuration={MOTION_DURATION.accordionClose}
        >
          <View style={styles.advancedBody}>
            <View style={styles.historyHeaderRow}>
              <Text style={styles.historyTitle}>云端历史快照（保留最近 10 份）</Text>
              <Pressable
                onPress={() => void loadHistorySnapshots()}
                disabled={loadingHistory}
                style={styles.refreshButton}
                accessibilityRole="button"
              >
                <Text style={styles.refreshButtonText}>
                  {loadingHistory ? '刷新中…' : '刷新'}
                </Text>
              </Pressable>
            </View>

            {loadingHistory && historySnapshots.length === 0 ? (
              <Text style={styles.metaText}>加载云端历史快照中…</Text>
            ) : null}
            {!loadingHistory && historySnapshots.length === 0 ? (
              <Text style={styles.metaText}>暂无云端历史快照。</Text>
            ) : null}

            {historySnapshots.map((snapshot, index) => {
              const isRestoring = restoringSnapshotId === snapshot.id;
              const isDisabled = restoringSnapshotId !== null || syncBusy;
              return (
                <View
                  key={snapshot.id || `${snapshot.createdAt}-${index}`}
                  style={styles.snapshotRow}
                >
                  <View style={styles.snapshotInfo}>
                    <Text style={styles.snapshotTitle}>
                      {formatTime(snapshot.createdAt)} · {formatSnapshotSize(snapshot.sizeBytes)} ·
                      v{snapshot.schemaVersion}
                      {index === 0 ? <Text style={styles.latestTag}> 最新</Text> : null}
                    </Text>
                    <Text style={styles.metaText}>SHA: {snapshot.sha256.slice(0, 8)}</Text>
                  </View>
                  <Pressable
                    onPress={() => handleRestoreSnapshotById(snapshot)}
                    disabled={isDisabled}
                    style={[
                      styles.snapshotRestoreButton,
                      isDisabled ? styles.disabled : null,
                    ]}
                    accessibilityRole="button"
                  >
                    <Text style={styles.snapshotRestoreText}>
                      {isRestoring ? '回滚中…' : '回滚'}
                    </Text>
                  </Pressable>
                </View>
              );
            })}

            <View style={styles.sectionDivider} />

            <View style={styles.buttonRow}>
              <Button
                title="检查云端状态"
                onPress={handleCheckCloudSnapshot}
                loading={syncBusy}
                variant="secondary"
                size="md"
                style={styles.rowButton}
              />
              <Button
                title="导出表格 CSV"
                onPress={() => void handleExportSheetsCsv()}
                loading={sheetsBusy}
                disabled={!db || sheetsBusy}
                variant="secondary"
                size="md"
                style={styles.rowButton}
              />
            </View>

            <View style={styles.buttonRow}>
              <Button
                title="导出 .sqlite 备份"
                onPress={handleExportBackup}
                loading={backupBusy}
                size="md"
                style={styles.rowButton}
              />
              <Button
                title="导入 .sqlite 备份"
                onPress={() => fileInputRef.current?.click()}
                variant="secondary"
                disabled={backupBusy}
                size="md"
                style={styles.rowButton}
              />
            </View>

            <input
              ref={fileInputRef}
              type="file"
              accept=".sqlite,.db,application/octet-stream"
              style={{ display: 'none' }}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) handleImportBackup(file);
              }}
            />

            <Button
              title="查看本机恢复点"
              onPress={() => router.push('/recovery?from=settings' as Href)}
              variant="secondary"
              size="md"
              fullWidth
            />

            {backupMessage ? <Text style={styles.savedText}>{backupMessage}</Text> : null}
            {backupError ? (
              <Text style={styles.errorText}>
                {t('settingsExtras.backupFailed')}: {backupError}
              </Text>
            ) : null}
          </View>
        </AnimatedAccordion>
      </CollapsibleSettingsCard>
  );

  if (!includeSystemCards) {
    return cloudSyncCard;
  }

  return (
    <View style={styles.container}>
      <AccessSecurityCard />
      {cloudSyncCard}
      <MediaPipeCacheCard />
    </View>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    container: { gap: spacing.sm },
    statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    statusDot: {
      width: 8,
      height: 8,
      borderRadius: radius.full,
      backgroundColor: theme.success,
    },
    statusHeadline: { ...typography.headline, color: theme.textPrimary },
    cardText: { ...typography.subhead, color: theme.textSecondary, lineHeight: 21 },
    metaText: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    statusTilesRow: { flexDirection: 'row', gap: spacing.sm },
    statusTile: {
      flex: 1,
      minWidth: 0,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.textSecondary,
      borderRadius: 12,
      padding: spacing.sm,
      gap: 4,
    },
    tileLabel: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    tileValueRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    tileDot: {
      width: 7,
      height: 7,
      borderRadius: radius.full,
      backgroundColor: theme.success,
    },
    tileValue: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
      flexShrink: 1,
    },
    tileMeta: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: 2,
    },
    toggleTextWrap: { flex: 1, gap: 2 },
    toggleLabel: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    toggleSubtitle: { ...typography.footnote, color: theme.textSecondary },
    buttonRow: { flexDirection: 'row', gap: spacing.sm },
    rowButton: { flex: 1 },
    conflictBox: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.warning,
      borderRadius: 12,
      padding: spacing.sm,
      gap: spacing.sm,
    },
    conflictTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    compareRow: { flexDirection: 'row', gap: spacing.sm },
    compareCol: { flex: 1, minWidth: 0, gap: 2 },
    compareLabel: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    compareValue: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    compareMeta: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    accordionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 40,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.textSecondary,
      paddingTop: spacing.sm,
    },
    accordionTitle: { ...typography.headline, color: theme.textPrimary },
    expandToggle: { ...typography.footnote, color: theme.textSecondary },
    advancedBody: { gap: spacing.sm },
    historyHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    historyTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
      flex: 1,
    },
    refreshButton: { paddingVertical: 4, paddingHorizontal: 8 },
    refreshButtonText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    snapshotRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: 6,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.textSecondary,
    },
    snapshotInfo: { flex: 1, gap: 2 },
    snapshotTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    latestTag: {
      ...typography.footnote,
      color: theme.success,
      fontWeight: '700',
    },
    snapshotRestoreButton: {
      borderWidth: 1,
      borderColor: theme.textPrimary,
      borderRadius: 8,
      paddingVertical: 6,
      paddingHorizontal: 10,
    },
    snapshotRestoreText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    disabled: { opacity: 0.45 },
    sectionDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.textSecondary,
      marginVertical: 4,
    },
    savedText: { ...typography.footnote, color: theme.success, fontWeight: '600' },
    errorText: { ...typography.footnote, color: theme.danger, fontWeight: '600' },
  });
