import { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { NavIcon, type NavIconName } from './NavIcons';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

export interface CommandPaletteModalProps {
  visible: boolean;
  onClose: () => void;
}

interface CommandItem {
  id: string;
  iconName: NavIconName;
  labelZh: string;
  labelEn: string;
  keywords: string;
  hint: string;
  run: () => void;
}

export function CommandPaletteModal({ visible, onClose }: CommandPaletteModalProps) {
  const router = useRouter();
  const { i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const activeSession = useActiveWorkoutStore((s) => s.session);
  const startGlobalRest = useTimerStore((s) => s.startRest);

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [visible]);

  const commands = useMemo<CommandItem[]>(() => {
    const go = (href: string) => () => {
      onClose();
      router.push(href as Href);
    };
    const items: CommandItem[] = [
      {
        id: 'home',
        iconName: 'index',
        labelZh: '今日训练（开练 · 营养 · 三大项）',
        labelEn: 'Today (Workout · Nutrition · Big 3)',
        keywords: 'home index today nutrition squat bench deadlift 首页 营养 今日 训练 三大项',
        hint: 'Tab 1',
        run: go('/(tabs)'),
      },
      {
        id: 'program',
        iconName: 'program',
        labelZh: '周期计划（AI 生成 / 导入 / 手动编辑）',
        labelEn: 'Training Programs & Manual Builder',
        keywords: 'program plan builder editor 计划 周期 编辑',
        hint: 'Tab 2',
        run: go('/(tabs)/program'),
      },
      {
        id: 'form-check',
        iconName: 'form-check',
        labelZh: 'VBT 动作测速（视频轨迹 · 历史对比 · 关联训练组）',
        labelEn: 'VBT Form Check Pro (Bar Path, Compare & Set Link)',
        keywords: 'form check video vbt mediapipe barbell 动作分析 测速 视频 轨迹',
        hint: 'Tab 3',
        run: go('/(tabs)/form-check'),
      },
      {
        id: 'analytics',
        iconName: 'analytics',
        labelZh: '数据分析（DOTS · PR 墙 · 肌群恢复 · CSV）',
        labelEn: 'Analytics, PR Wall & Muscle Recovery',
        keywords: 'analytics dots gl pr fatigue muscle csv 分析 疲劳 恢复',
        hint: 'Tab 4',
        run: go('/(tabs)/analytics'),
      },
      {
        id: 'calendar',
        iconName: 'calendar',
        labelZh: '训练日历（月视图 / 周议程 / 改期）',
        labelEn: 'Training Calendar & Schedule',
        keywords: 'calendar schedule rest day week 日历 排期 周视图',
        hint: 'Tab 5',
        run: go('/(tabs)/calendar'),
      },
      {
        id: 'review',
        iconName: 'review',
        labelZh: 'AI 周报（生成与历史回顾）',
        labelEn: 'AI Weekly Review (Generate & History)',
        keywords: 'ai weekly review coach history 周报 复盘 周复盘 教练 历史',
        hint: 'AI',
        run: go('/review'),
      },
      {
        id: 'achievements',
        iconName: 'achievements',
        labelZh: '成就与里程碑（配片俱乐部 · 三大项总重 · 周节律）',
        labelEn: 'Strength Milestones (Plate Club · SBD Total · Consistency)',
        keywords:
          'achievement milestone badge trophy plate club sbd dots streak 成就 里程碑 勋绩 配片 总成绩 连续',
        hint: 'Goals',
        run: go('/achievements'),
      },
      {
        id: 'recovery',
        iconName: 'recovery',
        labelZh: '本地备份恢复（恢复前自动留底）',
        labelEn: 'Local Backup Recovery',
        keywords: 'backup sync recovery snapshot local 云快照 本地备份 备份 同步 恢复',
        hint: 'Local',
        run: go('/recovery'),
      },
      {
        id: 'settings',
        iconName: 'settings',
        labelZh: '设置（1RM · 伤病红线 · 休息提醒）',
        labelEn: 'Settings (1RM · Injury Guardrails · Reminders)',
        keywords: 'settings ssot push theme language guardrails reminders 设置 护栏 伤病红线 推送 休息提醒',
        hint: 'Config',
        run: go('/(tabs)/settings'),
      },
      {
        id: 'rest-180',
        iconName: 'timer',
        labelZh: '启动 3 分钟主项组间休息计时器',
        labelEn: 'Start 3-Min Main Lift Rest Timer',
        keywords: 'timer rest 180 3min 休息 倒计时',
        hint: '180s',
        run: () => {
          startGlobalRest(180);
          onClose();
        },
      },
    ];

    if (activeSession) {
      items.unshift({
        id: 'resume-active',
        iconName: 'play',
        labelZh: '返回进行中的训练记录',
        labelEn: 'Return to Active Workout',
        keywords: 'workout active resume 训练 继续',
        hint: 'Live',
        run: go(`/workout/${activeSession.id}`),
      });
    }

    return items;
  }, [activeSession, onClose, router, startGlobalRest]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.labelZh.toLowerCase().includes(q) ||
        c.labelEn.toLowerCase().includes(q) ||
        c.keywords.toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const clampedActiveIndex =
    filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    if (
      Platform.OS !== 'web' ||
      typeof window === 'undefined' ||
      typeof window.addEventListener !== 'function' ||
      !visible
    ) {
      return;
    }
    const targetWin = window;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        if (filtered.length > 0) {
          e.preventDefault();
          setActiveIndex((prev) => (Math.min(prev, filtered.length - 1) + 1) % filtered.length);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        if (filtered.length > 0) {
          e.preventDefault();
          setActiveIndex(
            (prev) => (Math.min(prev, filtered.length - 1) - 1 + filtered.length) % filtered.length,
          );
        }
        return;
      }
      if (e.key === 'Enter') {
        const targetItem = filtered[clampedActiveIndex] ?? filtered[0];
        if (targetItem) {
          e.preventDefault();
          targetItem.run();
        }
      }
    };
    targetWin.addEventListener('keydown', onKeyDown);
    return () => {
      if (typeof targetWin.removeEventListener === 'function') {
        targetWin.removeEventListener('keydown', onKeyDown);
      }
    };
  }, [clampedActiveIndex, filtered, onClose, visible]);

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={styles.dialog}
          onPress={(e) => e.stopPropagation()}
          testID="command-palette-dialog"
        >
          <View style={styles.searchRow}>
            <NavIcon name="search" size={18} color={theme.textTertiary} strokeWidth={1.75} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={isZh ? '搜索页面、功能或启动计时器…' : 'Jump to screen or action…'}
              placeholderTextColor={theme.textTertiary}
              style={styles.searchInput}
              autoFocus
              testID="command-palette-input"
              onSubmitEditing={() => {
                const targetItem = filtered[clampedActiveIndex] ?? filtered[0];
                if (targetItem) targetItem.run();
              }}
            />
            <Pressable
              onPress={onClose}
              style={styles.escPill}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '关闭指令面板' : 'Close command palette'}
            >
              <Text style={styles.escText}>ESC</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
            {filtered.length === 0 ? (
              <Text style={styles.emptyText}>
                {isZh ? '没有匹配的指令' : 'No matching commands'}
              </Text>
            ) : (
              filtered.map((item, idx) => {
                const isSelected = idx === clampedActiveIndex;
                return (
                  <Pressable
                    key={item.id}
                    onPress={item.run}
                    onHoverIn={() => setActiveIndex(idx)}
                    testID={`command-palette-item-${item.id}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    style={({ pressed }) => [
                      styles.itemRow,
                      isSelected && styles.itemSelected,
                      pressed && styles.itemPressed,
                    ]}
                  >
                    <NavIcon
                      name={item.iconName}
                      size={18}
                      strokeWidth={1.75}
                      color={isSelected ? theme.primary : theme.textSecondary}
                    />
                    <Text
                      style={[styles.itemLabel, isSelected && styles.itemLabelSelected]}
                      numberOfLines={1}
                    >
                      {isZh ? item.labelZh : item.labelEn}
                    </Text>
                    <View style={[styles.hintPill, isSelected && styles.hintPillSelected]}>
                      <Text style={[styles.hintText, isSelected && styles.hintTextSelected]}>
                        {item.hint}
                      </Text>
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: theme.overlay,
      alignItems: 'center',
      paddingTop: 88,
      paddingHorizontal: spacing.lg,
    },
    dialog: {
      width: '100%',
      maxWidth: 520,
      borderRadius: radius.xl,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.border,
      overflow: 'hidden',
    },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
    },
    searchInput: {
      flex: 1,
      ...typography.callout,
      color: theme.textPrimary,
      minHeight: 32,
      paddingVertical: spacing.xs,
    },
    escPill: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    escText: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.textTertiary,
    },
    list: {
      maxHeight: 360,
      padding: spacing.sm,
    },
    itemRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      gap: spacing.sm,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: 'transparent',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    itemSelected: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    itemPressed: {
      backgroundColor: theme.surfaceMuted,
    },
    itemLabel: {
      flex: 1,
      ...typography.subhead,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    itemLabelSelected: {
      fontWeight: '600',
    },
    hintPill: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    hintPillSelected: {
      backgroundColor: theme.surface,
      borderColor: theme.primaryBorder,
    },
    hintText: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.textTertiary,
    },
    hintTextSelected: {
      color: theme.primary,
    },
    emptyText: {
      ...typography.footnote,
      color: theme.textTertiary,
      textAlign: 'center',
      paddingVertical: spacing.xl,
    },
  });
