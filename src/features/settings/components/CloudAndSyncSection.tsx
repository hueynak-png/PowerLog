import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { type Href, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Button, Card, SectionHeader } from '@/src/components/ui';
import type { PowerLogDatabase } from '@/src/db/types';
import { getPrograms } from '@/src/repositories';
import {
  checkSyncState,
  createInitialCloudBackup,
  flushAutoSync,
  overwriteCloudWithLocal,
  subscribeToSyncStatus,
} from '@/src/services/autoSyncService';
import { countCompletedWorkouts } from '@/src/services/backupRecoveryService';
import {
  buildBackupCsvContent,
  buildSheetsBackupPayload,
  getAIProxyStatus,
  getGoogleSheetsBackupStatus,
  syncBackupToGoogleSheets,
  type AIProxyStatus,
} from '@/src/services/googleSheetsBackupService';
import {
  getCloudBackupCheckSuccessMessage,
  getCloudBackupStatusLabel,
} from '@/src/services/cloudBackupStatus';
import { restoreLatestCloudSnapshot } from '@/src/services/cloudSnapshotRestoreService';
import { exportBackupFile, importBackupFile } from '@/src/services/localBackupFileService';
import {
  createSnapshotUploadPayload,
  formatSnapshotSize,
} from '@/src/services/snapshotBackupService';
import {
  getLocalSyncStatus,
  type RemoteSnapshotMeta,
} from '@/src/services/syncService';
import { isWebAccessEnabled, logoutWebAccess } from '@/src/services/webAccessService';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

interface CloudAndSyncSectionProps {
  db: PowerLogDatabase | null;
}

export function CloudAndSyncSection({ db }: CloudAndSyncSectionProps) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [webLocking, setWebLocking] = useState(false);
  const [webLockError, setWebLockError] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<AIProxyStatus | null>(null);
  const [sheetsConfigured, setSheetsConfigured] = useState<boolean | null>(null);
  const [sheetsBusy, setSheetsBusy] = useState(false);
  const [sheetsMessage, setSheetsMessage] = useState<string | null>(null);
  const [sheetsError, setSheetsError] = useState<string | null>(null);

  const [syncExpanded, setSyncExpanded] = useState(false);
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

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const syncBusyRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    void Promise.all([getAIProxyStatus(), getGoogleSheetsBackupStatus()]).then(([ai, sheets]) => {
      if (!mounted) return;
      setAiStatus(ai);
      setSheetsConfigured(sheets.configured);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    return subscribeToSyncStatus(() => {
      const next = getLocalSyncStatus();
      setSyncStatusMeta(next);
      setRemoteSnapshot(next.latestSnapshot ?? null);
    });
  }, []);

  const handleSyncToGoogleSheets = async () => {
    if (!db || sheetsBusy) return;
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
        const uploaded = await createInitialCloudBackup(() =>
          typeof window !== 'undefined' && typeof window.confirm === 'function'
            ? window.confirm(confirmation)
            : false,
        );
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
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const sizeInfo = remoteSnapshot
        ? `\n\n${t('backupRecovery.cloudSnapshotSize')}: ${formatSnapshotSize(remoteSnapshot.sizeBytes)}`
        : '';
      if (!window.confirm(t('settingsExtras.restoreConfirm') + sizeInfo)) return;
    }
    void runSyncAction(async () => {
      const restored = await restoreLatestCloudSnapshot();
      setRemoteSnapshot(restored.meta);
      setSyncStatusMeta(getLocalSyncStatus());
      return t('settingsExtras.restoredCloudBackup', { backupId: restored.backupId });
    });
  };

  const handleOverwriteCloud = () => {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm('确认使用本机数据覆盖云端备份？此操作不会删除本机数据。')) return;
    }
    void runSyncAction(async () => {
      const meta = await overwriteCloudWithLocal();
      setRemoteSnapshot(meta);
      return '已使用本机数据更新云端备份。';
    });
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
      const backup = await importBackupFile(file);
      return t('settingsExtras.importedBackup', { backupId: backup.backupId });
    });

  const cloudStatusLabel = getCloudBackupStatusLabel(syncStatusMeta.state);

  return (
    <>
      <SectionHeader title={t('workout.aiCoach')} subtitle="Google AI Studio · Gemini 双层智能代理" />
      <Card variant="outlined" style={styles.card}>
        <View style={styles.statusRow}>
          <View
            style={[
              styles.statusDot,
              aiStatus && !aiStatus.configured ? { backgroundColor: theme.warning } : null,
            ]}
          />
          <Text style={styles.statusHeadline}>
            {aiStatus == null
              ? 'Google AI Studio (Gemini) 代理'
              : aiStatus.configured
                ? 'Google AI Studio (Gemini) 已就绪'
                : '待配置 GEMINI_API_KEY'}
          </Text>
        </View>
        <Text style={styles.cardText}>
          深度规划与周报使用 {aiStatus?.proModel ?? 'gemini-2.5-pro'}（限流自动降级），日常总结与解析使用{' '}
          {aiStatus?.flashModel ?? 'gemini-2.5-flash'}；通过 Cloudflare Access 服务端安全代理，浏览器不保存任何密钥。
        </Text>
      </Card>

      <SectionHeader
        title="Google 表格备份"
        subtitle="IronBase 主用，Google Sheets 镜像归档备份。"
      />
      <Card variant="outlined" style={styles.card}>
        <View style={styles.statusRow}>
          <View
            style={[
              styles.statusDot,
              sheetsConfigured === false ? { backgroundColor: theme.warning } : null,
            ]}
          />
          <Text style={styles.statusHeadline}>
            {sheetsConfigured === true
              ? '已连接 Google 表格 Apps Script Webhook'
              : sheetsConfigured === false
                ? '待绑定 Apps Script Webhook（可先导出 CSV）'
                : '检查 Google 表格备份连接中…'}
          </Text>
        </View>
        <Text style={styles.cardText}>
          一键将当前周期摘要、三大项 1RM 与全部已完成训练组/RPE 镜像同步到你的表格专属备份页（不覆盖原有 Config 与历史周次）。
        </Text>
        <Button
          title="立即同步到 Google 表格"
          onPress={() => void handleSyncToGoogleSheets()}
          loading={sheetsBusy}
          disabled={!db || sheetsBusy}
          variant="primary"
          size="md"
          fullWidth
        />
        <Button
          title="导出表格备份 CSV"
          onPress={() => void handleExportSheetsCsv()}
          disabled={!db || sheetsBusy}
          variant="secondary"
          size="md"
          fullWidth
        />
        {sheetsMessage ? <Text style={styles.savedText}>{sheetsMessage}</Text> : null}
        {sheetsError ? <Text style={styles.errorText}>{sheetsError}</Text> : null}
      </Card>

      <SectionHeader title="访问保护" subtitle="Cloudflare Access" />
      <Card variant="outlined" style={styles.card}>
        <Text style={styles.cardText}>
          已由 Cloudflare Access（hueynak@gmail.com）一键认证保护。退出将注销当前设备的访问会话。
        </Text>
        <Button
          title="退出 Cloudflare 登录"
          onPress={() => void handleLockWebApp()}
          loading={webLocking}
          variant="dangerSoft"
          size="md"
          fullWidth
        />
        {webLockError ? <Text style={styles.errorText}>{webLockError}</Text> : null}
      </Card>

      <SectionHeader title="云备份" subtitle="仅上传最新快照，恢复始终需要手动确认。" />
      <Card variant="outlined" style={styles.card}>
        <Pressable
          onPress={() => setSyncExpanded((prev) => !prev)}
          style={styles.expandHeader}
          accessibilityRole="button"
        >
          <Text style={styles.expandStatus}>• {cloudStatusLabel}</Text>
          <Text style={styles.expandToggle}>{syncExpanded ? '▲' : '▼'}</Text>
        </Pressable>

        {syncStatusMeta.state === 'error' && syncStatusMeta.lastError ? (
          <Text style={styles.errorText}>检查失败：{syncStatusMeta.lastError}</Text>
        ) : null}
        {syncStatusMeta.state === 'initial-backup-required' ? (
          <Text style={styles.cardText}>云端暂无备份。请确认本机数据后手动创建首次备份。</Text>
        ) : null}

        {syncExpanded ? (
          <>
            <Text style={styles.cardText}>
              恢复密钥仅保存在服务器，浏览器不会保存任何密钥或云端地址。
            </Text>
            <View style={styles.buttonRow}>
              <Button
                title="立即备份"
                onPress={handleUploadSnapshot}
                loading={syncBusy}
                size="md"
                style={styles.rowButton}
              />
              <Button
                title="检查云端"
                onPress={handleCheckCloudSnapshot}
                variant="secondary"
                loading={syncBusy}
                size="md"
                style={styles.rowButton}
              />
            </View>
            <Button
              title="从云端恢复"
              onPress={handleRestoreSnapshot}
              variant="danger"
              loading={syncBusy}
              size="md"
              fullWidth
            />
            {syncStatusMeta.state === 'conflict' || syncStatusMeta.state === 'needs-choice' ? (
              <View style={styles.buttonRow}>
                <Button
                  title="使用本机并覆盖云端"
                  onPress={handleOverwriteCloud}
                  variant="dangerSoft"
                  loading={syncBusy}
                  size="md"
                  style={styles.rowButton}
                />
                <Button
                  title="稍后处理"
                  onPress={() => setSyncExpanded(false)}
                  variant="ghost"
                  size="md"
                  style={styles.rowButton}
                />
              </View>
            ) : null}
          </>
        ) : null}

        {remoteSnapshot ? (
          <Text style={styles.metaText}>
            {t('settingsExtras.cloudBackup')}:{' '}
            {new Date(remoteSnapshot.createdAt).toLocaleString(i18n.language)} ·{' '}
            {formatSnapshotSize(remoteSnapshot.sizeBytes)} · {remoteSnapshot.sha256.slice(0, 8)}…
          </Text>
        ) : null}
        {syncStatusMeta.lastManualUploadAt ? (
          <Text style={styles.metaText}>
            {t('settingsExtras.lastManualUpload')}:{' '}
            {new Date(syncStatusMeta.lastManualUploadAt).toLocaleString(i18n.language)}
          </Text>
        ) : null}
        {syncStatusMeta.lastAutoUploadAt ? (
          <Text style={styles.metaText}>
            {t('settingsExtras.lastAutoUpload')}:{' '}
            {new Date(syncStatusMeta.lastAutoUploadAt).toLocaleString(i18n.language)}
          </Text>
        ) : null}
        {syncStatusMeta.lastRestoreAt ? (
          <Text style={styles.metaText}>
            {t('settingsExtras.lastRestore')}:{' '}
            {new Date(syncStatusMeta.lastRestoreAt).toLocaleString(i18n.language)}
          </Text>
        ) : null}
        {syncMessage ? <Text style={styles.savedText}>{syncMessage}</Text> : null}
        {syncError ? (
          <Text style={styles.errorText}>
            {t('settingsExtras.cloudSyncFailed')}: {syncError}
          </Text>
        ) : null}
      </Card>

      <SectionHeader title={t('settings.dataBackup')} subtitle={t('settingsExtras.dataBackupSubtitle')} />
      <Card variant="outlined" style={styles.card}>
        <Text style={styles.cardText}>{t('settingsExtras.dataBackupHint')}</Text>
        <View style={styles.buttonRow}>
          <Button
            title={t('settings.export')}
            onPress={handleExportBackup}
            loading={backupBusy}
            size="md"
            style={styles.rowButton}
          />
          <Button
            title={t('settings.import')}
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
          title={t('settingsExtras.viewLocalBackups')}
          onPress={() => router.push('/recovery' as Href)}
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
      </Card>
    </>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    card: { marginBottom: spacing.sm, gap: spacing.md },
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
    expandHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 40,
    },
    expandStatus: { ...typography.headline, color: theme.textPrimary },
    expandToggle: { ...typography.footnote, color: theme.textSecondary },
    buttonRow: { flexDirection: 'row', gap: spacing.sm },
    rowButton: { flex: 1 },
    savedText: { ...typography.footnote, color: theme.success, fontWeight: '600' },
    errorText: { ...typography.footnote, color: theme.danger, fontWeight: '600' },
  });
