import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/src/components/ui/Button';
import { SegmentedSlider, type SegmentedOption } from '@/src/components/ui/MotionPrimitives';
import { getAppVersion, releaseNotes } from '@/src/services/versionService';
import {
  hasPwaUpdateAvailable,
  reloadForPwaUpdate,
  subscribeToPwaUpdates,
} from '@/src/services/pwaUpdateService';
import { useThemeStore, type ThemeMode } from '@/src/stores/useThemeStore';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';
import { CollapsibleSettingsCard } from './CollapsibleSettingsCard';

type AppLanguage = 'zh-CN' | 'en';

const getThemeOptions = (isZh: boolean): Array<SegmentedOption<ThemeMode>> => [
  { value: 'system', label: isZh ? '跟随系统' : 'System' },
  { value: 'light', label: isZh ? '浅色' : 'Light' },
  { value: 'dark', label: isZh ? '深色' : 'Dark' },
];

const LANGUAGE_OPTIONS: Array<SegmentedOption<AppLanguage>> = [
  { value: 'zh-CN', label: '中文' },
  { value: 'en', label: 'English' },
];

type NormalizedReleaseNote = {
  id: string;
  title?: string;
  date?: string;
  lines: string[];
};

function toStringLines(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item).trim())
      .filter((item) => item.length > 0);
  }

  if (typeof value === 'string') {
    return value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  return [];
}

function normalizeReleaseNotes(input: unknown): NormalizedReleaseNote[] {
  const entries = Array.isArray(input) ? input : input == null ? [] : [input];

  return entries.flatMap((entry, index) => {
    if (typeof entry === 'string') {
      const lines = toStringLines(entry);
      return lines.length > 0 ? [{ id: `release-${index}`, lines }] : [];
    }

    if (!entry || typeof entry !== 'object') {
      return [];
    }

    const record = entry as Record<string, unknown>;
    const version = typeof record.version === 'string' ? record.version : undefined;
    const title =
      typeof record.title === 'string'
        ? record.title
        : version
          ? `v${version}`
          : undefined;
    const date = typeof record.date === 'string' ? record.date : undefined;

    const lines = [
      ...toStringLines(record.changes),
      ...toStringLines(record.notes),
      ...toStringLines(record.items),
      ...toStringLines(record.highlights),
      ...toStringLines(record.description),
      ...toStringLines(record.body),
    ];

    if (!title && !date && lines.length === 0) {
      return [];
    }

    return [{ id: `release-${index}`, title, date, lines }];
  });
}

export function AppearanceSection() {
  const { i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');
  const activeLanguage: AppLanguage = isZh ? 'zh-CN' : 'en';
  const mode = useThemeStore((state) => state.mode);
  const setMode = useThemeStore((state) => state.setMode);
  const theme = useThemeColors();
  const themeOptions = useMemo(() => getThemeOptions(isZh), [isZh]);
  const currentLabel =
    themeOptions.find((option) => option.value === mode)?.label ??
    (isZh ? '跟随系统' : 'System');
  const languageBadge = isZh ? '中文' : 'EN';

  return (
    <CollapsibleSettingsCard
      title={isZh ? '外观与语言' : 'Appearance & Language'}
      summary={
        isZh
          ? '浅色、深色、跟随系统与界面语言'
          : 'Theme mode and interface language'
      }
      badge={`${currentLabel} · ${languageBadge}`}
      badgeTone="primary"
    >
      <View style={styles.controlBlock}>
        <Text style={[styles.controlLabel, { color: theme.textSecondary }]}>
          {isZh ? '外观主题' : 'Theme'}
        </Text>
        <SegmentedSlider
          testID="theme-mode"
          options={themeOptions}
          value={mode}
          onChange={setMode}
        />
      </View>

      <View style={styles.controlBlock}>
        <Text style={[styles.controlLabel, { color: theme.textSecondary }]}>
          {isZh ? '界面语言' : 'Language'}
        </Text>
        <SegmentedSlider
          testID="language-mode"
          options={LANGUAGE_OPTIONS}
          value={activeLanguage}
          onChange={(nextLanguage) => {
            void i18n?.changeLanguage?.(nextLanguage);
          }}
        />
      </View>
    </CollapsibleSettingsCard>
  );
}

export function AboutAndVersionSection() {
  const { t, i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');
  const theme = useThemeColors();
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(() =>
    hasPwaUpdateAvailable(),
  );

  const version = getAppVersion();
  const normalizedNotes = useMemo(
    () => normalizeReleaseNotes(releaseNotes),
    [],
  );
  const visibleNotes = normalizedNotes.slice(0, 3);

  useEffect(() => {
    const syncAvailability = (available?: boolean) => {
      setUpdateAvailable(
        typeof available === 'boolean' ? available : hasPwaUpdateAvailable(),
      );
    };

    syncAvailability();

    return subscribeToPwaUpdates(syncAvailability);
  }, []);

  const handleReloadForUpdate = () => {
    void reloadForPwaUpdate();
  };

  return (
    <CollapsibleSettingsCard
      title={t('settings.appVersion')}
      summary={
        updateAvailable
          ? isZh
            ? '发现新版本，展开即可刷新更新'
            : 'New version available — expand to refresh'
          : isZh
            ? '更新说明与 MoveKit 版权声明'
            : 'Release notes & MoveKit attribution'
      }
      badge={
        updateAvailable
          ? isZh
            ? `v${version} · 可更新`
            : `v${version} · Update available`
          : `v${version}`
      }
      badgeTone={updateAvailable ? 'primary' : 'default'}
    >
      {updateAvailable ? (
        <Button
          title={isZh ? '立即刷新更新至最新版' : 'Refresh to Update'}
          size="md"
          variant="primary"
          fullWidth
          onPress={handleReloadForUpdate}
        />
      ) : null}

      {visibleNotes.length > 0 ? (
        <View style={styles.notesList}>
          {visibleNotes.map((note) => (
            <View
              key={note.id}
              style={[
                styles.noteItem,
                { borderColor: theme.border },
              ]}
            >
              {note.title || note.date ? (
                <View style={styles.noteHeader}>
                  {note.title ? (
                    <Text
                      style={[styles.noteTitle, { color: theme.textPrimary }]}
                    >
                      {note.title}
                    </Text>
                  ) : null}
                  {note.date ? (
                    <Text
                      style={[
                        styles.noteDate,
                        { color: theme.textSecondary },
                      ]}
                    >
                      {note.date}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {note.lines.map((line, index) => (
                <Text
                  key={`${note.id}-line-${index}`}
                  style={[
                    styles.noteLine,
                    { color: theme.textSecondary },
                  ]}
                >
                  • {line}
                </Text>
              ))}
            </View>
          ))}
        </View>
      ) : null}

      <View
        style={[styles.divider, { backgroundColor: theme.divider }]}
      />

      <Text
        style={[styles.attribution, { color: theme.textSecondary }]}
      >
        {isZh
          ? '动作元数据由 MoveKit (CC BY 4.0) 提供，3D 动作动画预览仅用于个人训练评估。'
          : 'Exercise metadata provided by MoveKit (CC BY 4.0). 3D form previews are for personal training reference only.'}
      </Text>
    </CollapsibleSettingsCard>
  );
}

const styles = StyleSheet.create({
  controlBlock: {
    gap: spacing.sm,
  },
  controlLabel: {
    ...typography.footnote,
    fontWeight: '500',
  },
  notesList: {
    gap: spacing.md,
  },
  noteItem: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  noteHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  noteTitle: {
    ...typography.subhead,
    fontWeight: '600',
  },
  noteDate: {
    ...typography.caption,
  },
  noteLine: {
    ...typography.footnote,
    lineHeight: 20,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
    marginVertical: spacing.lg,
  },
  attribution: {
    ...typography.caption,
    lineHeight: 18,
    textAlign: 'center',
  },
});
