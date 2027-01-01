import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Card, GeminiBackdrop, SafeAreaView, ScreenTransition, SectionHeader } from '@/src/components/ui';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import {
  formatSnapshotSize,
  getBackupMeta,
  getCurrentDbMeta,
  listBackupKeys,
  restoreFromBackup,
  type DatabaseSnapshotMeta,
} from '@/src/services/localBackupService';
import {
  isWorkoutInProgressForRestore,
  resetClientRuntimeAfterRestore,
} from '@/src/services/restoreRuntimeService';
import { spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

type BackupMeta = DatabaseSnapshotMeta & { createdAt: string };

export function BackupRecoveryScreen() {
  const { t, i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ from?: string }>();
  const from = typeof params?.from === 'string' ? params.from : undefined;
  const theme = useThemeColors();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const horizontalPadding = isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg;
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [loading, setLoading] = useState(true);
  const [currentMeta, setCurrentMeta] = useState<DatabaseSnapshotMeta | null>(
    null,
  );
  const [backups, setBackups] = useState<{ key: string; meta: BackupMeta }[]>(
    [],
  );
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleBack = () => {
    if (from === 'settings') {
      router.replace?.('/(tabs)/settings' as Href);
      return;
    }
    if (from === 'home') {
      if (typeof router?.canGoBack === 'function' && router.canGoBack()) {
        router.back?.();
      } else {
        router.replace?.('/(tabs)' as Href);
      }
      return;
    }
    router.replace?.('/(tabs)/settings' as Href);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [meta, keys] = await Promise.all([
        getCurrentDbMeta(),
        listBackupKeys(),
      ]);
      setCurrentMeta(meta);

      const entries: { key: string; meta: BackupMeta }[] = [];
      for (const key of keys) {
        const backupMeta = await getBackupMeta(key);
        if (backupMeta) {
          entries.push({ key, meta: backupMeta });
        }
      }
      setBackups(entries);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isZh
            ? '加载备份数据失败。'
            : 'Failed to load local backups.',
      );
    } finally {
      setLoading(false);
    }
  }, [isZh]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRestore = useCallback(
    async (backupKey: string) => {
      const confirmMessage = isWorkoutInProgressForRestore()
        ? isZh
          ? '当前有进行中的训练，恢复将中止该训练并用所选备份替换全部当前数据，确定继续吗？'
          : 'A workout is in progress. Restoring will discard it and replace all current data. Continue?'
        : isZh
          ? '这会用所选备份替换当前数据，确定继续吗？'
          : 'This will replace your current data with the selected backup. Continue?';

      const doRestore = async () => {
        setRestoringKey(backupKey);
        setError(null);
        setMessage(null);
        try {
          const result = await restoreFromBackup(backupKey);
          await resetClientRuntimeAfterRestore({ reloadWeb: true });
          setMessage(
            isZh
              ? `备份已恢复（ID：${result.preRestoreBackupId}）。请重新加载应用以查看恢复的数据。`
              : `Backup restored (ID: ${result.preRestoreBackupId}). Reload the app to view restored data.`,
          );
          await loadData();
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : isZh
                ? '恢复备份失败。'
                : 'Failed to restore backup.',
          );
        } finally {
          setRestoringKey(null);
        }
      };

      if (
        Platform.OS === 'web' &&
        typeof window !== 'undefined' &&
        typeof window.confirm === 'function'
      ) {
        const confirmed = window.confirm(confirmMessage);
        if (!confirmed) return;
        await doRestore();
        return;
      }

      Alert.alert(
        isZh ? '恢复备份' : 'Restore Backup',
        confirmMessage,
        [
          { text: isZh ? '取消' : 'Cancel', style: 'cancel' },
          {
            text: isZh ? '恢复' : 'Restore',
            style: 'destructive',
            onPress: doRestore,
          },
        ],
      );
    },
    [isZh, loadData],
  );

  const formatDate = (iso: string): string => {
    try {
      return new Intl.DateTimeFormat(isZh ? 'zh-CN' : 'en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(iso));
    } catch {
      return iso;
    }
  };

  const renderBackupItem = ({
    item,
  }: {
    item: { key: string; meta: BackupMeta };
  }) => {
    const { key, meta } = item;
    const isRestoring = restoringKey === key;

    return (
      <Card variant="tonal" style={styles.backupCard}>
        <View style={styles.backupRow}>
          <View style={styles.backupInfo}>
            <Text style={styles.backupDate}>{formatDate(meta.createdAt)}</Text>
            <Text style={styles.backupSize}>
              {formatSnapshotSize(meta.sizeBytes)}
            </Text>
            <Text style={styles.backupDetail}>
              {isZh ? `计划：${meta.programCount}` : `Programs: ${meta.programCount}`}
            </Text>
            <Text style={styles.backupDetail}>
              {isZh ? `训练记录：${meta.workoutSessionCount}` : `Workouts: ${meta.workoutSessionCount}`}
            </Text>
            {meta.programCount === 0 && meta.workoutSessionCount === 0 ? (
              <Text style={styles.emptyNotice}>
                {isZh ? '暂无计划和训练记录' : 'No programs or workouts'}
              </Text>
            ) : null}
          </View>
          <Button
            title={isZh ? '恢复' : 'Restore'}
            onPress={() => handleRestore(key)}
            variant="secondary"
            size="sm"
            loading={isRestoring}
            disabled={restoringKey !== null}
          />
        </View>
      </Card>
    );
  };

  const topNav = (
    <View style={[styles.topNav, { paddingTop: insets.top }]}>
      <View
        style={[
          styles.topNavInner,
          isWideLayout && styles.contentWide,
          { paddingHorizontal: isWideLayout ? horizontalPadding : spacing.md },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            from === 'home'
              ? isZh
                ? '返回今日'
                : 'Back to Today'
              : isZh
                ? '返回设置'
                : 'Back to Settings'
          }
          onPress={handleBack}
          style={styles.backButton}
        >
          <Text style={styles.backButtonText}>{isZh ? '‹ 返回' : '‹ Back'}</Text>
        </Pressable>
        <Text style={styles.topNavTitle} numberOfLines={1}>
          {isZh ? '本地备份恢复' : 'Local Backups'}
        </Text>
        <View style={styles.topNavSpacer} />
      </View>
    </View>
  );

  if (!db) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
          {topNav}
          <View style={styles.loadingContainer}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('common.loading')}</Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="push">
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
      {topNav}
      <ScrollView
        contentContainerStyle={[styles.content, { paddingHorizontal: horizontalPadding }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.innerContent, isWideLayout && styles.contentWide]}>
          <View style={styles.hero}>
            <Text style={styles.eyebrow}>{isZh ? '数据安全' : 'DATA SAFETY'}</Text>
            <Text style={styles.subtitle}>
              {isZh
                ? '随时查看并恢复本机自动留底的备份快照。'
                : 'View and restore automatic local safety snapshots anytime.'}
            </Text>
          </View>

          <SectionHeader
            title={isZh ? '当前数据库' : 'Current Database'}
            subtitle={
              isZh
                ? '此设备上正在使用的本地数据。'
                : 'Active data currently stored on this device.'
            }
          />
          <Card variant="outlined" style={styles.card}>
            {loading && !currentMeta ? (
              <ActivityIndicator color={theme.primary} />
            ) : currentMeta ? (
              <View style={styles.metaContent}>
                <View style={styles.metaRow}>
                  <View style={styles.metaItem}>
                    <Text style={styles.metaLabel} numberOfLines={1}>
                      {isZh ? '数据库大小' : 'Database Size'}
                    </Text>
                    <Text style={styles.metaValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78}>
                      {formatSnapshotSize(currentMeta.sizeBytes)}
                    </Text>
                  </View>
                  <View style={styles.metaItem}>
                    <Text style={styles.metaLabel} numberOfLines={1}>
                      {isZh ? '计划' : 'Programs'}
                    </Text>
                    <Text style={styles.metaValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78}>
                      {currentMeta.programCount}
                    </Text>
                  </View>
                  <View style={styles.metaItem}>
                    <Text style={styles.metaLabel} numberOfLines={1}>
                      {isZh ? '训练记录' : 'Workouts'}
                    </Text>
                    <Text style={styles.metaValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78}>
                      {currentMeta.workoutSessionCount}
                    </Text>
                  </View>
                </View>
                {currentMeta.programCount === 0 &&
                currentMeta.workoutSessionCount === 0 ? (
                  <Text style={styles.emptyNotice}>
                    {isZh ? '暂无计划和训练记录' : 'No programs or workouts'}
                  </Text>
                ) : null}
              </View>
            ) : (
              <Text style={styles.emptyText}>
                {isZh ? '未找到本地数据库。' : 'Local database not found.'}
              </Text>
            )}
          </Card>

          <SectionHeader
            title={isZh ? '已保存的本地备份' : 'Saved Local Backups'}
            subtitle={
              isZh
                ? '在云端恢复或文件导入前自动创建的本地快照。'
                : 'Local snapshots saved automatically before cloud restores or file imports.'
            }
          />

          {loading ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator color={theme.primary} />
            </View>
          ) : backups.length === 0 ? (
            <Card variant="elevated" style={styles.card}>
              <Text style={styles.emptyText}>
                {isZh
                  ? '未找到本地备份。云端恢复或文件导入前会自动创建备份。'
                  : 'No local backups found. A snapshot is created automatically before cloud restores or file imports.'}
              </Text>
            </Card>
          ) : (
            backups.map((item) => (
              <View key={item.key}>{renderBackupItem({ item })}</View>
            ))
          )}

          {message ? <Text style={styles.successText}>{message}</Text> : null}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          <View style={[styles.buttonWrapper, isWideLayout && styles.buttonWrapperWide]}>
            <Button
              title={isZh ? '刷新' : 'Refresh'}
              onPress={loadData}
              variant="secondary"
              size="md"
              loading={loading}
              fullWidth
            />
          </View>
        </View>
      </ScrollView>
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: 'transparent',
    },
    topNav: {
      paddingBottom: spacing.sm,
      backgroundColor: theme.background,
    },
    topNavInner: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    backButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      paddingRight: spacing.sm,
    },
    backButtonText: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '600',
    },
    topNavTitle: {
      ...typography.headline,
      flex: 1,
      color: theme.textPrimary,
      textAlign: 'center',
    },
    topNavSpacer: {
      minWidth: 44,
      height: 44,
    },
    content: {
      paddingVertical: spacing.lg,
      paddingBottom: spacing.dockBottomInset,
    },
    innerContent: {
      gap: spacing.md,
    },
    contentWide: {
      maxWidth: 860,
      width: '100%',
      alignSelf: 'center',
    },
    loadingContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xxl,
    },
    loadingText: {
      ...typography.subhead,
      color: theme.textSecondary,
    },
    hero: {
      paddingBottom: spacing.sm,
    },
    eyebrow: {
      ...typography.overline,
      color: theme.textSecondary,
      marginBottom: spacing.xs,
    },
    subtitle: {
      ...typography.body,
      color: theme.textSecondary,
      marginTop: spacing.xs,
      lineHeight: 22,
    },
    card: {
      marginBottom: spacing.sm,
      gap: spacing.md,
    },
    metaRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    metaContent: {
      gap: spacing.sm,
    },
    metaItem: {
      gap: spacing.xs,
      flex: 1,
      minWidth: 0,
    },
    metaLabel: {
      ...typography.overline,
      color: theme.textTertiary,
    },
    metaValue: {
      ...typography.headline,
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    backupCard: {
      marginBottom: spacing.sm,
      gap: spacing.md,
    },
    backupRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    backupInfo: {
      flex: 1,
      gap: spacing.xs,
    },
    backupDate: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    backupSize: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    backupDetail: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    emptyNotice: {
      ...typography.footnote,
      color: theme.textTertiary,
    },
    emptyText: {
      ...typography.body,
      color: theme.textSecondary,
      lineHeight: 22,
    },
    successText: {
      ...typography.footnote,
      color: theme.success,
      textAlign: 'center',
      marginTop: spacing.sm,
    },
    errorText: {
      ...typography.footnote,
      color: theme.danger,
      textAlign: 'center',
      marginTop: spacing.sm,
    },
    buttonWrapper: {
      marginTop: spacing.md,
    },
    buttonWrapperWide: {
      maxWidth: 480,
      width: '100%',
    },
  });
