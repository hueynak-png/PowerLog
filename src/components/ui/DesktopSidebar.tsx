import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { usePathname, useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { NavIcon } from './NavIcons';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

export interface DesktopSidebarProps {
  activeTabName: string;
  onSelectTab: (tabName: string) => void;
  onOpenCommandPalette: () => void;
}

type PrimaryTabName =
  | 'index'
  | 'program'
  | 'form-check'
  | 'analytics'
  | 'calendar'
  | 'settings';

type PrimaryLabelKey =
  | 'nav.home'
  | 'nav.program'
  | 'nav.formCheck'
  | 'nav.analytics'
  | 'nav.calendar'
  | 'nav.settings';

const PRIMARY_TABS: Array<{ name: PrimaryTabName; labelKey: PrimaryLabelKey }> = [
  { name: 'index', labelKey: 'nav.home' },
  { name: 'program', labelKey: 'nav.program' },
  { name: 'form-check', labelKey: 'nav.formCheck' },
  { name: 'analytics', labelKey: 'nav.analytics' },
  { name: 'calendar', labelKey: 'nav.calendar' },
  { name: 'settings', labelKey: 'nav.settings' },
];

const SECONDARY_LINKS: Array<{
  href: string;
  name: 'review' | 'recovery' | 'achievements';
  zh: string;
  en: string;
  badge?: string;
}> = [
  { href: '/review', name: 'review', zh: 'AI 周报', en: 'AI Review' },
  { href: '/achievements', name: 'achievements', zh: '成就与里程碑', en: 'Milestones' },
  { href: '/recovery', name: 'recovery', zh: '本地备份恢复', en: 'Local Backups' },
];

const formatClock = (sec: number): string => {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

export function DesktopSidebar({
  activeTabName,
  onSelectTab,
  onOpenCommandPalette,
}: DesktopSidebarProps) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const isZh = (i18n?.resolvedLanguage ?? i18n?.language ?? 'zh').toLowerCase().startsWith('zh');

  const [collapsed, setCollapsed] = useState(false);

  const session = useActiveWorkoutStore((s) => s.session);
  const isActive = useActiveWorkoutStore((s) => s.isActive);
  const setsCompleted = useActiveWorkoutStore((s) => s.getSetsCompleted());
  const setsTotal = useActiveWorkoutStore((s) => s.getSetsTotal());
  const elapsedSeconds = useTimerStore((s) => s.elapsedSeconds);
  const restRemainingSec = useTimerStore((s) => s.restRemainingSec);

  const webGlassStyle: ViewStyle | undefined =
    Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(22px) saturate(150%)',
          WebkitBackdropFilter: 'blur(22px) saturate(150%)',
        } as unknown as ViewStyle)
      : undefined;

  return (
    <View
      style={[
        styles.sidebar,
        collapsed ? styles.sidebarCollapsed : styles.sidebarExpanded,
        webGlassStyle,
      ]}
    >
      <View style={styles.topSection}>
        {/* Brand Header */}
        <View style={[styles.brandRow, collapsed && styles.brandRowCollapsed]}>
          <View style={styles.logoMark}>
            <Text style={styles.logoText}>IB</Text>
          </View>
          {!collapsed ? (
            <View style={{ flex: 1 }}>
              <Text style={styles.brandTitle}>IronBase</Text>
              <Text style={styles.brandSub}>{isZh ? '力量训练工作台' : 'Strength Log'}</Text>
            </View>
          ) : null}
          <Pressable
            onPress={() => setCollapsed((v) => !v)}
            hitSlop={4}
            style={({ pressed }) => [styles.collapseBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={
              collapsed
                ? isZh
                  ? '展开侧边栏'
                  : 'Expand sidebar'
                : isZh
                  ? '收起侧边栏'
                  : 'Collapse sidebar'
            }
          >
            <NavIcon
              name={collapsed ? 'expand' : 'collapse'}
              size={16}
              color={theme.textSecondary}
              strokeWidth={1.75}
            />
          </Pressable>
        </View>

        {/* Cmd+K Search Trigger */}
        <Pressable
          onPress={onOpenCommandPalette}
          style={({ pressed }) => [
            styles.cmdkBtn,
            collapsed && styles.cmdkBtnCollapsed,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={isZh ? '打开快捷指令面板' : 'Open command palette'}
        >
          <NavIcon name="search" size={16} color={theme.textTertiary} strokeWidth={1.75} />
          {!collapsed ? (
            <>
              <Text style={styles.cmdkLabel}>{isZh ? '快捷指令…' : 'Quick jump…'}</Text>
              <View style={styles.kbdBadge}>
                <Text style={styles.kbdText}>⌘K</Text>
              </View>
            </>
          ) : null}
        </Pressable>

        {/* Primary 5 Tabs */}
        {!collapsed ? (
          <Text style={styles.groupLabel}>{isZh ? '主导航' : 'Navigation'}</Text>
        ) : null}
        <View style={styles.navList}>
          {PRIMARY_TABS.map((item) => {
            const active = activeTabName === item.name;
            return (
              <Pressable
                key={item.name}
                onPress={() => onSelectTab(item.name)}
                style={({ pressed }) => [
                  styles.navItem,
                  active && styles.navItemActive,
                  collapsed && styles.navItemCentered,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <NavIcon
                  name={item.name}
                  size={18}
                  strokeWidth={1.75}
                  focused={active}
                  color={active ? '#FFFFFF' : theme.textSecondary}
                />
                {!collapsed ? (
                  <Text style={[styles.navLabel, active && styles.navLabelActive]}>
                    {t(item.labelKey)}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>

        {/* Secondary Pro Workspaces */}
        {!collapsed ? (
          <Text style={[styles.groupLabel, { marginTop: spacing.md }]}>
            {isZh ? '专业工作台' : 'Workspaces'}
          </Text>
        ) : null}
        <View style={styles.navList}>
          {SECONDARY_LINKS.map((item) => {
            const isSecondaryActive = pathname === item.href;
            return (
              <Pressable
                key={item.href}
                onPress={() => router.push(item.href as Href)}
                style={({ pressed }) => [
                  styles.navItem,
                  isSecondaryActive && styles.navItemActive,
                  collapsed && styles.navItemCentered,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: isSecondaryActive }}
              >
                <NavIcon
                  name={item.name}
                  size={18}
                  strokeWidth={1.75}
                  color={isSecondaryActive ? '#FFFFFF' : theme.textSecondary}
                />
                {!collapsed ? (
                  <View style={styles.secondaryLabelRow}>
                    <Text style={[styles.navLabel, isSecondaryActive && styles.navLabelActive]}>
                      {isZh ? item.zh : item.en}
                    </Text>
                    {item.badge ? (
                      <View style={styles.miniBadge}>
                        <Text style={styles.miniBadgeText}>{item.badge}</Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Bottom Active Workout Status Card */}
      <View style={styles.bottomSection}>
        {isActive && session ? (
          <Pressable
            onPress={() => router.push(`/workout/${session.id}` as Href)}
            style={({ pressed }) => [styles.activeWorkoutCard, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <View style={styles.activeHeaderRow}>
              <View style={styles.liveDot} />
              {!collapsed ? (
                <>
                  <Text style={styles.activeTitle} numberOfLines={1}>
                    {isZh ? '训练进行中' : 'Workout Live'}
                  </Text>
                  <Text style={styles.activeClock}>{formatClock(elapsedSeconds)}</Text>
                </>
              ) : null}
            </View>
            {!collapsed ? (
              <Text style={styles.activeSub} numberOfLines={1}>
                {restRemainingSec !== null && restRemainingSec > 0
                  ? `${isZh ? '休息倒计时' : 'Rest'} ${formatClock(restRemainingSec)}`
                  : `${setsCompleted}/${setsTotal} ${isZh ? '组已完成 · 点击返回' : 'sets · Return'}`}
              </Text>
            ) : null}
          </Pressable>
        ) : !collapsed ? (
          <View style={styles.shortcutHintBox}>
            <Text style={styles.shortcutHintTitle}>{isZh ? '桌面快捷键' : 'Shortcuts'}</Text>
            <Text style={styles.shortcutHintLine}>{isZh ? '⌘K 全局搜索 · Space 休息计时' : '⌘K Search · Space Rest Timer'}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const createStyles = (theme: ColorPalette, isDark: boolean) =>
  StyleSheet.create({
    sidebar: {
      height: '100%',
      backgroundColor: isDark ? 'rgba(13, 16, 23, 0.88)' : 'rgba(248, 250, 252, 0.92)',
      borderRightWidth: 1,
      borderRightColor: theme.divider,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.lg,
      justifyContent: 'space-between',
    },
    sidebarExpanded: {
      width: 228,
    },
    sidebarCollapsed: {
      width: 72,
    },
    topSection: {
      gap: spacing.sm,
    },
    brandRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginBottom: spacing.xs,
      paddingHorizontal: spacing.xs,
    },
    brandRowCollapsed: {
      flexDirection: 'column',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: 0,
    },
    logoMark: {
      width: 36,
      height: 36,
      borderRadius: radius.sm,
      backgroundColor: isDark ? '#1D4ED8' : theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    logoText: {
      color: '#FFFFFF',
      fontSize: 14,
      fontWeight: '700',
      letterSpacing: -0.5,
    },
    brandTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    brandSub: {
      fontSize: 12,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    collapseBtn: {
      width: 36,
      height: 36,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    cmdkBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      borderRadius: radius.md,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      marginBottom: spacing.xs,
    },
    cmdkBtnCollapsed: {
      justifyContent: 'center',
      paddingHorizontal: 0,
    },
    cmdkLabel: {
      flex: 1,
      fontSize: 13,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    kbdBadge: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.xs,
      paddingVertical: 2,
    },
    kbdText: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.textTertiary,
    },
    groupLabel: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.textTertiary,
      paddingHorizontal: spacing.sm,
      marginTop: spacing.xs,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
    },
    navList: {
      gap: spacing.xs,
    },
    navItem: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 40,
      gap: spacing.sm,
      borderRadius: radius.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    navItemCentered: {
      justifyContent: 'center',
      paddingHorizontal: 0,
    },
    navItemActive: {
      backgroundColor: isDark ? '#1D4ED8' : theme.primary,
    },
    navLabel: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    navLabelActive: {
      fontWeight: '600',
      color: '#FFFFFF',
    },
    secondaryLabelRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    miniBadge: {
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.xs,
      paddingVertical: 2,
    },
    miniBadgeText: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.primary,
    },
    bottomSection: {
      paddingTop: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    activeWorkoutCard: {
      borderRadius: radius.md,
      backgroundColor: theme.successSoft,
      borderWidth: 1,
      borderColor: theme.successBorder,
      padding: spacing.md,
      gap: spacing.xs,
    },
    activeHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    liveDot: {
      width: 8,
      height: 8,
      borderRadius: radius.full,
      backgroundColor: theme.success,
    },
    activeTitle: {
      flex: 1,
      fontSize: 12,
      fontWeight: '600',
      color: theme.success,
    },
    activeClock: {
      fontSize: 12,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    activeSub: {
      fontSize: 12,
      color: theme.textSecondary,
      fontWeight: '400',
    },
    shortcutHintBox: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.md,
      gap: spacing.xs,
    },
    shortcutHintTitle: {
      fontSize: 12,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    shortcutHintLine: {
      fontSize: 12,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    pressed: {
      opacity: 0.72,
    },
  });
