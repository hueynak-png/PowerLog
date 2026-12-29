import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/src/components/ui/Button';
import { getAppVersion, releaseNotes } from '@/src/services/versionService';
import {
  hasPwaUpdateAvailable,
  reloadForPwaUpdate,
  subscribeToPwaUpdates,
} from '@/src/services/pwaUpdateService';
import { useThemeStore } from '@/src/stores/useThemeStore';
import { useThemeColors } from '@/src/theme/colors';
import { CollapsibleSettingsCard } from './CollapsibleSettingsCard';

const getThemeOptions = (isZh: boolean) =>
  [
    { value: 'system', label: isZh ? '跟随系统' : 'System' },
    { value: 'light', label: isZh ? '浅色' : 'Light' },
    { value: 'dark', label: isZh ? '深色' : 'Dark' },
  ] as const;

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
  const mode = useThemeStore((state) => state.mode);
  const setMode = useThemeStore((state) => state.setMode);
  const theme = useThemeColors();
  const themeOptions = useMemo(() => getThemeOptions(isZh), [isZh]);
  const currentLabel =
    themeOptions.find((option) => option.value === mode)?.label ??
    (isZh ? '跟随系统' : 'System');

  return (
    <CollapsibleSettingsCard
      title={isZh ? '外观主题' : 'Appearance'}
      summary={isZh ? '浅色、深色或跟随系统' : 'Light, dark, or match system'}
      badge={currentLabel}
      badgeTone="primary"
    >
      <View
        style={[
          styles.segmentedContainer,
          { backgroundColor: theme.surfaceMuted },
        ]}
      >
        {themeOptions.map((option) => {
          const selected = mode === option.value;

          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              testID={`theme-mode-${option.value}`}
              onPress={() => setMode(option.value)}
              style={({ pressed }) => [
                styles.segment,
                {
                  backgroundColor: selected ? theme.primary : 'transparent',
                },
                pressed && !selected ? styles.segmentPressed : null,
              ]}
            >
              <Text
                style={[
                  styles.segmentLabel,
                  {
                    color: selected
                      ? theme.primaryText
                      : theme.textSecondary,
                  },
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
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
                { borderColor: theme.surfaceMuted },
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
        style={[styles.divider, { backgroundColor: theme.surfaceMuted }]}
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
  segmentedContainer: {
    flexDirection: 'row',
    borderRadius: 14,
    padding: 4,
    gap: 4,
  },
  segment: {
    minHeight: 44,
    flex: 1,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  segmentPressed: {
    opacity: 0.72,
  },
  segmentLabel: {
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
  },
  notesList: {
    gap: 12,
  },
  noteItem: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  noteHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  noteTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  noteDate: {
    fontSize: 12,
  },
  noteLine: {
    fontSize: 13,
    lineHeight: 20,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
    marginVertical: 18,
  },
  attribution: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
  },
});
