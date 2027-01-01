import { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Switch, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button, GeminiSparkle, TextField } from '@/src/components/ui';
import type { PowerLogDatabase } from '@/src/db/types';
import { confirmAction } from '@/src/lib/alert';
import {
  getAthleteCoachProfile,
  hydrateAthleteCoachProfile,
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

const getProfileFields = (isZh: boolean): ReadonlyArray<{
  key: ProfileTextFieldKey;
  label: string;
  placeholder: string;
}> => [
  {
    key: 'phaseAndGoal',
    label: isZh ? '阶段与周期目标' : 'Phase & Cycle Goal',
    placeholder: isZh
      ? '例如：体重 75 kg，增肌期，每周练 4 天…'
      : 'e.g. 75 kg bodyweight, hypertrophy block, 4 days/week…',
  },
  {
    key: 'injuryStatus',
    label: isZh ? '伤病限制与保护规则' : 'Injury Limits & Protection Rules',
    placeholder: isZh
      ? '例如：无伤病，或左肩推举时不适需控制幅度…'
      : 'e.g. No injuries, or control overhead pressing ROM for left shoulder…',
  },
  {
    key: 'blacklistExercises',
    label: isZh ? '严格禁用动作（黑名单）' : 'Restricted Exercises (Blacklist)',
    placeholder: isZh
      ? '例如：颈后推举、深蹲架半程蹲…'
      : 'e.g. Behind-the-neck press, half rack squats…',
  },
  {
    key: 'whitelistExercises',
    label: isZh ? '允许替代动作（白名单）' : 'Approved Alternatives (Whitelist)',
    placeholder: isZh
      ? '例如：哑铃上斜卧推、胸托划船…'
      : 'e.g. Incline dumbbell press, chest-supported row…',
  },
  {
    key: 'rpeDeloadRules',
    label: isZh ? 'RPE 锚点与反应式减载规则' : 'RPE Anchors & Reactive Deload Rules',
    placeholder: isZh
      ? '例如：主项控制在 RPE 7–8，连续疲劳时减载…'
      : 'e.g. Cap main lifts at RPE 7–8, deload on consecutive fatigue…',
  },
];

export default function AthleteCoachSSOTSection({
  db,
  part = 'all',
  onMigrated,
}: AthleteCoachSSOTSectionProps) {
  const { i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const authRole = useAuthStore((state) => state.role);
  const isOwner = Platform.OS !== 'web' || authRole === 'owner';
  const showSsot = part === 'all' || part === 'ssot';
  const showMigration = (part === 'all' || part === 'migration') && isOwner;
  const profileFields = useMemo(() => getProfileFields(isZh), [isZh]);

  const [profile, setProfile] = useState<AthleteCoachProfile>(() => getAthleteCoachProfile());
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [importing, setImporting] = useState<boolean>(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  useEffect(() => {
    if (!db) {
      setProfile(getAthleteCoachProfile());
      return;
    }
    let active = true;
    void hydrateAthleteCoachProfile(db).then((hydrated) => {
      if (active) setProfile(hydrated);
    });
    return () => {
      active = false;
    };
  }, [db]);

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
    saveAthleteCoachProfile({ ...persisted, enabled: nextEnabled }, db);
    setProfile((prev) => ({ ...prev, enabled: nextEnabled }));
    setSavedMessage(
      nextEnabled
        ? isZh
          ? '已启用：教练档案将自动应用到每次生成'
          : 'Enabled: coach profile will apply to AI generation'
        : isZh
          ? '已暂停应用（档案内容仍保留）'
          : 'Paused (your saved rules are kept)',
    );
  };

  const handleSave = (): void => {
    const saved = saveAthleteCoachProfile(profile, db);
    setProfile(saved);
    setSavedMessage(
      isZh
        ? '教练档案已保存，后续排课与周报立即生效'
        : 'Coach profile saved — applies immediately to future programs & reviews',
    );
  };

  const handleReset = (): void => {
    confirmAction(
      isZh ? '恢复默认教练档案' : 'Reset Coach Profile',
      isZh
        ? '确定将伤病红线、黑名单、白名单与减载规则重置为默认空配置吗？'
        : 'Reset injury guardrails, blacklist, whitelist, and deload rules to empty defaults?',
      () => {
        const reset = resetAthleteCoachProfile(db);
        setProfile(reset);
        setSavedMessage(isZh ? '已恢复默认教练档案' : 'Coach profile reset to defaults');
      },
    );
  };

  const runImport = async (): Promise<void> => {
    if (!db || importing) return;
    setImporting(true);
    setImportMessage(null);
    setImportError(null);
    try {
      const result = await importPersonalConfigAndHistory(db);
      const parts = [
        isZh ? '已激活初始训练周期' : 'Activated starter training cycle',
        result.sessionsImported > 0
          ? isZh
            ? `补录 ${result.sessionsImported} 次历史训练记录`
            : `Imported ${result.sessionsImported} starter sessions`
          : isZh
            ? '历史训练记录已存在（无重复写入）'
            : 'Starter sessions already present (no duplicates)',
        result.maxesAdded > 0
          ? isZh
            ? `写入 ${result.maxesAdded} 项三大项参考 1RM`
            : `Added ${result.maxesAdded} Big-3 reference 1RMs`
          : '',
        result.bodyweightAdded
          ? isZh
            ? '写入初始体重记录'
            : 'Added starter bodyweight entry'
          : '',
      ].filter(Boolean);
      setImportMessage(
        isZh ? `导入完成：${parts.join('，')}。` : `Import complete: ${parts.join(', ')}.`,
      );
      setProfile(getAthleteCoachProfile());
      await onMigrated?.();
    } catch (error) {
      setImportError(
        error instanceof Error
          ? error.message
          : isZh
            ? '导入失败，请稍后重试'
            : 'Import failed, please try again',
      );
    } finally {
      setImporting(false);
    }
  };

  const handleImport = (): void => {
    if (!db || importing) return;
    confirmAction(
      isZh ? '确认导入历史数据' : 'Confirm Legacy Data Import',
      isZh
        ? '该操作会写入初始体重、三大项参考 1RM 并激活预设训练周期，可能覆盖当前已有的基准数值。确定继续吗？'
        : 'This will write starter bodyweight, Big-3 reference 1RMs, and activate the starter cycle, which may overwrite current baselines. Continue?',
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
          title={isZh ? 'AI 教练档案与伤病红线' : 'AI Coach Profile & Guardrails'}
          summary={
            isZh
              ? `禁用黑名单 ${blacklistCount} 项 · RPE 锚点与减载规则`
              : `${blacklistCount} restricted exercises · RPE & deload rules`
          }
          badge={profile.enabled ? (isZh ? '已启用' : 'Enabled') : (isZh ? '已暂停' : 'Paused')}
          badgeTone={profile.enabled ? 'success' : 'default'}
        >
          <View style={styles.headerRow}>
            <View style={styles.headerTitleRow}>
              <GeminiSparkle size={16} />
              <Text style={styles.headerTitle}>
                {isZh
                  ? 'AI 排课与周报自动遵循以下伤病红线与减载规则'
                  : 'AI programming and weekly reviews automatically follow these guardrails'}
              </Text>
            </View>
            <Switch
              value={profile.enabled}
              onValueChange={handleToggleEnabled}
              trackColor={{ false: colors.disabledBorder, true: colors.primaryBorder }}
              thumbColor={profile.enabled ? colors.primary : colors.surfaceMuted}
              ios_backgroundColor={colors.disabledBorder}
              accessibilityLabel={isZh ? '启用 AI 教练档案保护规则' : 'Enable AI coach guardrails'}
            />
          </View>

          <View style={styles.fields}>
            {profileFields.map((field) => (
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
            <Button
              title={isZh ? '保存教练档案' : 'Save Profile'}
              onPress={handleSave}
              variant="primary"
              size="md"
            />
            <Button
              title={isZh ? '恢复默认档案' : 'Reset to Defaults'}
              onPress={handleReset}
              variant="ghost"
              size="sm"
            />
          </View>

          {savedMessage ? <Text style={styles.successMessage}>{savedMessage}</Text> : null}
        </CollapsibleSettingsCard>
      ) : null}

      {showMigration ? (
        <CollapsibleSettingsCard
          title={isZh ? '历史数据导入' : 'Legacy Data Import'}
          summary={
            isZh ? '导入历史训练档案与初始周期' : 'Import starter athlete profile and cycle'
          }
          badge={isZh ? '可重复导入' : 'Safe to Re-run'}
          badgeTone="default"
        >
          <Text style={styles.description}>
            {isZh
              ? '可安全重复导入（不会产生重复记录）：写入初始体重、三大项参考 1RM，激活预设训练周期并补录近期过渡训练记录。'
              : 'Safe to run multiple times without creating duplicates: sets starter bodyweight and Big-3 reference 1RMs, activates the starter training cycle, and imports recent transition sessions.'}
          </Text>
          <Button
            title={
              isZh ? '导入历史训练档案与初始周期' : 'Import starter athlete profile and cycle'
            }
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
