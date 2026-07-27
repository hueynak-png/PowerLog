import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { type Href, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Card, NumberField, SectionHeader, TextField } from '@/src/components/ui';
import type { BodyweightEntry, LiftType } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { addBodyweightEntry, getLatestBodyweight, getPrograms, updateBodyweightEntry } from '@/src/repositories';
import { configureAI, getAIConfig, isAIConfigured, testAIConnection } from '@/src/services/aiService';
import { listPendingChatGPTPlans } from '@/src/services/chatgptPlanSyncClient';
import { clearChatGPTSyncCode, getChatGPTSyncCode, saveChatGPTSyncCode } from '@/src/services/chatgptPlanSyncSettings';
import {
  configureSync,
  createRecoveryKey,
  getLatestSnapshotMeta,
  getLocalSyncStatus,
  getSyncConfig,
  isSyncConfigured,
  type RemoteSnapshotMeta,
  uploadSnapshot,
} from '@/src/services/syncService';
import { checkSyncState, createInitialCloudBackup, flushAutoSync, overwriteCloudWithLocal, subscribeToSyncStatus } from '@/src/services/autoSyncService';
import { exportBackupFile, importBackupFile } from '@/src/services/localBackupFileService';
import { createSnapshotUploadPayload, formatSnapshotSize } from '@/src/services/snapshotBackupService';
import { countCompletedWorkouts } from '@/src/services/backupRecoveryService';
import { getCloudBackupCheckSuccessMessage, getCloudBackupStatusLabel } from '@/src/services/cloudBackupStatus';
import { restoreLatestCloudSnapshot } from '@/src/services/cloudSnapshotRestoreService';
import { getAppVersion, releaseNotes } from '@/src/services/versionService';
import { hasPwaUpdateAvailable, reloadForPwaUpdate, subscribeToPwaUpdates } from '@/src/services/pwaUpdateService';
import { isWebAccessEnabled, logoutWebAccess } from '@/src/services/webAccessService';
import { useSettingsStore } from '@/src/stores/useSettingsStore';
import { colors, radius, spacing, typography } from '@/src/theme';

export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const isWeb = Platform.OS === 'web';
  const router = useRouter();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const profile = useSettingsStore((state) => state.profile);
  const getMaxForLift = useSettingsStore((state) => state.getMaxForLift);
  const updateMax = useSettingsStore((state) => state.updateMax);
  const updateProfile = useSettingsStore((state) => state.updateProfile);

  const [squat, setSquat] = useState<number | null>(null);
  const [bench, setBench] = useState<number | null>(null);
  const [deadlift, setDeadlift] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(60);
  const [isSaving, setIsSaving] = useState(false);
  const [latestBodyweight, setLatestBodyweight] = useState<BodyweightEntry | null>(null);
  const [bodyweightValue, setBodyweightValue] = useState<number | null>(null);
  const [isSavingBodyweight, setIsSavingBodyweight] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(profile?.lastSettingsSavedAt ?? null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // AI configuration
  const savedAIConfig = getAIConfig();
  const [aiBaseUrl, setAiBaseUrl] = useState(savedAIConfig.baseUrl);
  const [aiAuthToken, setAiAuthToken] = useState(savedAIConfig.authToken);
  const [aiConfigured, setAiConfigured] = useState(isAIConfigured());
  const [aiExpanded, setAiExpanded] = useState(!isAIConfigured());
  const [aiTestBusy, setAiTestBusy] = useState(false);
  const [aiTestMessage, setAiTestMessage] = useState<string | null>(null);
  const [aiTestError, setAiTestError] = useState<string | null>(null);
  const [webLocking, setWebLocking] = useState(false);
  const [webLockError, setWebLockError] = useState<string | null>(null);
  const [chatGPTSyncCode, setChatGPTSyncCode] = useState('');
  const [chatGPTSyncBusy, setChatGPTSyncBusy] = useState(false);
  const [chatGPTSyncMessage, setChatGPTSyncMessage] = useState<string | null>(null);
  const [chatGPTSyncError, setChatGPTSyncError] = useState<string | null>(null);

  const savedSyncConfig = getSyncConfig();
  const [syncBaseUrl, setSyncBaseUrl] = useState(savedSyncConfig.baseUrl || (isWeb ? '' : savedAIConfig.baseUrl));
  const [syncRecoveryKey, setSyncRecoveryKey] = useState(savedSyncConfig.recoveryKey);
  const [syncConfigured, setSyncConfigured] = useState(isSyncConfigured());
  const [syncExpanded, setSyncExpanded] = useState(!isSyncConfigured());
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [remoteSnapshot, setRemoteSnapshot] = useState<RemoteSnapshotMeta | null>(null);
  const [syncStatusMeta, setSyncStatusMeta] = useState(getLocalSyncStatus());
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(hasPwaUpdateAvailable());
  const [releaseNotesExpanded, setReleaseNotesExpanded] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSquat(getMaxForLift('squat')?.oneRm ?? null);
    setBench(getMaxForLift('bench')?.oneRm ?? null);
    setDeadlift(getMaxForLift('deadlift')?.oneRm ?? null);
    setDuration(profile?.defaultSessionDuration ?? 60);
    setLastSavedAt(profile?.lastSettingsSavedAt ?? null);
  }, [getMaxForLift, profile?.defaultSessionDuration, profile?.lastSettingsSavedAt]);

  useEffect(() => {
    if (!db) return;

    let mounted = true;
    getLatestBodyweight(db).then((entry) => {
      if (!mounted) return;
      setLatestBodyweight(entry);
      setBodyweightValue(entry?.bodyweight ?? null);
    });

    return () => {
      mounted = false;
    };
  }, [db]);

  useEffect(() => subscribeToPwaUpdates(() => setUpdateAvailable(true)), []);

  useEffect(() => {
    let mounted = true;
    void getChatGPTSyncCode().then((value) => { if (mounted) setChatGPTSyncCode(value); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!isWeb) return;
    return subscribeToSyncStatus(() => {
      setSyncStatusMeta(getLocalSyncStatus());
      setRemoteSnapshot(getLocalSyncStatus().latestSnapshot ?? null);
      setSyncConfigured(isSyncConfigured());
    });
  }, [isWeb]);

  const saveLiftMax = async (liftType: LiftType, value: number | null) => {
    if (!db || value === null) return;
    await updateMax(db, liftType, value);
  };

  const handleSaveBodyweight = async () => {
    if (!db || bodyweightValue === null) return;

    setIsSavingBodyweight(true);
    try {
      const today = new Date().toISOString();
      if (latestBodyweight) {
        await updateBodyweightEntry(db, latestBodyweight.id, { bodyweight: bodyweightValue, date: today });
      } else {
        await addBodyweightEntry(db, { bodyweight: bodyweightValue, date: today });
      }
      const entry = await getLatestBodyweight(db);
      setLatestBodyweight(entry);
      setBodyweightValue(entry?.bodyweight ?? null);
    } finally {
      setIsSavingBodyweight(false);
    }
  };

  const handleSave = async () => {
    if (!db) return;

    setIsSaving(true);
    setSaveError(null);

    try {
      const savedAt = new Date().toISOString();
      await Promise.all([
        saveLiftMax('squat', squat),
        saveLiftMax('bench', bench),
        saveLiftMax('deadlift', deadlift),
        updateProfile(db, {
          ...(duration !== null ? { defaultSessionDuration: duration } : {}),
          lastSettingsSavedAt: savedAt,
        }),
      ]);

      // Save AI config
      if (!isWeb && aiBaseUrl && aiAuthToken) {
        configureAI(aiBaseUrl, aiAuthToken);
        setAiBaseUrl(getAIConfig().baseUrl);
        setAiAuthToken(getAIConfig().authToken);
        setAiConfigured(true);
        setAiExpanded(false);
      }

      setLastSavedAt(savedAt);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : t('settings.failedToSave'));
    } finally {
      setIsSaving(false);
    }
  };

  const saveSyncConfig = () => {
    configureSync(syncBaseUrl, syncRecoveryKey);
    setSyncBaseUrl(getSyncConfig().baseUrl);
    setSyncRecoveryKey(getSyncConfig().recoveryKey);
    setSyncConfigured(isSyncConfigured());
    setSyncExpanded(false);
    setSyncMessage(t('settings.cloudSyncSaved'));
    setSyncError(null);
  };

  const handleTestAIConnection = async () => {
    setAiTestBusy(true);
    setAiTestMessage(null);
    setAiTestError(null);
    try {
      const result = await testAIConnection(aiBaseUrl, aiAuthToken);
      setAiTestMessage(
        `URL: ${result.baseUrl}\nHealth: HTTP ${result.healthStatus}\nParse: HTTP ${result.parseStatus}\n${result.parseBody}`,
      );
    } catch (error) {
      setAiTestError(error instanceof Error ? error.message : 'Unknown error');
    } finally {
      setAiTestBusy(false);
    }
  };

  const handleSaveChatGPTSyncCode = async () => {
    setChatGPTSyncBusy(true);
    setChatGPTSyncMessage(null);
    setChatGPTSyncError(null);
    try {
      await saveChatGPTSyncCode(chatGPTSyncCode);
      setChatGPTSyncMessage('同步码已保存在此设备；不会写入训练数据或云端备份。');
    } catch (error) {
      setChatGPTSyncError(error instanceof Error ? error.message : '同步码保存失败。');
    } finally {
      setChatGPTSyncBusy(false);
    }
  };

  const handleCheckChatGPTPlans = async () => {
    setChatGPTSyncBusy(true);
    setChatGPTSyncMessage(null);
    setChatGPTSyncError(null);
    try {
      const items = await listPendingChatGPTPlans(chatGPTSyncCode);
      setChatGPTSyncMessage(`连接成功：发现 ${items.length} 个待导入计划。`);
    } catch (error) {
      setChatGPTSyncError(error instanceof Error ? error.message : '无法检查待导入计划。');
    } finally {
      setChatGPTSyncBusy(false);
    }
  };

  const handleClearChatGPTSyncCode = async () => {
    setChatGPTSyncBusy(true);
    setChatGPTSyncMessage(null);
    setChatGPTSyncError(null);
    try {
      await clearChatGPTSyncCode();
      setChatGPTSyncCode('');
      setChatGPTSyncMessage('已清除本设备中的 ChatGPT 同步码。');
    } catch (error) {
      setChatGPTSyncError(error instanceof Error ? error.message : '同步码清除失败。');
    } finally {
      setChatGPTSyncBusy(false);
    }
  };

  const handleLockWebApp = async () => {
    if (!isWebAccessEnabled || webLocking) return;

    setWebLocking(true);
    setWebLockError(null);
    try {
      await logoutWebAccess();
    } catch {
      setWebLockError('无法锁定应用，请稍后重试。');
      setWebLocking(false);
    }
  };

  const runSyncAction = async (action: () => Promise<string>) => {
    setSyncBusy(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      setSyncMessage(await action());
      setSyncStatusMeta(getLocalSyncStatus());
      setSyncConfigured(isSyncConfigured());
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : t('settings.cloudSyncFailed'));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleCreateRecoveryKey = () => runSyncAction(async () => {
    const created = await createRecoveryKey(syncBaseUrl);
    setSyncRecoveryKey(created.recoveryKey);
    setSyncBaseUrl(getSyncConfig().baseUrl);
    setSyncConfigured(true);
    setSyncExpanded(true);
    return t('settings.recoveryKeyCreated');
  });

  const handleCheckCloudSnapshot = () => runSyncAction(async () => {
    if (isWeb) {
      const status = await checkSyncState();
      setRemoteSnapshot(status.latestSnapshot ?? null);
      return getCloudBackupCheckSuccessMessage(status);
    }
    saveSyncConfig();
    const meta = await getLatestSnapshotMeta();
    setRemoteSnapshot(meta);
    return meta ? `${t('settingsExtras.cloudSnapshotFoundFrom')} ${new Date(meta.createdAt).toLocaleString(i18n.language)}.` : t('settings.noSnapshot');
  });

  const handleUploadSnapshot = () => runSyncAction(async () => {
    if (isWeb) {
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
      if (checked.state === 'needs-choice' || checked.state === 'conflict' || checked.state === 'remote-update') {
        throw new Error('云端与本机数据需要手动选择，未自动覆盖。');
      }
      const uploaded = await flushAutoSync();
      const status = getLocalSyncStatus();
      setRemoteSnapshot(status.latestSnapshot ?? null);
      if (status.state === 'needs-choice' || status.state === 'conflict' || status.state === 'remote-update') {
        throw new Error('云端与本机数据需要手动选择，未自动覆盖。');
      }
      return uploaded ? '云备份已上传。' : '云备份状态已是最新。';
    }
    saveSyncConfig();
    const { bytes, meta: localMeta } = await createSnapshotUploadPayload();
    const meta = await uploadSnapshot(bytes, localMeta);
    setRemoteSnapshot(meta);
    return t('settingsExtras.uploadedBackup', { size: formatSnapshotSize(meta.sizeBytes), date: new Date(meta.createdAt).toLocaleString(i18n.language) });
  });

  const restoreLatestSnapshot = () => runSyncAction(async () => {
    saveSyncConfig();
    const restored = await restoreLatestCloudSnapshot();
    setRemoteSnapshot(restored.meta);
    setSyncStatusMeta(getLocalSyncStatus());
    return t('settingsExtras.restoredCloudBackup', { backupId: restored.backupId });
  });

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

  const handleExportBackup = () => runBackupAction(async () => {
    const filename = await exportBackupFile();
    return t('settingsExtras.exportedFile', { filename });
  });

  const handleImportBackup = (file: File) => runBackupAction(async () => {
    const backup = await importBackupFile(file);
    return t('settingsExtras.importedBackup', { backupId: backup.backupId });
  });

  const handleRestoreSnapshot = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const sizeInfo = remoteSnapshot
        ? `\n\n${t('backupRecovery.cloudSnapshotSize')}: ${formatSnapshotSize(remoteSnapshot.sizeBytes)}`
        : '';
      const confirmed = window.confirm(t('settingsExtras.restoreConfirm') + sizeInfo);
      if (!confirmed) return;
      restoreLatestSnapshot();
      return;
    }

    Alert.alert(
      t('settings.restoreCloudBackup'),
      t('settingsExtras.restoreHint'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('settings.restoreCloudBackup'), style: 'destructive', onPress: restoreLatestSnapshot },
      ],
    );
  };

  const handleOverwriteCloud = () => {
    const proceed = Platform.OS === 'web'
      ? window.confirm('确认使用本机数据覆盖云端备份？此操作不会删除本机数据。')
      : true;
    if (!proceed) return;
    void runSyncAction(async () => {
      const meta = await overwriteCloudWithLocal();
      setRemoteSnapshot(meta);
      return '已使用本机数据更新云端备份。';
    });
  };

  const cloudStatusLabel = getCloudBackupStatusLabel(syncStatusMeta.state);

  if (!db) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.loadingText}>{t('common.loading')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { paddingTop: insets.top }]}>
          <Text style={styles.eyebrow}>{t('settings.controlRoom')}</Text>
          <View style={styles.titleRow}>
            <Text style={styles.title}>{t('nav.settings')}</Text>
            <Pressable
              style={styles.langToggle}
              onPress={() => i18n.changeLanguage(i18n.language === 'zh-CN' ? 'en' : 'zh-CN')}
              accessibilityLabel={t('settingsExtras.switchLanguage')}
            >
              <Text style={styles.langToggleText}>{i18n.language === 'zh-CN' ? 'EN' : '中'}</Text>
            </Pressable>
          </View>
          <Text style={styles.subtitle}>{t('settingsExtras.heroSubtitle')}</Text>
        </View>

        <SectionHeader title={t('settings.oneRMSettings')} subtitle={t('settingsExtras.currentMaxes')} />
        <Card variant="elevated" style={styles.card}>
          <View style={styles.cardTopRow}>
            <Text style={styles.cardKicker}>{t('settingsExtras.strengthProfile')}</Text>
            <Text style={styles.statusPill}>{t('settingsExtras.bigThree')}</Text>
          </View>
          <NumberField label={t('settingsExtras.squat1RM')} value={squat} onChangeValue={setSquat} step={2.5} min={0} unit="kg" />
          <NumberField label={t('settingsExtras.bench1RM')} value={bench} onChangeValue={setBench} step={2.5} min={0} unit="kg" />
          <NumberField label={t('settingsExtras.deadlift1RM')} value={deadlift} onChangeValue={setDeadlift} step={2.5} min={0} unit="kg" />
        </Card>

        <SectionHeader title={t('settings.trainingPreferences')} subtitle={t('settingsExtras.trainingPrefsSubtitle')} />
        <Card variant="tonal" style={styles.card}>
          <NumberField
            label={t('settingsExtras.defaultSessionDuration')}
            value={duration}
            onChangeValue={setDuration}
            step={5}
            min={30}
            max={180}
            unit="min"
          />
        </Card>

        <SectionHeader title={t('settings.bodyweight')} subtitle={t('settingsExtras.bodyweightHint')} />
        <Card style={styles.card}>
          <View style={styles.cardTopRow}>
            <Text style={styles.cardKicker}>{t('settingsExtras.bodyContext')}</Text>
            <Text style={styles.statusPill}>{latestBodyweight ? t('settingsExtras.tracked') : t('common.noData')}</Text>
          </View>
          <Text style={styles.cardText}>
            {t('settingsExtras.latest')}: {latestBodyweight ? `${latestBodyweight.bodyweight} kg · ${new Date(latestBodyweight.date).toLocaleDateString(i18n.language)}` : t('common.noData')}
          </Text>
          <NumberField label={t('settings.bodyweight')} value={bodyweightValue} onChangeValue={setBodyweightValue} step={0.5} min={20} unit="kg" />
          <Button
            title={t('settings.saveBodyweight')}
            onPress={handleSaveBodyweight}
            disabled={bodyweightValue === null}
            loading={isSavingBodyweight}
            size="md"
          />
        </Card>

        <SectionHeader title={t('workout.aiCoach')} subtitle={t('settingsExtras.aiCoachSubtitle')} />
        {isWeb ? (
          <Card variant="coach" style={styles.card}>
            <Text style={styles.aiStatus}>✓ 内置 AI 服务</Text>
            <Text style={styles.cardText}>Web 版会通过受保护的内置服务连接 AI，无需输入 endpoint 或 token。</Text>
          </Card>
        ) : (
          <Card variant="coach" style={styles.card}>
            <Pressable onPress={() => setAiExpanded(!aiExpanded)} style={styles.aiHeader}>
              <Text style={[styles.aiStatus, !aiConfigured && styles.aiNotConfigured]}>
                {aiConfigured ? '✓ ' + t('settingsExtras.aiConfigured') : '✗ ' + t('settingsExtras.notConfigured')}
              </Text>
              <Text style={styles.aiToggle}>{aiExpanded ? '▲' : '▼'}</Text>
            </Pressable>
            {aiExpanded && (
              <>
                <TextField
                  label={t('settingsExtras.backendUrl')}
                  value={aiBaseUrl}
                  onChangeText={setAiBaseUrl}
                  placeholder="https://your-worker.workers.dev"
                />
                <TextField
                  label={t('settingsExtras.authToken')}
                  value={aiAuthToken}
                  onChangeText={setAiAuthToken}
                  placeholder={t('settingsExtras.yourAuthToken')}
                />
                <Button
                  title="测试 AI 连接"
                  onPress={handleTestAIConnection}
                  loading={aiTestBusy}
                  disabled={!aiBaseUrl || !aiAuthToken || aiTestBusy}
                  variant="secondary"
                  size="sm"
                  fullWidth
                />
                {aiTestMessage ? <Text style={styles.savedText}>{aiTestMessage}</Text> : null}
                {aiTestError ? <Text style={styles.errorText}>AI 连接失败: {aiTestError}</Text> : null}
              </>
            )}
          </Card>
        )}

        {isWeb ? (
          <>
            <SectionHeader title="ChatGPT 计划同步" subtitle="仅检查并导入你确认的待导入计划。" />
            <Card variant="elevated" style={styles.card}>
              <Text style={styles.cardText}>同步码仅保存在本设备，用于请求受保护的计划收件箱；不会显示、记录或发送到训练数据中。</Text>
              <TextField
                label="ChatGPT 同步码"
                value={chatGPTSyncCode}
                onChangeText={setChatGPTSyncCode}
                placeholder="粘贴你的同步码"
                secureTextEntry
              />
              <View style={styles.buttonRow}>
                <Button title="保存同步码" onPress={() => void handleSaveChatGPTSyncCode()} loading={chatGPTSyncBusy} size="sm" style={styles.rowButton} />
                <Button title="检查待导入计划" onPress={() => void handleCheckChatGPTPlans()} loading={chatGPTSyncBusy} disabled={!chatGPTSyncCode.trim()} variant="secondary" size="sm" style={styles.rowButton} />
              </View>
              <Button title="清除同步码" onPress={() => void handleClearChatGPTSyncCode()} loading={chatGPTSyncBusy} variant="ghost" size="sm" />
              {chatGPTSyncMessage ? <Text style={styles.savedText}>{chatGPTSyncMessage}</Text> : null}
              {chatGPTSyncError ? <Text style={styles.errorText}>{chatGPTSyncError}</Text> : null}
            </Card>
          </>
        ) : null}

        {isWeb ? (
          <>
            <SectionHeader title="访问" subtitle="Private web access" />
            <Card variant="elevated" style={styles.card}>
              <Text style={styles.cardText}>此操作会清除当前浏览器会话，并返回锁定页面。</Text>
              <Button title="锁定应用" onPress={() => void handleLockWebApp()} loading={webLocking} variant="danger" fullWidth />
              {webLockError ? <Text style={styles.errorText}>{webLockError}</Text> : null}
            </Card>
          </>
        ) : null}

        <SectionHeader title={isWeb ? '云备份' : t('settings.cloudSync')} subtitle={isWeb ? '内置云备份：仅上传，恢复始终需要手动确认。' : t('settingsExtras.cloudSyncSubtitle')} />
        <Card variant="elevated" style={styles.card}>
          <Pressable onPress={() => setSyncExpanded(!syncExpanded)} style={styles.aiHeader}>
            <Text style={[styles.aiStatus, !syncConfigured && styles.aiNotConfigured]}>
              {isWeb ? `• ${cloudStatusLabel}` : (syncConfigured ? '✓ ' + t('settingsExtras.cloudSyncConfigured') : '✗ ' + t('settingsExtras.notConfigured'))}
            </Text>
            <Text style={styles.aiToggle}>{syncExpanded ? '▲' : '▼'}</Text>
          </Pressable>
          {isWeb && syncStatusMeta.state === 'error' && syncStatusMeta.lastError ? (
            <Text style={styles.errorText}>检查失败：{syncStatusMeta.lastError}</Text>
          ) : null}
          {isWeb && syncStatusMeta.state === 'initial-backup-required' ? (
            <Text style={styles.cardText}>云端暂无备份。请确认本机数据后手动创建首次备份。</Text>
          ) : null}
          {syncExpanded && isWeb && (
            <>
              <Text style={styles.cardText}>Recovery Key 仅保存在服务器，浏览器不会保存密钥或云端地址。</Text>
              <View style={styles.buttonRow}>
                <Button title="立即备份" onPress={handleUploadSnapshot} loading={syncBusy} size="sm" style={styles.rowButton} />
                <Button title="检查云端" onPress={handleCheckCloudSnapshot} variant="secondary" loading={syncBusy} size="sm" style={styles.rowButton} />
              </View>
              <Button title="从云端恢复" onPress={handleRestoreSnapshot} variant="danger" loading={syncBusy} size="md" fullWidth />
              {(syncStatusMeta.state === 'conflict' || syncStatusMeta.state === 'needs-choice') ? (
                <View style={styles.buttonRow}>
                  <Button title="使用本机并覆盖云端" onPress={handleOverwriteCloud} variant="secondary" loading={syncBusy} size="sm" style={styles.rowButton} />
                  <Button title="稍后处理" onPress={() => setSyncExpanded(false)} variant="ghost" size="sm" style={styles.rowButton} />
                </View>
              ) : null}
            </>
          )}
          {syncExpanded && !isWeb && (
            <>
              <Text style={styles.cardText}>{t('settingsExtras.cloudSyncHint')}</Text>
              <TextField label={t('settingsExtras.backendUrl')} value={syncBaseUrl} onChangeText={setSyncBaseUrl} placeholder="https://your-worker.workers.dev" />
              <TextField label={t('settingsExtras.recoveryKey')} value={syncRecoveryKey} onChangeText={setSyncRecoveryKey} placeholder={t('settingsExtras.recoveryKeyPlaceholder')} />
              <View style={styles.buttonRow}>
                <Button title={t('settings.create')} onPress={handleCreateRecoveryKey} loading={syncBusy} size="sm" style={styles.rowButton} />
                <Button title={t('common.save')} onPress={saveSyncConfig} variant="secondary" disabled={!syncBaseUrl || !syncRecoveryKey} size="sm" style={styles.rowButton} />
              </View>
              <View style={styles.buttonRow}>
                <Button title={t('settings.check')} onPress={handleCheckCloudSnapshot} variant="secondary" disabled={!syncBaseUrl || !syncRecoveryKey} loading={syncBusy} size="sm" style={styles.rowButton} />
                <Button title={t('settings.upload')} onPress={handleUploadSnapshot} disabled={!syncBaseUrl || !syncRecoveryKey} loading={syncBusy} size="sm" style={styles.rowButton} />
              </View>
              <Button title={t('settings.restoreCloudBackup')} onPress={handleRestoreSnapshot} variant="danger" disabled={!syncBaseUrl || !syncRecoveryKey} loading={syncBusy} size="md" fullWidth />
            </>
          )}
          {remoteSnapshot ? (
            <Text style={styles.cardText}>
              {t('settingsExtras.cloudBackup')}: {new Date(remoteSnapshot.createdAt).toLocaleString(i18n.language)} · {formatSnapshotSize(remoteSnapshot.sizeBytes)} · {remoteSnapshot.sha256.slice(0, 8)}…
            </Text>
          ) : null}
          {syncStatusMeta.lastManualUploadAt ? <Text style={styles.cardText}>{t('settingsExtras.lastManualUpload')}: {new Date(syncStatusMeta.lastManualUploadAt).toLocaleString(i18n.language)}</Text> : null}
          {syncStatusMeta.lastAutoUploadAt ? <Text style={styles.cardText}>{t('settingsExtras.lastAutoUpload')}: {new Date(syncStatusMeta.lastAutoUploadAt).toLocaleString(i18n.language)}</Text> : null}
          {syncStatusMeta.lastRestoreAt ? <Text style={styles.cardText}>{t('settingsExtras.lastRestore')}: {new Date(syncStatusMeta.lastRestoreAt).toLocaleString(i18n.language)}</Text> : null}
          {syncMessage ? <Text style={styles.savedText}>{syncMessage}</Text> : null}
          {syncError ? <Text style={styles.errorText}>{t('settingsExtras.cloudSyncFailed')}: {syncError}</Text> : null}
        </Card>

        <SectionHeader title={t('settings.dataBackup')} subtitle={t('settingsExtras.dataBackupSubtitle')} />
        <Card variant="tonal" style={styles.card}>
          <Text style={styles.cardText}>{t('settingsExtras.dataBackupHint')}</Text>
          {Platform.OS === 'web' ? (
            <>
              <View style={styles.buttonRow}>
                <Button title={t('settings.export')} onPress={handleExportBackup} loading={backupBusy} size="sm" style={styles.rowButton} />
                <Button title={t('settings.import')} onPress={() => fileInputRef.current?.click()} variant="secondary" disabled={backupBusy} size="sm" style={styles.rowButton} />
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
            </>
          ) : (
            <Text style={styles.cardText}>{t('settingsExtras.fileBackupWebOnly')}</Text>
          )}
          {backupMessage ? <Text style={styles.savedText}>{backupMessage}</Text> : null}
          {backupError ? <Text style={styles.errorText}>{t('settingsExtras.backupFailed')}: {backupError}</Text> : null}
        </Card>

        <SectionHeader title={t('settingsExtras.localBackupRecovery')} subtitle={t('settingsExtras.localBackupRecoveryHint')} />
        <Card variant="tonal" style={styles.card}>
          <Text style={styles.cardText}>{t('settingsExtras.localBackupRecoveryDesc')}</Text>
          <Button
            title={t('settingsExtras.viewLocalBackups')}
            onPress={() => router.push('/recovery' as Href)}
            variant="secondary"
            size="md"
            fullWidth
          />
        </Card>

        <SectionHeader title={t('settings.appVersion')} subtitle={t('settingsExtras.pwaUpdateStatus')} />
        <Card variant="outlined" style={styles.card}>
          <Pressable style={styles.cardTopRow} onPress={() => setReleaseNotesExpanded((value) => !value)}>
            <Text style={styles.cardKicker}>{t('settingsExtras.powerLogVersion', { version: getAppVersion() })}</Text>
            <Text style={styles.statusPill}>{updateAvailable ? t('settings.updateReady') : t('settingsExtras.current')}</Text>
          </Pressable>
          <Text style={styles.cardText}>{updateAvailable ? t('settingsExtras.updateAvailableHint') : t('settingsExtras.upToDateHint')}</Text>
          <Button title={releaseNotesExpanded ? t('settings.hideUpdateNotes') : t('settings.viewUpdateNotes')} onPress={() => setReleaseNotesExpanded((value) => !value)} variant="secondary" size="sm" fullWidth />
          {releaseNotesExpanded ? (
            <View style={styles.releaseList}>
              {releaseNotes.map((release) => (
                <View key={release.version} style={styles.releaseItem}>
                  <Text style={styles.releaseTitle}>v{release.version} · {release.date}</Text>
                  {release.highlights.map((highlight) => (
                    <Text key={highlight} style={styles.releaseText}>• {highlight}</Text>
                  ))}
                </View>
              ))}
            </View>
          ) : null}
          {updateAvailable ? <Button title={t('common.refresh')} onPress={reloadForPwaUpdate} variant="secondary" size="sm" fullWidth /> : null}
        </Card>

        <Button title={t('settings.saveSettings')} onPress={handleSave} loading={isSaving} fullWidth />
        {lastSavedAt ? <Text style={styles.savedText}>{t('settings.lastSaved', { date: new Date(lastSavedAt).toLocaleString(i18n.language) })}</Text> : null}
        {saveError ? <Text style={styles.errorText}>{t('settings.saveFailed')}: {saveError}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.lg,
    paddingBottom: spacing.dockBottomInset,
    gap: spacing.md,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  loadingText: {
    ...typography.subhead,
    color: colors.textSecondary,
  },
  hero: {
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
  },
  eyebrow: {
    ...typography.overline,
    color: colors.primary,
    marginBottom: spacing.xs,
  },
  title: {
    ...typography.largeTitle,
    color: colors.textPrimary,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  langToggle: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  langToggleText: {
    ...typography.caption,
    color: colors.primary,
    fontWeight: '800',
    fontSize: 12,
  },
  subtitle: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: spacing.xs,
    lineHeight: 22,
  },
  card: {
    marginBottom: spacing.sm,
    gap: spacing.md,
  },
  cardTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  cardKicker: { ...typography.overline, color: colors.primary },
  statusPill: { ...typography.caption, color: colors.recovery, fontWeight: '800', backgroundColor: colors.successSoft, borderRadius: radius.full, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, overflow: 'hidden' },
  cardText: {
    ...typography.body,
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  rowButton: {
    flex: 1,
    paddingHorizontal: spacing.md,
  },
  aiHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  aiStatus: {
    ...typography.footnote,
    color: colors.success,
    fontWeight: '700',
  },
  aiNotConfigured: {
    color: colors.textSecondary,
  },
  aiToggle: {
    ...typography.callout,
    color: colors.textSecondary,
  },
  savedText: {
    ...typography.footnote,
    color: colors.success,
    marginTop: spacing.sm,
    textAlign: 'center',
  },
  errorText: {
    ...typography.footnote,
    color: colors.danger,
    marginTop: spacing.sm,
    textAlign: 'center',
  },
  releaseList: {
    gap: spacing.sm,
  },
  releaseItem: {
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
    paddingTop: spacing.sm,
  },
  releaseTitle: {
    ...typography.subhead,
    color: colors.textPrimary,
    fontWeight: '800',
    marginBottom: spacing.xs,
  },
  releaseText: {
    ...typography.footnote,
    color: colors.textSecondary,
    lineHeight: 18,
  },
});
