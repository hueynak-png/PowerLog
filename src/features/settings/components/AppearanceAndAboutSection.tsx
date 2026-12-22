import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import { SectionHeader } from '@/src/components/ui/SectionHeader';
import { getAppVersion, releaseNotes } from '@/src/services/versionService';
import {
  hasPwaUpdateAvailable,
  reloadForPwaUpdate,
  subscribeToPwaUpdates,
} from '@/src/services/pwaUpdateService';
import { useThemeStore } from '@/src/stores/useThemeStore';
import { useThemeColors } from '@/src/theme/colors';

const themeOptions = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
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
  const mode = useThemeStore((state) => state.mode);
  const setMode = useThemeStore((state) => state.setMode);
  const theme = useThemeColors();

  return (
    <View style={styles.section}>
      <SectionHeader
        title="外观主题"
        subtitle="浅色钛金属与深色曜石黑双模切换"
      />
      <Card variant="outlined">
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
      </Card>
    </View>
  );
}

export function AboutAndVersionSection() {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(() =>
    hasPwaUpdateAvailable(),
  );

  const version = getAppVersion();
  const normalizedNotes = useMemo(
    () => normalizeReleaseNotes(releaseNotes),
    [],
  );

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
    <View style={styles.section}>
      <SectionHeader
        title={t('settings.appVersion')}
        subtitle={t('settingsExtras.pwaUpdateStatus')}
      />
      <Card variant="outlined">
        <View style={styles.versionRow}>
          <Text style={[styles.versionValue, { color: theme.textPrimary }]}>
            v{version}
          </Text>
          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: updateAvailable
                  ? theme.primary
                  : theme.surfaceMuted,
              },
            ]}
          >
            <Text
              style={[
                styles.statusText,
                {
                  color: updateAvailable
                    ? theme.primaryText
                    : theme.textSecondary,
                },
              ]}
            >
              {updateAvailable
                ? t('settings.updateReady')
                : t('settingsExtras.current')}
            </Text>
          </View>
        </View>

        <Button
          title={expanded ? '收起更新说明' : '查看更新说明'}
          size="md"
          variant="secondary"
          fullWidth
          onPress={() => setExpanded((value) => !value)}
        />

        {expanded && normalizedNotes.length > 0 ? (
          <View style={styles.notesList}>
            {normalizedNotes.map((note) => (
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

        {updateAvailable ? (
          <View style={styles.updateAction}>
            <Button
              title={t('settings.updateReady')}
              size="md"
              variant="primary"
              fullWidth
              onPress={handleReloadForUpdate}
            />
          </View>
        ) : null}

        <View
          style={[styles.divider, { backgroundColor: theme.surfaceMuted }]}
        />

        <Text
          style={[styles.attribution, { color: theme.textSecondary }]}
        >
          动作元数据由 MoveKit (CC BY 4.0) 提供，3D 动作动画预览仅用于个人训练评估。
        </Text>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginBottom: 24,
  },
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
  versionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 16,
  },
  versionValue: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600',
  },
  notesList: {
    gap: 12,
    marginTop: 16,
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
  updateAction: {
    marginTop: 16,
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
