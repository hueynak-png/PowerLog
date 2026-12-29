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
  getBackupMeta,
  getCurrentDbMeta,
  listBackupKeys,
  restoreFromBackup,
  type DatabaseSnapshotMeta,
} from '@/src/services/backupRecoveryService';
import {
  isWorkoutInProgressForRestore,
  resetClientRuntimeAfterRestore,
} from '@/src/services/restoreRuntimeService';
import { formatSnapshotSize } from '@/src/services/snapshotBackupService';
import { spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

type BackupMeta = DatabaseSnapshotMeta & { createdAt: string };

export function BackupRecoveryScreen() {
  const { t } = useTranslation();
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
        err instanceof Error ? err.message : '加载备份数据失败。',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRestore = useCallback(
    async (backupKey: string) => {
      const confirmMessage = isWorkoutInProgressForRestore()
        ? '当前有进行中的训练，恢复将中止该训练并用所选备份替换全部当前数据，确定继续吗？'
        : '这会用所选备份替换当前数据，确定继续吗？';

      const doRestore = async () => {
        setRestoringKey(backupKey);
        setError(null);
        setMessage(null);
        try {
          const result = await restoreFromBackup(backupKey);
          await resetClientRuntimeAfterRestore({ reloadWeb: true });
          setMessage(
            `备份已恢复（ID：${result.preRestoreBackupId}）。请重新加载应用以查看恢复的数据。`,
          );
          await loadData();
        } catch (err) {
          setError(
            err instanceof Error ? err.message : '恢复备份失败。',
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
        '恢复备份',
        confirmMessage,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '恢复',
            style: 'destructive',
            onPress: doRestore,
          },
        ],
      );
    },
    [loadData],
  );

  const formatDate = (iso: string): string => {
    try {
      return new Intl.DateTimeFormat(undefined, {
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
            <Text style={styles.backupDetail}>计划：{meta.programCount}</Text>
            <Text style={styles.backupDetail}>训练记录：{meta.workoutSessionCount}</Text>
            {meta.programCount === 0 && meta.workoutSessionCount === 0 ? (
              <Text style={styles.emptyNotice}>暂无计划和训练记录</Text>
            ) : null}
          </View>
          <Button
            title="恢复"
            onPress={() => handleRestore(key)}
            variant="danger"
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
          accessibilityLabel={from === 'home' ? '返回今日' : '返回设置'}
          onPress={handleBack}
          style={styles.backButton}
        >
          <Text style={styles.backButtonText}>‹ 返回</Text>
        </Pressable>
        <Text style={styles.topNavTitle} numberOfLines={1}>
          本地备份恢复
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
            <Text style={styles.eyebrow}>数据管理</Text>
            <Text style={styles.subtitle}>
              直接在应用内查看和恢复保存的数据库快照，无需使用开发者工具。
            </Text>
          </View>

          <SectionHeader
            title="当前数据库"
            subtitle="此设备上正在使用的数据库。"
          />
          <Card variant="outlined" style={styles.card}>
            {loading && !currentMeta ? (
              <ActivityIndicator color={theme.primary} />
            ) : currentMeta ? (
              <View style={styles.metaContent}>
                <View style={styles.metaRow}>
                  <View style={styles.metaItem}>
                    <Text style={styles.metaLabel} numberOfLines={1}>数据库大小</Text>
                    <Text style={styles.metaValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78}>
                      {formatSnapshotSize(currentMeta.sizeBytes)}
                    </Text>
                  </View>
                  <View style={styles.metaItem}>
                    <Text style={styles.metaLabel} numberOfLines={1}>计划</Text>
                    <Text style={styles.metaValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78}>
                      {currentMeta.programCount}
                    </Text>
                  </View>
                  <View style={styles.metaItem}>
                    <Text style={styles.metaLabel} numberOfLines={1}>训练记录</Text>
                    <Text style={styles.metaValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78}>
                      {currentMeta.workoutSessionCount}
                    </Text>
                  </View>
                </View>
                {currentMeta.programCount === 0 &&
                currentMeta.workoutSessionCount === 0 ? (
                  <Text style={styles.emptyNotice}>暂无计划和训练记录</Text>
                ) : null}
              </View>
            ) : (
              <Text style={styles.emptyText}>未找到本地数据库。</Text>
            )}
          </Card>

          <SectionHeader
            title="已保存的本地备份"
            subtitle="在云端恢复或文件导入前自动创建的本地快照。"
          />

          {loading ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator color={theme.primary} />
            </View>
          ) : backups.length === 0 ? (
            <Card variant="elevated" style={styles.card}>
              <Text style={styles.emptyText}>
                未找到本地备份。云端恢复或文件导入前会自动创建备份。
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
              title="刷新"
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
    },
    backupSize: {
      ...typography.footnote,
      color: theme.textSecondary,
    },
    backupDetail: {
      ...typography.footnote,
      color: theme.textSecondary,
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
