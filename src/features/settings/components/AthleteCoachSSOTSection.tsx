import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { Button, Card, GeminiSparkle, SectionHeader, TextField } from '@/src/components/ui';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  getAthleteCoachProfile,
  resetAthleteCoachProfile,
  saveAthleteCoachProfile,
  type AthleteCoachProfile,
} from '@/src/services/athleteCoachContextService';
import { importPersonalConfigAndHistory } from '@/src/services/personalMigrationService';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

interface AthleteCoachSSOTSectionProps {
  db: PowerLogDatabase | null;
  onMigrated?: () => Promise<void> | void;
}

type ProfileTextFieldKey =
  | 'phaseAndGoal'
  | 'injuryStatus'
  | 'blacklistExercises'
  | 'whitelistExercises'
  | 'rpeDeloadRules';

const PROFILE_FIELDS: ReadonlyArray<{ key: ProfileTextFieldKey; label: string }> = [
  { key: 'phaseAndGoal', label: '阶段与周期目标' },
  { key: 'injuryStatus', label: '下背伤病状态与分级准则' },
  { key: 'blacklistExercises', label: '严格禁用动作（黑名单）' },
  { key: 'whitelistExercises', label: '允许替代动作（白名单）' },
  { key: 'rpeDeloadRules', label: 'RPE 锚点与反应式减载规则' },
];

function snippet(value: string, maxLength: number): string {
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) return '未填写';
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}…` : normalized;
}

export default function AthleteCoachSSOTSection({ db, onMigrated }: AthleteCoachSSOTSectionProps) {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [profile, setProfile] = useState<AthleteCoachProfile>(() => getAthleteCoachProfile());
  const [expanded, setExpanded] = useState<boolean>(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [importing, setImporting] = useState<boolean>(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  useEffect(() => {
    setProfile(getAthleteCoachProfile());
  }, []);

  const blacklistCount = useMemo(
    () =>
      profile.blacklistExercises
        .split(/[、,，\n]+/)
        .map((item) => item.trim())
        .filter(Boolean).length,
    [profile.blacklistExercises],
  );

  const injurySnippet = useMemo(() => snippet(profile.injuryStatus, 64), [profile.injuryStatus]);
  const rpeSnippet = useMemo(() => snippet(profile.rpeDeloadRules, 56), [profile.rpeDeloadRules]);

  const handleFieldChange = (key: ProfileTextFieldKey, value: string): void => {
    setProfile((prev) => ({ ...prev, [key]: value }));
    setSavedMessage(null);
  };

  const handleToggleEnabled = (nextEnabled: boolean): void => {
    const saved = saveAthleteCoachProfile({ ...profile, enabled: nextEnabled });
    setProfile(saved);
    setSavedMessage(nextEnabled ? '已启用：教练档案将自动注入每次生成' : '已暂停注入（档案内容仍保留）');
  };

  const handleSave = (): void => {
    const saved = saveAthleteCoachProfile(profile);
    setProfile(saved);
    setSavedMessage('SSOT 档案已保存，后续排课与周报立即生效');
  };

  const handleReset = (): void => {
    const reset = resetAthleteCoachProfile();
    setProfile(reset);
    setSavedMessage('已恢复 Config.csv 默认档案');
  };

  const handleImport = async (): Promise<void> => {
    if (!db || importing) return;
    setImporting(true);
    setImportMessage(null);
    setImportError(null);
    try {
      const result = await importPersonalConfigAndHistory(db);
      const parts = [
        '已激活 V2 周期（W20–W23）',
        result.sessionsImported > 0
          ? `补录 ${result.sessionsImported} 次 W19 训练记录`
          : 'W19 记录已存在（无重复写入）',
        result.maxesAdded > 0 ? `写入 ${result.maxesAdded} 项三大项 1RM` : '',
        result.bodyweightAdded ? '写入体重 90kg' : '',
      ].filter(Boolean);
      setImportMessage(`导入完成：${parts.join('，')}。`);
      setProfile(getAthleteCoachProfile());
      await onMigrated?.();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '导入失败，请稍后重试');
    } finally {
      setImporting(false);
    }
  };

  return (
    <View style={styles.container}>
      <SectionHeader
        title="AI 教练档案与伤病红线"
        subtitle="每次排课、周报与训后分析自动注入（唯一事实来源 SSOT）"
      />
      <Card variant="glass">
        <View style={styles.cardContent}>
          <View style={styles.headerRow}>
            <View style={styles.headerTitleRow}>
              <GeminiSparkle size={16} />
              <Text style={styles.headerTitle}>自动注入伤病黑名单与 RPE 减载铁律</Text>
            </View>
            <Switch
              value={profile.enabled}
              onValueChange={handleToggleEnabled}
              trackColor={{ false: colors.disabledBorder, true: colors.primaryBorder }}
              thumbColor={profile.enabled ? colors.primary : colors.surfaceMuted}
              ios_backgroundColor={colors.disabledBorder}
              accessibilityLabel="启用 AI 教练档案自动注入"
            />
          </View>

          {expanded ? (
            <View style={styles.fields}>
              {PROFILE_FIELDS.map((field) => (
                <TextField
                  key={field.key}
                  label={field.label}
                  value={profile[field.key]}
                  onChangeText={(text: string) => handleFieldChange(field.key, text)}
                  multiline
                />
              ))}
              <View style={styles.actions}>
                <Button title="保存 SSOT 档案" onPress={handleSave} variant="primary" size="md" />
                <Button title="恢复 Config.csv 默认" onPress={handleReset} variant="ghost" size="sm" />
              </View>
            </View>
          ) : (
            <View style={styles.summary}>
              <Text style={styles.summaryText}>• 伤病红线：{injurySnippet}</Text>
              <Text style={styles.summaryText}>
                • 禁用黑名单：{blacklistCount} 项（排课与建议中 100% 拦截）
              </Text>
              <Text style={styles.summaryText}>• RPE 锚点：{rpeSnippet}</Text>
            </View>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanded ? '收起 SSOT 档案编辑' : '展开编辑 SSOT 档案'}
            onPress={() => setExpanded((prev) => !prev)}
            style={({ pressed }) => [styles.toggle, pressed && styles.togglePressed]}
          >
            <Text style={styles.toggleText}>{expanded ? '收起 ▴' : '展开编辑 SSOT 档案 ▾'}</Text>
          </Pressable>

          {savedMessage ? <Text style={styles.successMessage}>{savedMessage}</Text> : null}
        </View>
      </Card>

      <SectionHeader
        title="原表格迁移与初始接管"
        subtitle="一键导入 Config 档案、V2 周期（W20–W23）与 W19 已完训记录"
      />
      <Card variant="outlined">
        <View style={styles.cardContent}>
          <Text style={styles.description}>
            幂等导入（重复点击不会产生重复记录）：写入体重 90kg、三大项参考 1RM（185/140/240）、激活 V2
            减脂保强度三日周期（从 W20 减载磨合开始）并补录 W19 三次收官训练。
          </Text>
          <Button
            title="一键导入 Config + V2 周期 + W19 记录"
            onPress={handleImport}
            loading={importing}
            disabled={!db || importing}
            variant="primary"
            size="md"
            fullWidth
          />
          {importMessage ? <Text style={styles.successMessage}>{importMessage}</Text> : null}
          {importError ? <Text style={styles.errorMessage}>{importError}</Text> : null}
        </View>
      </Card>
    </View>
  );
}

function createStyles(colors: ColorPalette) {
  return StyleSheet.create({
    container: {
      gap: spacing.sm,
      marginBottom: spacing.lg,
    },
    cardContent: {
      gap: spacing.sm,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    headerTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 1,
    },
    headerTitle: {
      ...typography.body,
      flexShrink: 1,
      fontWeight: '600',
      color: colors.textPrimary,
    },
    summary: {
      gap: spacing.xs,
    },
    summaryText: {
      ...typography.caption,
      color: colors.textSecondary,
    },
    toggle: {
      minHeight: 40,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSecondary,
    },
    togglePressed: {
      backgroundColor: colors.surfacePressed,
    },
    toggleText: {
      ...typography.caption,
      fontWeight: '600',
      color: colors.primary,
    },
    fields: {
      gap: spacing.sm,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
    },
    description: {
      ...typography.caption,
      color: colors.textSecondary,
      lineHeight: 20,
    },
    successMessage: {
      ...typography.caption,
      fontWeight: '600',
      color: colors.success,
    },
    errorMessage: {
      ...typography.caption,
      fontWeight: '600',
      color: colors.danger,
    },
  });
}
