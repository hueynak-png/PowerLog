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

const formatTime = (value: string | null | undefined, isZh = true): string => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(isZh ? 'zh-CN' : 'en-US', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatShortTime = (value: string, isZh = true): string => formatTime(value, isZh);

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

const appendActiveWorkoutWarning = (message: string, isZh: boolean): string => {
  if (isWorkoutInProgressForRestore()) {
    return isZh
      ? `${message}\n\n⚠️ 当前有进行中的训练，继续恢复/导入将中止该训练并替换全部本机数据。`
      : `${message}\n\n⚠️ A workout is currently in progress. Continuing will discard it and replace all local data.`;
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
  const { i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');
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
      setWebLockError(isZh ? '无法退出登录，请稍后重试。' : 'Unable to sign out right now. Please try again.');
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
      ? isZh
        ? '云端 AI 教练服务'
        : 'Cloud AI Coach Service'
      : aiStatus.configured
        ? isZh
          ? `已连接 · ${aiModelDisplay}`
          : `Connected · ${aiModelDisplay}`
        : isZh
          ? 'AI 服务未配置'
          : 'AI Service Not Configured';

  return (
    <CollapsibleSettingsCard
      title={isZh ? 'AI 服务与账号安全' : 'AI & Account Security'}
      summary={
        aiStatus?.configured
          ? `${aiModelDisplay} · ${authEmail ?? (isZh ? '已登录保护' : 'Signed In')}`
          : isZh
            ? '云端 AI 服务与账号登录保护'
            : 'Cloud AI service & account sign-in'
      }
      badge={
        aiStatus?.configured
          ? isZh
            ? '已连接'
            : 'Connected'
          : isZh
            ? '待配置'
            : 'Setup Needed'
      }
      badgeTone={aiStatus?.configured ? 'success' : 'warning'}
    >
      <View style={styles.statusRow}>
        <View style={[styles.statusDot, { backgroundColor: aiTone }]} />
        <Text style={styles.statusHeadline}>{aiHeadline}</Text>
      </View>
      <Text style={styles.cardText}>
        {isZh
          ? `AI 服务密钥安全保存在服务端，本机浏览器不存储任何密钥。当前账号：${authEmail ?? '已认证用户'}。`
          : `API credentials stay on the protected server and are never stored in your browser. Signed in as: ${authEmail ?? 'Verified user'}.`}
      </Text>
      {isWebAccessEnabled ? (
        <>
          <Button
            title={isZh ? '退出当前账号' : 'Sign Out'}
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
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');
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
        ? '确认清理动作识别离线模型缓存？清理后下次使用动作测速时将重新下载模型文件。'
        : 'Clear the offline form recognition model cache? Models will be re-downloaded on next use.',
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
          : 'Offline form recognition model cache has been cleared.',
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
      title={isZh ? '动作识别离线模型' : 'Offline Form Models'}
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
              ? '暂无缓存文件（打开动作测速后自动缓存）'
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
            ? '当前尚未缓存离线动作识别模型；进入「动作测速」页面后会自动下载并离线缓存。'
            : 'No offline form recognition model cached yet. Opening VBT Form Check will automatically download and cache it for offline use.'}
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
  const { t, i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');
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
      setSyncError(
        error instanceof Error
          ? error.message
          : isZh
            ? '加载云端历史快照失败。'
            : 'Failed to load cloud snapshot history.',
      );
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
      const sheetLabel = result.spreadsheetName
        ? isZh
          ? `「${result.spreadsheetName}」`
          : `"${result.spreadsheetName}"`
        : isZh
          ? 'Google 表格'
          : 'Google Sheets';
      setSheetsMessage(
        isZh
          ? `已同步备份到 ${sheetLabel}（写入 ${result.rowsWritten ?? 0} 条训练组记录 · ${new Date(result.syncedAt).toLocaleTimeString()}）。`
          : `Synced to ${sheetLabel} (${result.rowsWritten ?? 0} sets · ${new Date(result.syncedAt).toLocaleTimeString()}).`,
      );
    } catch (error) {
      setSheetsError(
        error instanceof Error
          ? error.message
          : isZh
            ? 'Google 表格备份失败。'
            : 'Google Sheets sync failed.',
      );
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
      setSheetsMessage(
        isZh
          ? `已导出 CSV 备份（共 ${payload.workoutRows.length} 条训练组记录）。`
          : `Exported CSV backup (${payload.workoutRows.length} sets).`,
      );
    } catch (error) {
      setSheetsError(
        error instanceof Error
          ? error.message
          : isZh
            ? '导出 CSV 失败。'
            : 'CSV export failed.',
      );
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
      if (isZh) {
        return getCloudBackupCheckSuccessMessage(status);
      }
      if (status.state === 'error' || status.state === 'unavailable') {
        throw new Error(status.lastError ?? 'Cloud backup check failed.');
      }
      switch (status.state) {
        case 'synced':
          return 'Cloud backup is up to date.';
        case 'pending':
          return 'No cloud backup yet — waiting to upload.';
        case 'initial-backup-required':
          return 'No cloud backup yet. Confirm your local data to create the first backup.';
        case 'needs-choice':
          return 'Choose between local and cloud data.';
        case 'remote-update':
          return 'A newer cloud backup is available.';
        case 'conflict':
          return 'Sync conflict detected — manual choice needed.';
        default:
          return 'Cloud backup status checked.';
      }
    });

  const handleUploadSnapshot = () =>
    runSyncAction(async () => {
      const checked = await checkSyncState();
      setRemoteSnapshot(checked.latestSnapshot ?? null);
      if (checked.state === 'initial-backup-required') {
        if (!db) {
          throw new Error(isZh ? '本机数据库尚未准备好。' : 'Local database is not ready yet.');
        }
        const [payload, completedWorkouts, programs] = await Promise.all([
          createSnapshotUploadPayload(),
          countCompletedWorkouts(),
          getPrograms(db),
        ]);
        const confirmation = (
          isZh
            ? [
                '确认使用当前本机数据创建第一份云端备份？',
                '',
                `本机计划：${programs.length}`,
                `已完成训练：${completedWorkouts}`,
                `快照大小：${formatSnapshotSize(payload.bytes.byteLength)}`,
              ]
            : [
                'Create your first cloud backup from this device?',
                '',
                `Local programs: ${programs.length}`,
                `Completed workouts: ${completedWorkouts}`,
                `Snapshot size: ${formatSnapshotSize(payload.bytes.byteLength)}`,
              ]
        ).join('\n');
        const uploaded = await createInitialCloudBackup(() => confirmAction(confirmation));
        if (!uploaded) {
          return isZh ? '已取消创建第一份云端备份。' : 'Initial cloud backup canceled.';
        }
        setRemoteSnapshot(uploaded);
        return isZh ? '已创建第一份云端备份。' : 'Initial cloud backup created.';
      }
      if (
        checked.state === 'needs-choice' ||
        checked.state === 'conflict' ||
        checked.state === 'remote-update'
      ) {
        throw new Error(
          isZh
            ? '云端与本机数据需要手动选择，未自动覆盖。'
            : 'Local and cloud data differ — choose which version to keep.',
        );
      }
      const uploaded = await flushAutoSync();
      const status = getLocalSyncStatus();
      setRemoteSnapshot(status.latestSnapshot ?? null);
      if (
        status.state === 'needs-choice' ||
        status.state === 'conflict' ||
        status.state === 'remote-update'
      ) {
        throw new Error(
          isZh
            ? '云端与本机数据需要手动选择，未自动覆盖。'
            : 'Local and cloud data differ — choose which version to keep.',
        );
      }
      return uploaded
        ? isZh
          ? '云备份已上传。'
          : 'Cloud backup uploaded.'
        : isZh
          ? '云备份状态已是最新。'
          : 'Cloud backup is already up to date.';
    });

  const handleRestoreSnapshot = () => {
    const sizeInfo = remoteSnapshot
      ? `\n\n${t('backupRecovery.cloudSnapshotSize')}: ${formatSnapshotSize(remoteSnapshot.sizeBytes)}`
      : '';
    if (
      !confirmAction(appendActiveWorkoutWarning(t('settingsExtras.restoreConfirm') + sizeInfo, isZh))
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
    const prompt = isZh
      ? '确认使用本机数据覆盖云端备份？此操作不会删除本机数据。'
      : 'Overwrite the cloud backup with data from this device? Your local data will stay untouched.';
    if (!confirmAction(prompt)) return;
    void runSyncAction(async () => {
      const meta = await overwriteCloudWithLocal();
      setRemoteSnapshot(meta);
      return isZh ? '已使用本机数据更新云端备份。' : 'Cloud backup updated with local data.';
    });
  };

  const handleRestoreSnapshotById = (snapshot: RemoteSnapshotMeta) => {
    if (syncBusyRef.current) return;

    const confirmed = confirmAction(
      appendActiveWorkoutWarning(
        isZh
          ? `确认恢复到 ${formatTime(snapshot.createdAt, isZh)} 的云端快照？\n\n当前本机数据会先自动生成本地备份，然后替换为所选快照。`
          : `Restore cloud snapshot from ${formatTime(snapshot.createdAt, isZh)}?\n\nA local safety backup will be created first before replacing local data.`,
        isZh,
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
        const successMessage = isZh
          ? `已恢复到 ${formatTime(restored.meta.createdAt, isZh)} 的云端快照，本地备份：${restored.backupId}。`
          : `Restored cloud snapshot from ${formatTime(restored.meta.createdAt, isZh)}. Local backup: ${restored.backupId}.`;
        setSyncMessage(successMessage);
        showAlert(isZh ? '恢复成功' : 'Restore Complete', successMessage);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : isZh
              ? '云端历史快照恢复失败。'
              : 'Failed to restore cloud snapshot.';
        setSyncError(message);
        showAlert(isZh ? '恢复失败' : 'Restore Failed', message);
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
          isZh
            ? '确认导入所选 .sqlite 备份文件？当前本机数据会先自动备份，然后被替换为导入文件内容。'
            : 'Import the selected .sqlite backup file? Your current local data will be backed up first before being replaced.',
          isZh,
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
        return isZh ? '已同步' : 'Synced';
      case 'pending':
      case 'uploading':
        return isZh ? '待上传' : 'Pending';
      case 'remote-update':
        return isZh ? '云端有更新' : 'Cloud Update';
      case 'conflict':
      case 'needs-choice':
        return isZh ? '存在冲突' : 'Conflict';
      case 'initial-backup-required':
        return isZh ? '待首次备份' : 'Needs Backup';
      case 'checking':
        return isZh ? '检查中' : 'Checking';
      case 'offline':
        return isZh ? '离线' : 'Offline';
      case 'error':
        return isZh ? '同步异常' : 'Sync Error';
      case 'unavailable':
        return isZh ? '云端不可用' : 'Unavailable';
      default:
        return isZh ? getCloudBackupStatusLabel(cloudState) || '待上传' : 'Pending';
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
    ? formatTime(lastCloudSyncAt, isZh)
    : remoteSnapshot
      ? formatSnapshotSize(remoteSnapshot.sizeBytes)
      : isZh
        ? '暂无同步记录'
        : 'Not synced yet';

  const sheetsStatusLabel =
    sheetsConfigured == null
      ? isZh
        ? '检查中…'
        : 'Checking…'
      : sheetsConfigured
        ? isZh
          ? '已连接'
          : 'Connected'
        : isZh
          ? '未配置'
          : 'Not Set';

  const sheetsTileTimeLabel = sheetsPrefs.lastSyncedAt
    ? formatShortTime(sheetsPrefs.lastSyncedAt, isZh)
    : sheetsPrefs.autoSyncOnWorkoutComplete
      ? isZh
        ? '练完自动推送'
        : 'Auto after workout'
      : isZh
        ? '手动同步'
        : 'Manual sync';

  const sheetsTileMeta =
    sheetsPrefs.lastRowsWritten != null
      ? isZh
        ? `${sheetsTileTimeLabel} · ${sheetsPrefs.lastRowsWritten} 行`
        : `${sheetsTileTimeLabel} · ${sheetsPrefs.lastRowsWritten} rows`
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
    ? isZh
      ? `${localDbMeta.workoutSessionCount} 次训练 · ${formatSnapshotSize(localDbMeta.sizeBytes)}`
      : `${localDbMeta.workoutSessionCount} workouts · ${formatSnapshotSize(localDbMeta.sizeBytes)}`
    : isZh
      ? '本地数据库'
      : 'Local database';

  const cloudLatestSummary = latestSnapshot
    ? `${formatTime(latestSnapshot.createdAt, isZh)} · ${formatSnapshotSize(latestSnapshot.sizeBytes)}`
    : isZh
      ? '暂无'
      : 'None';

  const cloudLatestSha = latestSnapshot?.sha256.slice(0, 8) ?? '—';

  const syncSummary = isOwner
    ? isZh
      ? `云端快照 · Google 表格${
          sheetsConfigured
            ? sheetsPrefs.autoSyncOnWorkoutComplete
              ? '自动同步'
              : '已连接'
            : '未配置'
        }`
      : `Cloud Snapshots · Google Sheets ${
          sheetsConfigured
            ? sheetsPrefs.autoSyncOnWorkoutComplete
              ? 'Auto'
              : 'Connected'
            : 'Not Set'
        }`
    : isZh
      ? '云端自动快照'
      : 'Cloud Snapshots';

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
      title={isZh ? '云同步与备份' : 'Cloud Sync & Backup'}
      summary={syncSummary}
      badge={cloudStatusLabel}
      badgeTone={cloudBadgeTone}
    >
      <View style={styles.statusTilesRow}>
          <View style={styles.statusTile}>
            <Text style={styles.tileLabel} numberOfLines={1}>
              {isZh ? '云端快照' : 'Cloud Snapshot'}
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
                {isZh ? 'Google 表格镜像' : 'Google Sheets Mirror'}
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
              <Text style={styles.toggleLabel}>
                {isZh ? '练完自动同步 Google 表格' : 'Auto-sync to Google Sheets'}
              </Text>
              <Text style={styles.toggleSubtitle}>
                {isZh
                  ? '完成训练后静默备份，不阻塞记录'
                  : 'Silently backs up after each finished workout'}
              </Text>
            </View>
            <Switch
              value={sheetsPrefs.autoSyncOnWorkoutComplete}
              onValueChange={(value) => setSheetsPrefs(setSheetsAutoSyncEnabled(value))}
            />
          </View>
        ) : null}

        <View style={styles.buttonRow}>
          <Button
            title={isZh ? '立即备份云端' : 'Back Up Now'}
            onPress={handleUploadSnapshot}
            loading={syncBusy}
            disabled={syncBusy}
            size="md"
            style={styles.rowButton}
          />
          {isOwner ? (
            <Button
              title={isZh ? '立即同步表格' : 'Sync Sheets'}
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
          <Text style={styles.errorText}>
            {isZh ? `检查失败：${syncStatusMeta.lastError}` : `Check failed: ${syncStatusMeta.lastError}`}
          </Text>
        ) : null}
        {syncStatusMeta.state === 'initial-backup-required' ? (
          <Text style={styles.metaText}>
            {isZh
              ? '云端暂无备份，请确认本机数据后手动创建首次备份。'
              : 'No cloud backup yet. Review your local data and create your first backup.'}
          </Text>
        ) : null}

        {showConflictBox ? (
          <View style={styles.conflictBox}>
            <Text style={styles.conflictTitle}>
              {isZh ? '需要选择保留版本' : 'Choose Version to Keep'}
            </Text>
            <View style={styles.compareRow}>
              <View style={styles.compareCol}>
                <Text style={styles.compareLabel} numberOfLines={1}>
                  {isZh ? '本机数据' : 'This Device'}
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
                  {isZh
                    ? `上次 ${syncStatusMeta.lastSyncedAt ? formatTime(syncStatusMeta.lastSyncedAt, isZh) : '无'}`
                    : `Last ${syncStatusMeta.lastSyncedAt ? formatTime(syncStatusMeta.lastSyncedAt, isZh) : 'Never'}`}
                </Text>
              </View>
              <View style={styles.compareCol}>
                <Text style={styles.compareLabel} numberOfLines={1}>
                  {isZh ? '云端最新' : 'Latest Cloud'}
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
                title={isZh ? '拉取云端版本' : 'Use Cloud Version'}
                onPress={handleRestoreSnapshot}
                loading={syncBusy}
                variant="danger"
                size="md"
                style={styles.rowButton}
              />
              <Button
                title={isZh ? '用本机覆盖云端' : 'Overwrite Cloud'}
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
          <Text style={styles.accordionTitle}>
            {isZh ? '历史快照与高级恢复' : 'Snapshot History & Advanced'}
          </Text>
          {renderChevron()}
        </Pressable>

        <AnimatedAccordion
          expanded={advancedExpanded}
          openDuration={MOTION_DURATION.accordionOpen}
          closeDuration={MOTION_DURATION.accordionClose}
        >
          <View style={styles.advancedBody}>
            <View style={styles.historyHeaderRow}>
              <Text style={styles.historyTitle}>
                {isZh ? '云端历史快照（保留最近 10 份）' : 'Cloud History (Last 10)'}
              </Text>
              <Pressable
                onPress={() => void loadHistorySnapshots()}
                disabled={loadingHistory}
                style={styles.refreshButton}
                accessibilityRole="button"
              >
                <Text style={styles.refreshButtonText}>
                  {loadingHistory ? (isZh ? '刷新中…' : 'Refreshing…') : isZh ? '刷新' : 'Refresh'}
                </Text>
              </Pressable>
            </View>

            {loadingHistory && historySnapshots.length === 0 ? (
              <Text style={styles.metaText}>
                {isZh ? '加载云端历史快照中…' : 'Loading cloud snapshots…'}
              </Text>
            ) : null}
            {!loadingHistory && historySnapshots.length === 0 ? (
              <Text style={styles.metaText}>
                {isZh ? '暂无云端历史快照。' : 'No cloud snapshots yet.'}
              </Text>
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
                      {formatTime(snapshot.createdAt, isZh)} · {formatSnapshotSize(snapshot.sizeBytes)} ·
                      v{snapshot.schemaVersion}
                      {index === 0 ? (
                        <Text style={styles.latestTag}>{isZh ? ' 最新' : ' Latest'}</Text>
                      ) : null}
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
                      {isRestoring ? (isZh ? '恢复中…' : 'Restoring…') : isZh ? '恢复' : 'Restore'}
                    </Text>
                  </Pressable>
                </View>
              );
            })}

            <View style={styles.sectionDivider} />

            <View style={styles.buttonRow}>
              <Button
                title={isZh ? '检查云端状态' : 'Check Cloud Status'}
                onPress={handleCheckCloudSnapshot}
                loading={syncBusy}
                variant="secondary"
                size="md"
                style={styles.rowButton}
              />
              <Button
                title={isZh ? '导出表格 CSV' : 'Export CSV'}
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
                title={isZh ? '导出 .sqlite 备份' : 'Export .sqlite'}
                onPress={handleExportBackup}
                loading={backupBusy}
                size="md"
                style={styles.rowButton}
              />
              <Button
                title={isZh ? '导入 .sqlite 备份' : 'Import .sqlite'}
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
              title={isZh ? '查看本地备份恢复' : 'View Local Backups'}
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
