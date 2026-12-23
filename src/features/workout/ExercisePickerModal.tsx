import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { AnimatedSheet } from '@/src/components/ui/MotionPrimitives';
import { SafeAreaView } from '@/src/components/ui/SafeAreaView';
import { ExerciseMediaThumb } from '@/src/components/workout/ExerciseMediaPreview';
import type { Exercise } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { getAllExercises } from '@/src/repositories/exerciseRepository';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useThemeColors } from '@/src/theme/colors';
import type { ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

interface ExercisePickerModalProps {
  visible?: boolean;
  onSelect: () => void;
  onClose?: () => void;
}

const familyOrder: string[] = [
  'squat',
  'bench',
  'deadlift',
  'upper',
  'lower',
  'core',
  'other',
  'accessory',
];

const groupLabelsZh: Record<string, string> = {
  squat: '深蹲类',
  bench: '卧推类',
  deadlift: '硬拉类',
  upper: '上肢辅助',
  lower: '下肢辅助',
  core: '核心',
  other: '其他',
  accessory: '辅助',
};

const roleLabelsZh: Record<string, string> = {
  competition: '主项',
  variation: '变式',
  accessory: '辅助',
  main: '主项',
  secondary: '次项',
};

const normalizeEnglishName = (value?: string | null) =>
  (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const normalizeChineseName = (value?: string | null) =>
  (value ?? '').toLowerCase().replace(/\s+/g, '').trim();

const getGroupLabel = (family: string, isZh: boolean) =>
  isZh ? groupLabelsZh[family] ?? family.replace(/_/g, ' ') : family.replace(/_/g, ' ');

const getRoleLabel = (role: string, isZh: boolean) =>
  isZh ? roleLabelsZh[role] ?? role.replace(/_/g, ' ') : role.replace(/_/g, ' ');

export function ExercisePickerModal({
  visible = true,
  onSelect,
  onClose,
}: ExercisePickerModalProps) {
  const { t, i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const db = useDatabase();
  const addExercise = useActiveWorkoutStore((state) => state.addExercise);
  const [query, setQuery] = useState('');
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const isZh = Boolean(i18n.language?.startsWith('zh'));
  const closeLabel = isZh ? '关闭' : t('common.close', { defaultValue: 'Close' });

  useEffect(() => {
    if (!db) {
      return;
    }

    let mounted = true;
    setIsLoading(true);
    getAllExercises(db)
      .then((items) => {
        if (mounted) {
          setExercises(items);
        }
      })
      .finally(() => {
        if (mounted) {
          setIsLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [db]);

  const dedupedExercises = useMemo(() => {
    const seen = new Set<string>();

    return exercises.filter((exercise) => {
      const groupKey = String(exercise.liftFamily ?? 'other');
      const nameKey =
        normalizeChineseName(exercise.nameZh) ||
        normalizeEnglishName(exercise.nameEn) ||
        exercise.id;
      const dedupeKey = `${groupKey}::${nameKey}`;

      if (seen.has(dedupeKey)) {
        return false;
      }

      seen.add(dedupeKey);
      return true;
    });
  }, [exercises]);

  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return dedupedExercises;
    }

    return dedupedExercises.filter((exercise) => {
      const searchable = [exercise.nameEn, exercise.nameZh, exercise.liftFamily, exercise.role]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return searchable.includes(normalizedQuery);
    });
  }, [dedupedExercises, query]);

  const grouped = useMemo(() => {
    const itemsByFamily = new Map<string, Exercise[]>();

    for (const exercise of filtered) {
      const family = exercise.liftFamily || 'other';
      const items = itemsByFamily.get(family);
      if (items) {
        items.push(exercise);
      } else {
        itemsByFamily.set(family, [exercise]);
      }
    }

    const extraFamilies = Array.from(itemsByFamily.keys()).filter(
      (family) => !familyOrder.includes(family),
    );

    return [...familyOrder, ...extraFamilies]
      .map((family) => ({
        family,
        items: itemsByFamily.get(family) ?? [],
      }))
      .filter((group) => group.items.length > 0);
  }, [filtered]);

  const handleClose = () => {
    if (onClose) {
      onClose();
      return;
    }

    onSelect();
  };

  const handleSelect = async (exerciseId: string) => {
    if (!db || selectedId) {
      return;
    }

    setSelectedId(exerciseId);
    try {
      await addExercise(db, exerciseId);
      onSelect();
    } finally {
      setSelectedId(null);
    }
  };

  return (
    <AnimatedSheet visible={visible} onClose={handleClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <View style={styles.header}>
          <Text style={styles.title} numberOfLines={1}>
            {t('workout.addExercise')}
          </Text>
          <Pressable
            onPress={handleClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={closeLabel}
            style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
          >
            <Text style={styles.closeText}>{closeLabel}</Text>
          </Pressable>
        </View>

        <View style={styles.searchWrap}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t('settingsExtras.searchExerciseHint')}
            placeholderTextColor={theme.textTertiary}
            style={styles.search}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
          />
        </View>

        {isLoading ? (
          <View style={styles.loading}>
            <ActivityIndicator color={theme.primary} />
          </View>
        ) : (
          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
          >
            {grouped.map((group) => (
              <View key={group.family} style={styles.group}>
                <Text style={styles.groupTitle}>{getGroupLabel(group.family, isZh)}</Text>
                {group.items.map((exercise) => {
                  const primaryName = isZh
                    ? exercise.nameZh || exercise.nameEn
                    : exercise.nameEn || exercise.nameZh;
                  const secondaryName = isZh
                    ? exercise.nameEn && exercise.nameEn !== primaryName
                      ? exercise.nameEn
                      : null
                    : exercise.nameZh && exercise.nameZh !== primaryName
                      ? exercise.nameZh
                      : null;
                  const isSelected = selectedId === exercise.id;

                  return (
                    <Pressable
                      key={exercise.id}
                      onPress={() => void handleSelect(exercise.id)}
                      disabled={Boolean(selectedId)}
                      accessibilityRole="button"
                      accessibilityLabel={primaryName}
                      style={({ pressed }) => [
                        styles.item,
                        isSelected && styles.itemSelected,
                        pressed && styles.itemPressed,
                      ]}
                    >
                      <View style={styles.thumbWrap}>
                        <ExerciseMediaThumb
                          nameEn={exercise.nameEn}
                          liftFamily={exercise.liftFamily}
                          size={46}
                        />
                      </View>

                      <View style={styles.itemText}>
                        <Text style={styles.name} numberOfLines={1}>
                          {primaryName}
                        </Text>
                        {secondaryName ? (
                          <Text style={styles.subtitle} numberOfLines={1}>
                            {secondaryName}
                          </Text>
                        ) : null}
                      </View>

                      <Text style={styles.roleTag}>
                        {getRoleLabel(exercise.role, isZh)}
                      </Text>

                      <View style={styles.indicatorWrap}>
                        {isSelected ? (
                          <ActivityIndicator size="small" color={theme.primary} />
                        ) : (
                          <Text style={styles.addIndicator}>+</Text>
                        )}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ))}

            {filtered.length === 0 ? (
              <Text style={styles.empty}>{t('settingsExtras.noExercisesFound')}</Text>
            ) : null}
          </ScrollView>
        )}
      </SafeAreaView>
    </AnimatedSheet>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    safeArea: {
      backgroundColor: 'transparent',
      flexShrink: 1,
    },
    header: {
      alignItems: 'center',
      backgroundColor: 'transparent',
      borderBottomColor: theme.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: 'row',
      gap: spacing.md,
      minHeight: 56,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    title: {
      ...typography.headline,
      color: theme.textPrimary,
      flex: 1,
    },
    closeButton: {
      alignItems: 'center',
      backgroundColor: theme.surfaceSecondary,
      borderColor: theme.border,
      borderRadius: radius.md,
      borderWidth: 1,
      justifyContent: 'center',
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: spacing.md,
    },
    closeText: {
      ...typography.callout,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    searchWrap: {
      backgroundColor: 'transparent',
      borderBottomColor: theme.borderLight,
      borderBottomWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    search: {
      ...typography.callout,
      backgroundColor: theme.surfaceSecondary,
      borderColor: theme.border,
      borderRadius: radius.md,
      borderWidth: 1,
      color: theme.textPrimary,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    loading: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 240,
      paddingVertical: spacing.xxl,
    },
    list: {
      flexShrink: 1,
      minHeight: 240,
    },
    listContent: {
      padding: spacing.lg,
      paddingBottom: spacing.lg,
    },
    group: {
      marginBottom: spacing.lg,
    },
    groupTitle: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '700',
      letterSpacing: 0.5,
      marginBottom: spacing.sm,
      textTransform: 'uppercase',
    },
    item: {
      alignItems: 'center',
      borderBottomColor: theme.borderLight,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: 'row',
      gap: spacing.sm,
      minHeight: 52,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
    },
    itemSelected: {
      backgroundColor: theme.primarySoft,
    },
    itemPressed: {
      backgroundColor: theme.surfacePressed,
    },
    pressed: {
      opacity: 0.7,
    },
    thumbWrap: {
      marginRight: spacing.md,
    },
    itemText: {
      flex: 1,
      minWidth: 0,
    },
    name: {
      ...typography.callout,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    subtitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      marginTop: 2,
    },
    roleTag: {
      ...typography.caption,
      backgroundColor: theme.primarySoft,
      borderRadius: radius.md,
      color: theme.primary,
      fontWeight: '600',
      overflow: 'hidden',
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
      textTransform: 'capitalize',
    },
    indicatorWrap: {
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 24,
      minWidth: 24,
    },
    addIndicator: {
      ...typography.headline,
      color: theme.primary,
      fontWeight: '600',
      textAlign: 'center',
    },
    empty: {
      ...typography.callout,
      color: theme.textSecondary,
      paddingVertical: spacing.lg,
      textAlign: 'center',
    },
  });
