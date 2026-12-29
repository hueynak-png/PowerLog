import { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Switch, Text, View } from 'react-native';

import { Button, GeminiSparkle, TextField } from '@/src/components/ui';
import type { PowerLogDatabase } from '@/src/db/types';
import { confirmAction } from '@/src/lib/alert';
import {
  getAthleteCoachProfile,
  resetAthleteCoachProfile,
  saveAthleteCoachProfile,
  type AthleteCoachProfile,
} from '@/src/services/athleteCoachContextService';
import { importPersonalConfigAndHistory } from '@/src/services/personalMigrationService';
import { useAuthStore } from '@/src/stores/useAuthStore';
import { spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';
import { CollapsibleSettingsCard } from './CollapsibleSettingsCard';

interface AthleteCoachSSOTSectionProps {
  db: PowerLogDatabase | null;
  part?: 'all' | 'ssot' | 'migration';
  onMigrated?: () => Promise<void> | void;
}

type ProfileTextFieldKey =
  | 'phaseAndGoal'
  | 'injuryStatus'
  | 'blacklistExercises'
  | 'whitelistExercises'
  | 'rpeDeloadRules';

const PROFILE_FIELDS: ReadonlyArray<{
  key: ProfileTextFieldKey;
  label: string;
  placeholder: string;
}> = [
  {
    key: 'phaseAndGoal',
    label: '阶段与周期目标',
    placeholder: '例如：体重 75 kg，增肌期，每周练 4 天…',
  },
  {
    key: 'injuryStatus',
    label: '下背伤病状态与分级准则',
    placeholder: '例如：无伤病，或左肩推举时不适需控制幅度…',
  },
  {
    key: 'blacklistExercises',
    label: '严格禁用动作（黑名单）',
    placeholder: '例如：颈后推举、深蹲架半程蹲…',
  },
  {
    key: 'whitelistExercises',
    label: '允许替代动作（白名单）',
    placeholder: '例如：哑铃上斜卧推、胸托划船…',
  },
  {
    key: 'rpeDeloadRules',
    label: 'RPE 锚点与反应式减载规则',
    placeholder: '例如：主项控制在 RPE 7–8，连续疲劳时减载…',
  },
];

export default function AthleteCoachSSOTSection({
  db,
  part = 'all',
  onMigrated,
}: AthleteCoachSSOTSectionProps) {
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const authRole = useAuthStore((state) => state.role);
  const isOwner = Platform.OS !== 'web' || authRole === 'owner';
  const showSsot = part === 'all' || part === 'ssot';
  const showMigration = (part === 'all' || part === 'migration') && isOwner;

  const [profile, setProfile] = useState<AthleteCoachProfile>(() => getAthleteCoachProfile());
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

  const handleFieldChange = (key: ProfileTextFieldKey, value: string): void => {
    setProfile((prev) => ({ ...prev, [key]: value }));
    setSavedMessage(null);
  };

  const handleToggleEnabled = (nextEnabled: boolean): void => {
    const persisted = getAthleteCoachProfile();
    saveAthleteCoachProfile({ ...persisted, enabled: nextEnabled });
    setProfile((prev) => ({ ...prev, enabled: nextEnabled }));
    setSavedMessage(nextEnabled ? '已启用：教练档案将自动注入每次生成' : '已暂停注入（档案内容仍保留）');
  };

  const handleSave = (): void => {
    const saved = saveAthleteCoachProfile(profile);
    setProfile(saved);
    setSavedMessage('教练档案已保存，后续排课与周报立即生效');
  };

  const handleReset = (): void => {
    confirmAction('恢复默认教练档案', '确定将伤病红线、黑名单、白名单与减载规则重置为默认空配置吗？', () => {
      const reset = resetAthleteCoachProfile();
      setProfile(reset);
      setSavedMessage('已恢复默认教练档案');
    });
  };

  const runImport = async (): Promise<void> => {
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

  const handleImport = (): void => {
    if (!db || importing) return;
    confirmAction(
      '确认导入个人配置与历史',
      '该操作会写入体重 90kg、三大项参考 1RM（185/140/240）并激活 V2 周期，可能覆盖当前已有的基准数值。确定继续吗？',
      () => {
        void runImport();
      },
    );
  };

  if (!showSsot && !showMigration) {
    return null;
  }

  return (
    <View style={{ gap: spacing.sm }}>
      {showSsot ? (
        <CollapsibleSettingsCard
          title="AI 教练档案与伤病红线"
          summary={`禁用黑名单 ${blacklistCount} 项 · RPE 锚点与减载规则`}
          badge={profile.enabled ? '已启用' : '已暂停'}
          badgeTone={profile.enabled ? 'success' : 'default'}
        >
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

          <View style={styles.fields}>
            {PROFILE_FIELDS.map((field) => (
              <TextField
                key={field.key}
                label={field.label}
                placeholder={field.placeholder}
                value={profile[field.key]}
                onChangeText={(text: string) => handleFieldChange(field.key, text)}
                multiline
              />
            ))}
          </View>

          <View style={styles.actions}>
            <Button title="保存教练档案" onPress={handleSave} variant="primary" size="md" />
            <Button title="恢复默认档案" onPress={handleReset} variant="ghost" size="sm" />
          </View>

          {savedMessage ? <Text style={styles.successMessage}>{savedMessage}</Text> : null}
        </CollapsibleSettingsCard>
      ) : null}

      {showMigration ? (
        <CollapsibleSettingsCard
          title="原表格迁移与初始接管"
          summary="导入档案、V2 周期与 W19 记录"
          badge="可重复导入"
          badgeTone="default"
        >
          <Text style={styles.description}>
            可安全重复导入（不会产生重复记录）：写入体重 90kg、三大项参考 1RM（185/140/240）、激活 V2 减脂保强度三日周期（从 W20 减载磨合开始）并补录 W19 三次收官训练。
          </Text>
          <Button
            title="一键导入档案、V2 周期与 W19 记录"
            onPress={handleImport}
            loading={importing}
            disabled={!db || importing}
            variant="primary"
            size="md"
            fullWidth
          />
          {importMessage ? <Text style={styles.successMessage}>{importMessage}</Text> : null}
          {importError ? <Text style={styles.errorMessage}>{importError}</Text> : null}
        </CollapsibleSettingsCard>
      ) : null}
    </View>
  );
}

function createStyles(colors: ColorPalette) {
  return StyleSheet.create({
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
