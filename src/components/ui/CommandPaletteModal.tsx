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

import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

export interface CommandPaletteModalProps {
  visible: boolean;
  onClose: () => void;
}

interface CommandItem {
  id: string;
  icon: string;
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
  const isZh = (i18n.language ?? '').toLowerCase().startsWith('zh');

  const [query, setQuery] = useState('');
  const activeSession = useActiveWorkoutStore((s) => s.session);
  const startGlobalRest = useTimerStore((s) => s.startRest);

  useEffect(() => {
    if (!visible) setQuery('');
  }, [visible]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, onClose]);

  const commands = useMemo<CommandItem[]>(() => {
    const go = (href: string) => () => {
      onClose();
      router.push(href as Href);
    };
    const items: CommandItem[] = [
      {
        id: 'home',
        icon: '🏠',
        labelZh: '今日训练（开练 · 营养 · 三大项）',
        labelEn: 'Today (Workout · Nutrition · Big 3)',
        keywords: 'home index today nutrition squat bench deadlift 首页 营养 今日 训练 三大项',
        hint: 'Tab 1',
        run: go('/(tabs)'),
      },
      {
        id: 'program',
        icon: '📋',
        labelZh: '周期计划（AI 生成 / 导入 / 手动编辑）',
        labelEn: 'Training Programs & Manual Builder',
        keywords: 'program plan builder editor 计划 周期 编辑',
        hint: 'Tab 2',
        run: go('/(tabs)/program'),
      },
      {
        id: 'form-check',
        icon: '📹',
        labelZh: 'VBT 动作测速（视频轨迹 · 历史对比 · 关联训练组）',
        labelEn: 'VBT Form Check Pro (Bar Path, Compare & Set Link)',
        keywords: 'form check video vbt mediapipe barbell 动作分析 测速 视频 轨迹',
        hint: 'Tab 3',
        run: go('/(tabs)/form-check'),
      },
      {
        id: 'analytics',
        icon: '📈',
        labelZh: '数据分析（DOTS · PR 墙 · 肌群恢复 · CSV）',
        labelEn: 'Analytics, PR Wall & Muscle Recovery',
        keywords: 'analytics dots gl pr fatigue muscle csv 分析 疲劳 恢复',
        hint: 'Tab 4',
        run: go('/(tabs)/analytics'),
      },
      {
        id: 'calendar',
        icon: '📅',
        labelZh: '训练日历（月视图 / 周议程 / 改期）',
        labelEn: 'Training Calendar & Schedule',
        keywords: 'calendar schedule rest day week 日历 排期 周视图',
        hint: 'Tab 5',
        run: go('/(tabs)/calendar'),
      },
      {
        id: 'review',
        icon: '✨',
        labelZh: 'AI 周报（生成与历史回顾）',
        labelEn: 'AI Weekly Review (Generate & History)',
        keywords: 'ai weekly review coach history 周报 复盘 周复盘 教练 历史',
        hint: 'AI',
        run: go('/review'),
      },
      {
        id: 'achievements',
        icon: '◆',
        labelZh: '成就与里程碑（配片俱乐部 · 三大项总重 · 周节律）',
        labelEn: 'Strength Milestones (Plate Club · SBD Total · Consistency)',
        keywords:
          'achievement milestone badge trophy plate club sbd dots streak 成就 里程碑 勋绩 配片 总成绩 连续',
        hint: 'Goals',
        run: go('/achievements'),
      },
      {
        id: 'recovery',
        icon: '💾',
        labelZh: '本地备份恢复（恢复前自动留底）',
        labelEn: 'Local Backup Recovery',
        keywords: 'backup sync recovery snapshot local 云快照 本地备份 备份 同步 恢复',
        hint: 'Local',
        run: go('/recovery'),
      },
      {
        id: 'settings',
        icon: '⚙️',
        labelZh: '设置（1RM · 伤病红线 · 休息提醒）',
        labelEn: 'Settings (1RM · Injury Guardrails · Reminders)',
        keywords: 'settings ssot push theme language guardrails reminders 设置 护栏 伤病红线 推送 休息提醒',
        hint: 'Config',
        run: go('/(tabs)/settings'),
      },
      {
        id: 'rest-180',
        icon: '⏱',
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
        icon: '▶',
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

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.dialog} onPress={(e) => e.stopPropagation()}>
          <View style={styles.searchRow}>
            <Text style={styles.searchIcon}>🔎</Text>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={isZh ? '搜索页面、功能或启动计时器…' : 'Jump to screen or action…'}
              placeholderTextColor={theme.textTertiary}
              style={styles.searchInput}
              autoFocus
              onSubmitEditing={() => {
                if (filtered[0]) filtered[0].run();
              }}
            />
            <Pressable onPress={onClose} style={styles.escPill} accessibilityRole="button">
              <Text style={styles.escText}>ESC</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
            {filtered.length === 0 ? (
              <Text style={styles.emptyText}>
                {isZh ? '没有匹配的指令' : 'No matching commands'}
              </Text>
            ) : (
              filtered.map((item) => (
                <Pressable
                  key={item.id}
                  onPress={item.run}
                  style={({ pressed }) => [styles.itemRow, pressed && styles.itemPressed]}
                  accessibilityRole="button"
                >
                  <Text style={styles.itemIcon}>{item.icon}</Text>
                  <Text style={styles.itemLabel} numberOfLines={1}>
                    {isZh ? item.labelZh : item.labelEn}
                  </Text>
                  <View style={styles.hintPill}>
                    <Text style={styles.hintText}>{item.hint}</Text>
                  </View>
                </Pressable>
              ))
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
      backgroundColor: 'rgba(0, 0, 0, 0.54)',
      alignItems: 'center',
      paddingTop: 88,
      paddingHorizontal: spacing.md,
    },
    dialog: {
      width: '100%',
      maxWidth: 520,
      borderRadius: radius.lg,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      overflow: 'hidden',
    },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
    },
    searchIcon: {
      fontSize: 15,
    },
    searchInput: {
      flex: 1,
      fontSize: 15,
      color: theme.textPrimary,
      paddingVertical: 2,
    },
    escPill: {
      borderRadius: 6,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    escText: {
      fontSize: 11,
      fontWeight: '700',
      color: theme.textTertiary,
    },
    list: {
      maxHeight: 360,
      padding: 8,
    },
    itemRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      borderRadius: radius.md,
      paddingHorizontal: 10,
      paddingVertical: 11,
    },
    itemPressed: {
      backgroundColor: theme.surfaceMuted,
    },
    itemIcon: {
      fontSize: 15,
    },
    itemLabel: {
      flex: 1,
      fontSize: 14,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    hintPill: {
      borderRadius: 6,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    hintText: {
      fontSize: 11,
      fontWeight: '700',
      color: theme.textTertiary,
    },
    emptyText: {
      ...typography.footnote,
      color: theme.textTertiary,
      textAlign: 'center',
      paddingVertical: spacing.lg,
    },
  });
