import React, { useMemo } from 'react';
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import { GeminiGlassCard, GeminiSparkle } from '@/src/components/ui/GeminiBackdrop';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import type {
  CapturedKeyframe,
  FormAiFeedback,
  FormAnalysisReport,
  FormRepMetric,
} from '@/src/services/formAnalysis/types';

type ThemeColors = ReturnType<typeof useThemeColors>;

export interface FormReportSectionProps {
  report: FormAnalysisReport;
  keyframes: CapturedKeyframe[];
  selectedRepNumber: number | null;
  onSelectRep: (rep: FormRepMetric) => void;
  onSeekToTime?: (timestampMs: number, repNumber?: number | null) => void;
  sendKeyframes: boolean;
  onToggleSendKeyframes: (next: boolean) => void;
  aiFeedback: FormAiFeedback | null;
  aiLoading: boolean;
  aiError: string | null;
  aiConfigured: boolean;
  onRequestAiFeedback: () => void;
  locale: 'zh' | 'en';
}

const CHART_HEIGHT = 88;

type RawRecord = Record<string, unknown>;
type VLTone = 'good' | 'warn' | 'bad';
type IssueSeverity = 'high' | 'medium' | 'low';

interface Palette {
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
  dangerBorder: string;
  border: string;
  borderLight: string;
  surface: string;
  surfaceMuted: string;
  primaryBorder: string;
  highlightSoft: string;
  highlightBorder: string;
}

interface RepView {
  rep: FormRepMetric;
  repNumber: number;
  mcvMs: number | null;
  vlPct: number | null;
  eccentricMs: number | null;
  concentricMs: number | null;
  depthRatio: number | null;
  minKneeAngleDeg: number | null;
  torsoLeanDeg: number | null;
  pauseMs: number | null;
  forearmDeviationDeg: number | null;
  hipRiseRatio: number | null;
  lockoutHipAngleDeg: number | null;
  stickingPointTimeMs: number | null;
  stickingPointHeightPct: number | null;
  stickingPointVelocityDropPct: number | null;
  flags: string[];
}

interface IssueView {
  title: string;
  detail: string | null;
  evidence: string | null;
  cue: string | null;
  severity: IssueSeverity;
}

interface FeedbackView {
  score: number | null;
  verdict: string | null;
  strengths: string[];
  issues: IssueView[];
  rpeRationale: string | null;
  nextSet: string | null;
}

const FLAG_LABELS: Record<string, { zh: string; en: string }> = {
  shallow_depth: { zh: '深度不足', en: 'Shallow depth' },
  good_morning: { zh: '早安式起身', en: 'Good-morning' },
  bar_drift: { zh: '杠铃漂移', en: 'Bar drift' },
  no_pause: { zh: '缺少停顿', en: 'No pause' },
  forearm_tilt: { zh: '前臂倾斜', en: 'Forearm tilt' },
  early_hip_rise: { zh: '髋先起', en: 'Early hip rise' },
  soft_lockout: { zh: '锁定不充分', en: 'Soft lockout' },
  sticking_point: { zh: '粘滞点', en: 'Sticking Point' },
};

const KEYFRAME_TAG_LABELS: Record<string, { zh: string; en: string }> = {
  setup: { zh: '起始', en: 'Setup' },
  bottom: { zh: '底部', en: 'Bottom' },
  sticking_point: { zh: '粘滞点', en: 'Sticking' },
  lockout: { zh: '锁定', en: 'Lockout' },
};

function token(theme: ThemeColors, keys: string[], fallback: string): string {
  const record = theme as unknown as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return fallback;
}

function buildPalette(theme: ThemeColors, isDark: boolean): Palette {
  return {
    textPrimary: token(theme, ['textPrimary'], isDark ? '#F8FAFC' : '#0F172A'),
    textSecondary: token(theme, ['textSecondary', 'textMuted'], isDark ? '#CBD5E1' : '#475569'),
    textTertiary: token(theme, ['textTertiary', 'textSubtle', 'textMuted'], isDark ? '#94A3B8' : '#64748B'),
    success: token(theme, ['success', 'successBase', 'positive'], isDark ? '#4ADE80' : '#16A34A'),
    successSoft: token(
      theme,
      ['successSoft', 'successBackground'],
      isDark ? 'rgba(74, 222, 128, 0.14)' : 'rgba(22, 163, 74, 0.10)',
    ),
    warning: token(theme, ['warning', 'warningBase', 'amber'], isDark ? '#FBBF24' : '#D97706'),
    warningSoft: token(
      theme,
      ['warningSoft', 'warningBackground'],
      isDark ? 'rgba(251, 191, 36, 0.14)' : 'rgba(217, 119, 6, 0.10)',
    ),
    danger: token(theme, ['danger'], '#EF4444'),
    dangerSoft: token(
      theme,
      ['dangerSoft'],
      isDark ? 'rgba(239, 68, 68, 0.16)' : 'rgba(239, 68, 68, 0.08)',
    ),
    dangerBorder: token(
      theme,
      ['dangerBorder'],
      isDark ? 'rgba(239, 68, 68, 0.42)' : 'rgba(239, 68, 68, 0.26)',
    ),
    border: token(theme, ['border'], isDark ? '#262C38' : '#E2E8F0'),
    borderLight: token(theme, ['borderLight'], isDark ? '#1C2230' : '#EEF2F7'),
    surface: token(theme, ['surface'], isDark ? '#0F1218' : '#FFFFFF'),
    surfaceMuted: token(theme, ['surfaceMuted'], isDark ? '#141821' : '#F1F5F9'),
    primaryBorder: token(
      theme,
      ['primaryBorder'],
      isDark ? 'rgba(96, 165, 250, 0.42)' : 'rgba(59, 130, 246, 0.26)',
    ),
    highlightSoft: token(
      theme,
      ['coachSoft', 'primarySoft'],
      isDark ? 'rgba(59, 130, 246, 0.14)' : 'rgba(59, 130, 246, 0.07)',
    ),
    highlightBorder: token(
      theme,
      ['coachBorder', 'primaryBorder'],
      isDark ? 'rgba(96, 165, 250, 0.42)' : 'rgba(59, 130, 246, 0.26)',
    ),
  };
}

function asRecord(value: unknown): RawRecord {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as RawRecord;
  }
  return {};
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function firstText(record: RawRecord, keys: string[]): string | null {
  for (const key of keys) {
    const found = textOf(record[key]);
    if (found) {
      return found;
    }
  }
  return null;
}

function firstNumber(record: RawRecord, keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === 'string') {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && value.trim().length > 0) {
        return parsed;
      }
    }
  }
  return null;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function flagLabel(flag: string, isZh: boolean): string {
  const entry = FLAG_LABELS[flag];
  if (entry) {
    return isZh ? entry.zh : entry.en;
  }
  return flag.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function keyframeTagLabel(tag: string, isZh: boolean): string {
  const entry = KEYFRAME_TAG_LABELS[tag];
  if (entry) {
    return isZh ? entry.zh : entry.en;
  }
  return tag;
}

function describeStickingZone(
  liftFamily: string,
  heightPct: number,
  isZh: boolean,
): string {
  const family = String(liftFamily ?? '').toLowerCase();
  if (family.includes('bench') || family.includes('press')) {
    if (heightPct < 30) {
      return isZh ? '离胸初段' : 'Off Chest';
    }
    if (heightPct <= 65) {
      return isZh ? '中段过渡' : 'Mid-Range';
    }
    return isZh ? '锁定前段' : 'Near Lockout';
  }
  if (family.includes('squat')) {
    if (heightPct < 35) {
      return isZh ? '蹲底起身' : 'Out of Hole';
    }
    if (heightPct <= 65) {
      return isZh ? '过平行中段' : 'Mid-Ascent';
    }
    return isZh ? '顶部锁定' : 'Top Lockout';
  }
  if (family.includes('dead') || family.includes('hinge')) {
    if (heightPct < 35) {
      return isZh ? '离地初段' : 'Off Floor';
    }
    if (heightPct <= 68) {
      return isZh ? '过膝段' : 'Around Knees';
    }
    return isZh ? '顶髋锁定' : 'Hip Lockout';
  }
  return `${Math.round(heightPct)}%`;
}

function vlTone(vl: number | null): VLTone {
  if (vl == null) {
    return 'good';
  }
  if (vl >= 25) {
    return 'bad';
  }
  if (vl >= 15) {
    return 'warn';
  }
  return 'good';
}

function toneColor(tone: VLTone, palette: Palette): string {
  if (tone === 'bad') {
    return palette.danger;
  }
  if (tone === 'warn') {
    return palette.warning;
  }
  return palette.success;
}

function formatSeconds(ms: number | null): string {
  if (ms == null) {
    return '—';
  }
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)}s`;
  }
  return `${Math.round(ms)}ms`;
}

function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0:00.0';
  }
  const totalSeconds = ms / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  const secondsLabel = seconds < 10 ? `0${seconds.toFixed(1)}` : seconds.toFixed(1);
  return `${minutes}:${secondsLabel}`;
}

function formatNumber(value: number | null, digits: number): string {
  return value == null ? '—' : value.toFixed(digits);
}

function buildRepViews(reps: FormRepMetric[], report: FormAnalysisReport): RepView[] {
  const rawList = (reps ?? []).map((rep) => rep as unknown as RawRecord);
  const total = rawList.length;
  const overallVl = finiteOrNull(report.velocityLossPct);
  const firstRepMcv = finiteOrNull(report.firstRepMcvMs);

  const mcvs = rawList.map((raw) =>
    firstNumber(raw, [
      'mcvMs',
      'mcv',
      'meanConcentricVelocityMs',
      'concentricVelocityMs',
      'velocityMs',
    ]),
  );
  const anchorMcv =
    mcvs.find((value): value is number => value != null && value > 0) ??
    (firstRepMcv != null && firstRepMcv > 0 ? firstRepMcv : null);

  return rawList.map((raw, index) => {
    const rep = (reps ?? [])[index];
    const mcv = mcvs[index] ?? null;
    const explicitVl = firstNumber(raw, [
      'velocityLossPct',
      'vlPct',
      'vl',
      'velocityLoss',
    ]);
    const computedVl =
      mcv != null && anchorMcv != null
        ? Math.max(0, (1 - mcv / anchorMcv) * 100)
        : null;
    const syntheticVl =
      overallVl != null && total > 1 && index > 0
        ? overallVl * (index / (total - 1))
        : overallVl != null && total === 1
          ? null
          : null;
    const vlPct = explicitVl ?? computedVl ?? syntheticVl;

    const flagsRaw = raw['flags'] ?? raw['warnings'] ?? raw['flagList'];
    const flags = Array.isArray(flagsRaw)
      ? flagsRaw.filter((flag): flag is string => typeof flag === 'string')
      : [];

    return {
      rep,
      repNumber:
        firstNumber(raw, ['repNumber', 'repNo', 'rep']) ?? index + 1,
      mcvMs: mcv,
      vlPct,
      eccentricMs: firstNumber(raw, [
        'eccentricDurationMs',
        'eccentricMs',
        'eccMs',
        'eccentricTimeMs',
      ]),
      concentricMs: firstNumber(raw, [
        'concentricDurationMs',
        'concentricMs',
        'conMs',
        'concentricTimeMs',
      ]),
      depthRatio: firstNumber(raw, ['squatDepthRatio', 'depthRatio', 'depthNorm', 'depthProxy', 'depth']),
      minKneeAngleDeg: firstNumber(raw, ['minKneeAngleDeg']),
      torsoLeanDeg: firstNumber(raw, ['maxTorsoLeanDeg', 'torsoLeanDeg', 'torsoLean', 'torsoAngleDeg']),
      pauseMs: firstNumber(raw, ['benchPauseMs', 'pauseMs', 'pauseDurationMs', 'pause']),
      forearmDeviationDeg: firstNumber(raw, [
        'forearmVerticalDeviationDeg',
        'forearmDeviationDeg',
        'forearmDeviation',
        'forearmTiltDeg',
      ]),
      hipRiseRatio: firstNumber(raw, ['deadliftHipRiseRatio', 'hipRiseRatio', 'hipRise', 'hipAscentRatio']),
      lockoutHipAngleDeg: firstNumber(raw, ['lockoutHipAngleDeg', 'lockoutRatio', 'lockout']),
      stickingPointTimeMs: firstNumber(raw, [
        'stickingPointTimeMs',
        'stickingPointMs',
        'stickTimeMs',
      ]),
      stickingPointHeightPct: firstNumber(raw, [
        'stickingPointHeightPct',
        'stickingHeightPct',
        'stickingPointHeight',
      ]),
      stickingPointVelocityDropPct: firstNumber(raw, [
        'stickingPointVelocityDropPct',
        'stickingPointDropPct',
        'stickingVelocityDropPct',
        'stickingPointVelocityDrop',
      ]),
      flags,
    };
  });
}

function describeRecommendation(value: unknown, isZh: boolean): string | null {
  if (Array.isArray(value)) {
    const parts = value.map((item) => describeRecommendation(item, isZh)).filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  const direct = textOf(value);
  if (direct) {
    return direct;
  }
  if (value && typeof value === 'object') {
    const rec = value as RawRecord;
    const parts: string[] = [];
    const weight = firstNumber(rec, ['weightKg', 'weight', 'loadKg', 'load']);
    if (weight != null) {
      parts.push(`${weight} kg`);
    }
    const reps = firstNumber(rec, ['reps', 'targetReps', 'repetitions']);
    if (reps != null) {
      parts.push(`${reps} ${isZh ? '次' : 'reps'}`);
    }
    const rpe = firstNumber(rec, ['rpe', 'targetRpe', 'suggestedRpe']);
    if (rpe != null) {
      parts.push(`RPE ${rpe}`);
    }
    const rest = firstNumber(rec, ['restSec', 'restSeconds', 'rest']);
    if (rest != null) {
      parts.push(`${isZh ? '休息' : 'rest'} ${rest}s`);
    }
    const note = firstText(rec, ['note', 'summary', 'advice', 'message', 'recommendation', 'text']);
    if (note) {
      parts.push(note);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  return null;
}

function parseIssue(value: unknown, isZh: boolean): IssueView | null {
  const plain = textOf(value);
  if (plain) {
    return {
      title: flagLabel(plain, isZh),
      detail: null,
      evidence: null,
      cue: null,
      severity: 'medium',
    };
  }
  if (!value || typeof value !== 'object') {
    return null;
  }
  const raw = value as RawRecord;
  const rawTitle = firstText(raw, [
    'title',
    'label',
    'issue',
    'name',
    'flag',
    'code',
    'category',
    'summary',
    'message',
  ]);
  const detail = firstText(raw, [
    'detail',
    'description',
    'explanation',
    'note',
    'body',
    'message',
  ]);
  const titleSource = rawTitle ?? detail;
  if (!titleSource) {
    return null;
  }
  const evidence = firstText(raw, ['evidence', 'proof', 'data', 'observation', 'metric']);
  const cue = firstText(raw, ['cue', 'tip', 'fix', 'correction', 'action', 'advice', 'recommendation']);
  const severityText = (firstText(raw, ['severity', 'level', 'priority']) ?? '').toLowerCase();
  const severity: IssueSeverity =
    severityText === 'high' || severityText === 'critical' || severityText === 'severe'
      ? 'high'
      : severityText === 'medium' || severityText === 'moderate' || severityText === 'med'
        ? 'medium'
        : severityText === 'low' || severityText === 'minor' || severityText === 'info'
          ? 'low'
          : 'medium';

  return {
    title: flagLabel(titleSource, isZh),
    detail: rawTitle && detail && detail !== rawTitle ? detail : null,
    evidence,
    cue,
    severity,
  };
}

function parseFeedback(feedback: FormAiFeedback | null, isZh: boolean): FeedbackView | null {
  if (!feedback) {
    return null;
  }
  const raw = feedback as unknown as RawRecord;
  const score = firstNumber(raw, ['score', 'overallScore', 'formScore', 'rating']);
  const verdict = firstText(raw, ['verdict', 'summary', 'headline', 'overview', 'assessment']);

  const strengthsRaw = raw['strengths'] ?? raw['positives'] ?? raw['wins'];
  const strengths = Array.isArray(strengthsRaw)
    ? strengthsRaw
        .map((item) => textOf(item) ?? firstText(asRecord(item), ['text', 'label', 'title', 'summary']))
        .filter((item): item is string => Boolean(item))
    : [];

  const issuesRaw = raw['issues'] ?? raw['problems'] ?? raw['findings'] ?? raw['flags'];
  const issues = Array.isArray(issuesRaw)
    ? issuesRaw
        .map((item) => parseIssue(item, isZh))
        .filter((item): item is IssueView => item != null)
    : [];

  const rpeRationale = firstText(raw, [
    'rpeRationale',
    'rpeReason',
    'rpeExplanation',
    'rpeNote',
    'rpeJustification',
  ]);

  const nextSet = describeRecommendation(
    raw['nextSetRecommendation'] ?? raw['nextSet'] ?? raw['recommendation'],
    isZh,
  );

  return { score, verdict, strengths, issues, rpeRationale, nextSet };
}

function severityLabel(severity: IssueSeverity, isZh: boolean): string {
  if (severity === 'high') {
    return isZh ? '高' : 'High';
  }
  if (severity === 'medium') {
    return isZh ? '中' : 'Medium';
  }
  return isZh ? '低' : 'Low';
}

function scoreTone(score: number | null, palette: Palette): string {
  if (score == null) {
    return palette.textPrimary;
  }
  if (score >= 85) {
    return palette.success;
  }
  if (score >= 70) {
    return palette.warning;
  }
  return palette.danger;
}

function formatScore(score: number | null): string {
  if (score == null) {
    return '—';
  }
  return score >= 10 ? String(Math.round(score)) : score.toFixed(1);
}

interface SummaryCellProps {
  label: string;
  value: string;
  unit?: string | null;
  note?: string | null;
  palette: Palette;
}

function SummaryCell({ label, value, unit, note, palette }: SummaryCellProps) {
  return (
    <View style={styles.summaryCell}>
      <Text
        style={[styles.summaryLabel, { color: palette.textTertiary }]}
        numberOfLines={1}
      >
        {label}
      </Text>
      <View style={styles.summaryValueRow}>
        <Text
          style={[styles.summaryValue, { color: palette.textPrimary }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
        >
          {value}
        </Text>
        {unit ? (
          <Text style={[styles.summaryUnit, { color: palette.textSecondary }]}>{unit}</Text>
        ) : null}
      </View>
      <Text
        style={[styles.summaryNote, { color: palette.textTertiary }]}
        numberOfLines={1}
      >
        {note ?? ' '}
      </Text>
    </View>
  );
}

export function FormReportSection({
  report,
  keyframes,
  selectedRepNumber,
  onSelectRep,
  onSeekToTime,
  sendKeyframes,
  onToggleSendKeyframes,
  aiFeedback,
  aiLoading,
  aiError,
  aiConfigured,
  onRequestAiFeedback,
  locale,
}: FormReportSectionProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const palette = useMemo(() => buildPalette(theme, isDark), [theme, isDark]);
  const isZh = locale === 'zh';

  const t = (zh: string, en: string) => (isZh ? zh : en);

  const warnings = report.warnings;
  const hasDeadliftDirectionMismatch =
    warnings?.includes('lift_direction_mismatch_deadlift') ?? false;
  const hasTopdownDirectionMismatch =
    warnings?.includes('lift_direction_mismatch_topdown') ?? false;

  const liftDirectionBannerMessage = hasDeadliftDirectionMismatch
    ? t(
        '检测到杠铃从低位向上拉起（类似硬拉），当前分类会导致少算最后 1 次且角度失效。请将上方「动作分类」切到「硬拉」后重新点选杠铃片。',
        'Detected floor-to-top bar movement (deadlift pattern). Switch Lift Category above to Deadlift and re-tap the plate for accurate rep count & sticking points.',
      )
    : hasTopdownDirectionMismatch
      ? t(
          '检测到杠铃从高位向下移动（类似深蹲/卧推），请确认上方「动作分类」是否选择正确。',
          'Detected top-down bar movement (squat/bench pattern). Please check the Lift Category selected above.',
        )
      : null;

  const repViews = useMemo(
    () => buildRepViews(report.reps ?? [], report),
    [report],
  );
  const feedback = useMemo(() => parseFeedback(aiFeedback, isZh), [aiFeedback, isZh]);

  const lift = String(report.liftFamily ?? '').toLowerCase();
  const isSquat = lift.includes('squat');
  const isBench = lift.includes('bench') || lift.includes('press');
  const isDeadlift = lift.includes('dead') || lift.includes('hinge');
  const isGeneric = !isSquat && !isBench && !isDeadlift;

  const repCount = report.repCount ?? repViews.length;

  const depthRate = finiteOrNull(report.depthPassRate);
  const depthPassed =
    depthRate != null
      ? depthRate <= 1
        ? Math.round(depthRate * repCount)
        : Math.round(depthRate)
      : null;

  const lastRepView = repViews.length > 0 ? repViews[repViews.length - 1] : null;
  const lastMcv = finiteOrNull(report.lastRepMcvMs) ?? lastRepView?.mcvMs ?? null;
  const velocityLoss =
    finiteOrNull(report.velocityLossPct) ?? lastRepView?.vlPct ?? null;
  const calibrated = Boolean(report.calibrated);
  const suggestedRpe = finiteOrNull(report.suggestedRpe);

  const repNote =
    depthPassed != null && repCount > 0
      ? `${depthPassed}/${repCount} ${t('过平行', 'passed')}`
      : repCount > 0
        ? t('有效次数', 'valid reps')
        : t('未检测到动作', 'No reps detected');

  const secondLabel = calibrated ? t('末次 MCV', 'Last-rep MCV') : t('速度衰减', 'Velocity Loss');
  const secondValue = calibrated
    ? formatNumber(lastMcv, 2)
    : velocityLoss != null
      ? `${velocityLoss.toFixed(1)}%`
      : '—';
  const secondUnit = calibrated && lastMcv != null ? 'm/s' : null;
  const secondNote =
    calibrated && velocityLoss != null
      ? `VL ${velocityLoss.toFixed(1)}%`
      : !calibrated
        ? t('未标定杠铃片', 'No plate calibration')
        : null;

  const rpeValue = suggestedRpe != null ? suggestedRpe.toFixed(1) : '—';
  const rpeNote =
    suggestedRpe != null
      ? t('由速度衰减推算', 'From velocity loss')
      : repViews.length <= 1
        ? t('单次样本不足', 'Single rep')
        : t('数据不足', 'Not enough data');

  const barRawValues = repViews.map((view) => {
    if (view.mcvMs != null && view.mcvMs > 0) {
      return view.mcvMs;
    }
    if (view.vlPct != null) {
      return Math.max(5, 100 - view.vlPct);
    }
    return 100;
  });
  const maxBarValue = barRawValues.reduce((max, value) => (value > max ? value : max), 0) || 1;
  const barRatios = barRawValues.map((value) => Math.max(0.16, value / maxBarValue));

  const allKeyframes = keyframes ?? [];
  const keyframesToShow = sendKeyframes ? allKeyframes : [];
  const capturedCount = allKeyframes.length;
  const toggleLabel = t(
    `附带 ${capturedCount} 张压缩关键帧（不传原视频）`,
    `Attach ${capturedCount} compressed keyframes (no original video)`,
  );
  const toggleSub =
    capturedCount > 0
      ? t('关键帧仅用于动作姿态判断，可随时关闭', 'Used only for pose context — turn off anytime')
      : t('本次未捕获关键帧', 'No keyframes captured for this set');

  const aiButtonTitle = aiFeedback
    ? t('重新点评', 'Re-analyze')
    : t('生成 AI 动作复盘', 'Generate AI review');

  const renderMetricChips = (view: RepView): string[] => {
    const chips: string[] = [];
    if (isBench) {
      // Bench press: pause is the only relevant per-rep chip; no angle/torso metrics.
      if (view.pauseMs != null) {
        chips.push(`${t('停顿', 'Pause')} ${formatSeconds(view.pauseMs)}`);
      }
      return chips;
    }
    if (isSquat || isGeneric) {
      if (view.depthRatio != null) {
        const depthLabel =
          view.depthRatio >= -0.04
            ? t('过平行', 'Parallel ✓')
            : t('略浅', 'Shallow');
        chips.push(depthLabel);
      }
      if (view.minKneeAngleDeg != null) {
        chips.push(`${t('膝角', 'Knee')} ${Math.round(view.minKneeAngleDeg)}°`);
      }
      if (view.torsoLeanDeg != null) {
        chips.push(`${t('躯干', 'Torso')} ${Math.round(view.torsoLeanDeg)}°`);
      }
    }
    if (isGeneric) {
      if (view.pauseMs != null) {
        chips.push(`${t('停顿', 'Pause')} ${formatSeconds(view.pauseMs)}`);
      }
      if (view.forearmDeviationDeg != null) {
        chips.push(
          `${t('小臂', 'Forearm')} ${Math.round(view.forearmDeviationDeg)}°`,
        );
      }
    }
    if (isDeadlift || isGeneric) {
      if (view.hipRiseRatio != null) {
        chips.push(`${t('髋/肩', 'Hip/Shld')} ${view.hipRiseRatio.toFixed(2)}`);
      }
      if (view.lockoutHipAngleDeg != null) {
        chips.push(`${t('锁定', 'Lockout')} ${Math.round(view.lockoutHipAngleDeg)}°`);
      }
    }
    return chips;
  };

  const renderStickingChip = (view: RepView) => {
    if (view.stickingPointTimeMs == null || view.stickingPointHeightPct == null) {
      return null;
    }
    const timeMs = view.stickingPointTimeMs;
    const heightPct = view.stickingPointHeightPct;
    const drop = view.stickingPointVelocityDropPct;
    const zone = describeStickingZone(String(report.liftFamily ?? ''), heightPct, isZh);
    const pct = Math.round(heightPct);
    const label = isZh
      ? `粘滞点 · ${zone} ${pct}%${drop != null ? ` (降速 ${Math.round(drop)}%)` : ''} ›`
      : `Stick · ${zone} ${pct}%${drop != null ? ` (-${Math.round(drop)}%)` : ''} ›`;

    return (
      <Pressable
        onPress={(e) => {
          e?.stopPropagation?.();
          if (onSeekToTime) {
            onSeekToTime(timeMs, view.repNumber);
          } else {
            onSelectRep(view.rep);
          }
        }}
        style={[
          styles.stickingChip,
          {
            backgroundColor: palette.warningSoft,
            borderColor: palette.warning,
          },
        ]}
        accessibilityRole="button"
        accessibilityLabel={t(
          `跳转到第 ${view.repNumber} 次粘滞点`,
          `Jump to sticking point of rep ${view.repNumber}`,
        )}
      >
        <Text
          style={[styles.stickingChipText, { color: palette.warning }]}
          numberOfLines={1}
        >
          {label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.root}>
      {/* 0. Lift-direction mismatch reminder */}
      {liftDirectionBannerMessage ? (
        <View
          style={[
            styles.directionBanner,
            {
              backgroundColor: palette.warningSoft,
              borderColor: palette.warning,
            },
          ]}
          accessibilityRole="alert"
        >
          <Text
            style={[styles.directionBannerText, { color: palette.warning }]}
          >
            {liftDirectionBannerMessage}
          </Text>
        </View>
      ) : null}

      {/* 1. Summary metric strip */}
      <Card padding={spacing.lg} style={styles.summaryCard}>
        <View style={styles.summaryRow}>
          <SummaryCell
            label={t('次数', 'Reps')}
            value={`${repCount}`}
            note={repNote}
            palette={palette}
          />
          <View style={[styles.summaryDivider, { backgroundColor: palette.borderLight }]} />
          <SummaryCell
            label={secondLabel}
            value={secondValue}
            unit={secondUnit}
            note={secondNote}
            palette={palette}
          />
          <View style={[styles.summaryDivider, { backgroundColor: palette.borderLight }]} />
          <SummaryCell
            label={t('建议 RPE', 'Suggested RPE')}
            value={rpeValue}
            note={rpeNote}
            palette={palette}
          />
        </View>
      </Card>

      {/* 2. Velocity bars + rep breakdown */}
      <Card padding={spacing.lg} style={styles.blockCard}>
        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: palette.textPrimary }]}>
            {t('逐次速度与动作分解', 'Rep velocity & breakdown')}
          </Text>
          <Text style={[styles.sectionSubtitle, { color: palette.textSecondary }]}>
            {t('点击任意柱状或行，可跳转到对应视频时刻', 'Tap a bar or row to jump to that moment')}
          </Text>
        </View>

        {repViews.length > 0 ? (
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chartScrollContent}
            >
              {repViews.map((view, index) => {
                const tone = vlTone(view.vlPct);
                const color = toneColor(tone, palette);
                const selected = selectedRepNumber === view.repNumber;
                const barHeight = Math.max(14, Math.round(CHART_HEIGHT * barRatios[index]));
                return (
                  <Pressable
                    key={`bar-${view.repNumber}-${index}`}
                    onPress={() => onSelectRep(view.rep)}
                    style={[
                      styles.barColumn,
                      {
                        borderColor: selected ? color : 'transparent',
                        backgroundColor: selected ? palette.surfaceMuted : 'transparent',
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`${t('第', 'Rep')} ${view.repNumber}`}
                  >
                    <View
                      style={[
                        styles.barTrack,
                        { backgroundColor: palette.surfaceMuted },
                      ]}
                    >
                      <View
                        style={[
                          styles.barFill,
                          {
                            height: barHeight,
                            backgroundColor: color,
                            opacity: selected ? 1 : 0.82,
                          },
                        ]}
                      />
                    </View>
                    <Text
                      style={[
                        styles.barCaption,
                        {
                          color: selected ? palette.textPrimary : palette.textTertiary,
                          fontWeight: selected ? '700' : '500',
                        },
                      ]}
                    >
                      {view.repNumber}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={styles.legendRow}>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: palette.success }]} />
                <Text style={[styles.legendText, { color: palette.textTertiary }]}>
                  {'VL < 15%'}
                </Text>
              </View>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: palette.warning }]} />
                <Text style={[styles.legendText, { color: palette.textTertiary }]}>
                  {'15–24%'}
                </Text>
              </View>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: palette.danger }]} />
                <Text style={[styles.legendText, { color: palette.textTertiary }]}>
                  {'≥ 25%'}
                </Text>
              </View>
            </View>
          </>
        ) : (
          <Text style={[styles.emptyText, { color: palette.textTertiary }]}>
            {t('本次没有检测到完整动作', 'No complete reps detected in this set')}
          </Text>
        )}

        {repViews.length > 0 ? (
          <View style={styles.repList}>
            {repViews.map((view, index) => {
              const selected = selectedRepNumber === view.repNumber;
              const tone = vlTone(view.vlPct);
              const color = toneColor(tone, palette);
              const velocityLabel =
                calibrated && view.mcvMs != null
                  ? `${view.mcvMs.toFixed(2)} m/s`
                  : view.vlPct != null
                    ? `VL ${view.vlPct.toFixed(1)}%`
                    : '—';
              const tempoLabel = `${t('离心', 'Ecc')} ${formatSeconds(
                view.eccentricMs,
              )} · ${t('向心', 'Con')} ${formatSeconds(view.concentricMs)}`;
              const metricChips = renderMetricChips(view);
              const stickingChip = renderStickingChip(view);

              return (
                <Pressable
                  key={`rep-${view.repNumber}-${index}`}
                  onPress={() => onSelectRep(view.rep)}
                  style={[
                    styles.repRow,
                    {
                      backgroundColor: palette.surfaceMuted,
                      borderColor: selected ? color : 'transparent',
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                >
                  <View style={styles.repRowHeader}>
                    <View
                      style={[
                        styles.repBadge,
                        {
                          borderColor: color,
                          backgroundColor: selected ? color : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.repBadgeText,
                          { color: selected ? palette.surface : color },
                        ]}
                      >
                        {view.repNumber}
                      </Text>
                    </View>

                    <View style={styles.repMain}>
                      <Text style={[styles.repTitle, { color: palette.textPrimary }]}>
                        {t(`第 ${view.repNumber} 次`, `Rep ${view.repNumber}`)}
                      </Text>
                      <Text
                        style={[styles.repSub, { color: palette.textSecondary }]}
                        numberOfLines={1}
                      >
                        {tempoLabel}
                      </Text>
                    </View>

                    <View style={styles.repVelocity}>
                      <Text
                        style={[styles.repVelocityText, { color }]}
                        numberOfLines={1}
                      >
                        {velocityLabel}
                      </Text>
                      <Text style={[styles.repVelocitySub, { color: palette.textTertiary }]}>
                        {calibrated ? t('平均向心', 'Mean con.') : t('速度衰减', 'Vel. loss')}
                      </Text>
                    </View>
                  </View>

                  {metricChips.length > 0 ? (
                    <View style={styles.metricRow}>
                      {metricChips.map((chip, chipIndex) => (
                        <View
                          key={`metric-${view.repNumber}-${chipIndex}`}
                          style={[
                            styles.metricChip,
                            {
                              backgroundColor: palette.surface,
                            },
                          ]}
                        >
                          <Text
                            style={[styles.metricChipText, { color: palette.textSecondary }]}
                            numberOfLines={1}
                          >
                            {chip}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}

                  {stickingChip ? (
                    <View style={styles.stickingRow}>{stickingChip}</View>
                  ) : null}

                  {view.flags.length > 0 ? (
                    <View style={styles.flagRow}>
                      {view.flags.map((flag, flagIndex) => (
                        <View
                          key={`flag-${view.repNumber}-${flag}-${flagIndex}`}
                          style={[
                            styles.flagPill,
                            {
                              backgroundColor: palette.warningSoft,
                              borderColor: palette.warning,
                            },
                          ]}
                        >
                          <Text
                            style={[styles.flagPillText, { color: palette.warning }]}
                            numberOfLines={1}
                          >
                            {flagLabel(flag, isZh)}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </Card>

      {/* 3. Sticking point & keyframe snapshots */}
      {allKeyframes.length > 0 ? (
        <Card padding={spacing.lg} style={styles.keyframeCard}>
          <View style={styles.sectionHeader}>
            <Text style={[styles.sectionTitle, { color: palette.textPrimary }]}>
              {t('关键动作与粘滞点捕捉', 'Sticking Point & Keyframe Capture')}
            </Text>
            <Text style={[styles.sectionSubtitle, { color: palette.textSecondary }]}>
              {t(
                '在监测到杠铃掉速粘滞瞬间自动抓拍动作姿态，点击图片即可跳转到对应帧',
                'Captured automatically when barbell velocity drops — tap any snapshot to jump to that frame',
              )}
            </Text>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.keyframeScroll}
          >
            {allKeyframes.map((kf, index) => {
              const isSticking = kf.tag === 'sticking_point';
              const hasHeight = kf.heightPct != null;
              const zone = hasHeight
                ? describeStickingZone(String(report.liftFamily ?? ''), kf.heightPct as number, isZh)
                : null;
              const stickingSubtitle =
                isSticking && hasHeight
                  ? isZh
                    ? `${kf.repNumber ? `第 ${kf.repNumber} 次 · ` : ''}${zone} ${Math.round(
                        kf.heightPct as number,
                      )}%${
                        kf.velocityDropPct != null
                          ? ` · 降速 ${Math.round(kf.velocityDropPct)}%`
                          : ''
                      }`
                    : `${kf.repNumber ? `Rep ${kf.repNumber} · ` : ''}${zone} ${Math.round(
                        kf.heightPct as number,
                      )}%${
                        kf.velocityDropPct != null
                          ? ` · -${Math.round(kf.velocityDropPct)}%`
                          : ''
                      }`
                  : null;

              return (
                <Pressable
                  key={`kf-card-${kf.tag}-${kf.timestampMs}-${index}`}
                  onPress={() => onSeekToTime?.(kf.timestampMs, kf.repNumber ?? null)}
                  style={[
                    styles.keyframeItem,
                    {
                      backgroundColor: isSticking
                        ? palette.warningSoft
                        : palette.surfaceMuted,
                      borderColor: isSticking ? palette.warning : 'transparent',
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    `跳转到${keyframeTagLabel(kf.tag, true)}帧 ${formatClock(kf.timestampMs)}`,
                    `Jump to ${keyframeTagLabel(kf.tag, false)} frame at ${formatClock(kf.timestampMs)}`,
                  )}
                >
                  <Image
                    source={{ uri: kf.previewDataUrl }}
                    style={styles.keyframeImage}
                    resizeMode="cover"
                  />
                  <View style={styles.keyframeBadgeRow}>
                    <View
                      style={[
                        styles.keyframeBadge,
                        {
                          backgroundColor: isSticking ? palette.warning : palette.surface,
                          borderColor: isSticking ? palette.warning : palette.borderLight,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.keyframeBadgeText,
                          { color: isSticking ? palette.surface : palette.textSecondary },
                        ]}
                        numberOfLines={1}
                      >
                        {keyframeTagLabel(kf.tag, isZh)}
                      </Text>
                    </View>
                    <Text
                      style={[styles.keyframeTime, { color: palette.textTertiary }]}
                      numberOfLines={1}
                    >
                      {formatClock(kf.timestampMs)}
                    </Text>
                  </View>
                  {stickingSubtitle ? (
                    <Text
                      style={[styles.keyframeSub, { color: palette.textSecondary }]}
                      numberOfLines={2}
                    >
                      {stickingSubtitle}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </Card>
      ) : null}

      {/* 4. Gemini AI Coach */}
      <GeminiGlassCard iridescent padding={spacing.lg} style={styles.aiCard}>
        <View style={styles.aiHeader}>
          <GeminiSparkle size={22} />
          <View style={styles.aiHeaderText}>
            <Text style={[styles.aiTitle, { color: palette.textPrimary }]}>
              {t('Gemini AI 动作复盘', 'Gemini AI Form Review')}
            </Text>
            <Text style={[styles.aiSubtitle, { color: palette.textSecondary }]}>
              {t(
                '结合速度曲线与关键帧，给出下一组可执行的调整',
                'Velocity curve plus keyframes, turned into cues for your next set',
              )}
            </Text>
          </View>
        </View>

        <View style={styles.aiButtonRow}>
          <Button
            title={aiButtonTitle}
            onPress={onRequestAiFeedback}
            loading={aiLoading}
            disabled={!aiConfigured || aiLoading}
            variant="primary"
            size="md"
            fullWidth
            testID="form-ai-request-button"
          />
        </View>

        {!aiConfigured ? (
          <View
            style={[
              styles.hintBox,
              {
                backgroundColor: palette.surfaceMuted,
              },
            ]}
          >
            <Text style={[styles.hintText, { color: palette.textSecondary }]}>
              {t(
                '当前未配置 AI 服务，请先在设置中填写 API Key。',
                'AI service is not configured yet — add an API key in Settings.',
              )}
            </Text>
          </View>
        ) : null}

        <Pressable
          onPress={() => onToggleSendKeyframes(!sendKeyframes)}
          style={[
            styles.toggleRow,
            {
              backgroundColor: palette.surfaceMuted,
            },
          ]}
          accessibilityRole="switch"
          accessibilityState={{ checked: sendKeyframes }}
        >
          <View
            style={[
              styles.switchTrack,
              {
                backgroundColor: sendKeyframes ? palette.success : palette.border,
              },
            ]}
          >
            <View
              style={[
                styles.switchKnob,
                {
                  backgroundColor: palette.surface,
                  transform: [{ translateX: sendKeyframes ? 18 : 0 }],
                },
              ]}
            />
          </View>
          <View style={styles.toggleTextWrap}>
            <Text style={[styles.toggleText, { color: palette.textPrimary }]}>
              {toggleLabel}
            </Text>
            <Text style={[styles.toggleSub, { color: palette.textTertiary }]}>
              {toggleSub}
            </Text>
          </View>
        </Pressable>

        {keyframesToShow.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.thumbScroll}
          >
            {keyframesToShow.map((kf, index) => (
              <Pressable
                key={`${kf.tag}-${kf.timestampMs}-${index}`}
                onPress={() => onSeekToTime?.(kf.timestampMs, kf.repNumber ?? null)}
                style={[
                  styles.thumbWrap,
                  { backgroundColor: palette.surfaceMuted },
                ]}
                accessibilityRole="button"
                accessibilityLabel={t(
                  `跳转到${keyframeTagLabel(kf.tag, true)}帧`,
                  `Jump to ${keyframeTagLabel(kf.tag, false)} frame`,
                )}
              >
                <Image
                  source={{ uri: kf.previewDataUrl }}
                  style={styles.thumb}
                  resizeMode="cover"
                />
                <Text
                  style={[styles.thumbTag, { color: palette.textTertiary }]}
                  numberOfLines={1}
                >
                  {keyframeTagLabel(kf.tag, isZh)}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}

        {aiError ? (
          <View
            style={[
              styles.errorBanner,
              {
                backgroundColor: palette.dangerSoft,
                borderColor: palette.dangerBorder,
              },
            ]}
          >
            <Text style={[styles.errorText, { color: palette.danger }]}>{aiError}</Text>
          </View>
        ) : null}

        {feedback ? (
          <View style={styles.feedbackBlock}>
            <View style={styles.scoreRow}>
              {feedback.score != null ? (
                <View
                  style={[
                    styles.scoreBadge,
                    {
                      backgroundColor: palette.surfaceMuted,
                      borderColor: scoreTone(feedback.score, palette),
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.scoreValue,
                      { color: scoreTone(feedback.score, palette) },
                    ]}
                  >
                    {formatScore(feedback.score)}
                  </Text>
                  <Text
                    style={[
                      styles.scoreUnit,
                      { color: palette.textTertiary },
                    ]}
                  >
                    {t('分', 'pts')}
                  </Text>
                </View>
              ) : null}
              <View style={styles.verdictWrap}>
                <Text style={[styles.verdict, { color: palette.textPrimary }]}>
                  {feedback.verdict ?? t('AI 已完成点评', 'Review ready')}
                </Text>
                <Text style={[styles.verdictSub, { color: palette.textTertiary }]}>
                  {t('基于本次组内速度与姿态数据', 'Derived from this set’s velocity and pose data')}
                </Text>
              </View>
            </View>

            {feedback.strengths.length > 0 ? (
              <View style={styles.block}>
                <Text style={[styles.blockLabel, { color: palette.textTertiary }]}>
                  {t('做得好的地方', 'What worked')}
                </Text>
                <View style={styles.chipWrap}>
                  {feedback.strengths.map((item, index) => (
                    <View
                      key={`strength-${index}`}
                      style={[
                        styles.strengthChip,
                        {
                          backgroundColor: palette.successSoft,
                          borderColor: palette.success,
                        },
                      ]}
                    >
                      <Text
                        style={[styles.strengthChipText, { color: palette.success }]}
                      >
                        {item}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {feedback.issues.length > 0 ? (
              <View style={styles.block}>
                <Text style={[styles.blockLabel, { color: palette.textTertiary }]}>
                  {t('需要修正', 'To fix')}
                </Text>
                {feedback.issues.map((issue, index) => {
                  const issueColors =
                    issue.severity === 'high'
                      ? {
                          bg: palette.dangerSoft,
                          border: palette.dangerBorder,
                          accent: palette.danger,
                        }
                      : issue.severity === 'medium'
                        ? {
                            bg: palette.warningSoft,
                            border: palette.warning,
                            accent: palette.warning,
                          }
                        : {
                            bg: palette.surfaceMuted,
                            border: 'transparent',
                            accent: palette.textSecondary,
                          };
                  return (
                    <View
                      key={`issue-${index}`}
                      style={[
                        styles.issueCard,
                        { backgroundColor: issueColors.bg, borderColor: issueColors.border },
                      ]}
                    >
                      <View style={styles.issueHeader}>
                        <View
                          style={[styles.issueDot, { backgroundColor: issueColors.accent }]}
                        />
                        <Text
                          style={[styles.issueTitle, { color: palette.textPrimary }]}
                          numberOfLines={2}
                        >
                          {issue.title}
                        </Text>
                        <Text
                          style={[styles.issueSeverity, { color: issueColors.accent }]}
                        >
                          {severityLabel(issue.severity, isZh)}
                        </Text>
                      </View>

                      {issue.detail ? (
                        <Text style={[styles.issueDetail, { color: palette.textSecondary }]}>
                          {issue.detail}
                        </Text>
                      ) : null}

                      {issue.evidence ? (
                        <Text style={[styles.issueLine, { color: palette.textSecondary }]}>
                          <Text style={[styles.issueLineLabel, { color: palette.textTertiary }]}>
                            {t('证据 · ', 'Evidence · ')}
                          </Text>
                          {issue.evidence}
                        </Text>
                      ) : null}

                      {issue.cue ? (
                        <Text style={[styles.issueLine, { color: palette.textPrimary }]}>
                          <Text style={[styles.issueLineLabel, { color: palette.textTertiary }]}>
                            {t('提示 · ', 'Cue · ')}
                          </Text>
                          {issue.cue}
                        </Text>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}

            {feedback.rpeRationale ? (
              <View
                style={[
                  styles.noteBox,
                  {
                    backgroundColor: palette.surfaceMuted,
                  },
                ]}
              >
                <Text style={[styles.noteLabel, { color: palette.textTertiary }]}>
                  {t('RPE 依据', 'RPE rationale')}
                </Text>
                <Text style={[styles.noteText, { color: palette.textSecondary }]}>
                  {feedback.rpeRationale}
                </Text>
              </View>
            ) : null}

            {feedback.nextSet ? (
              <View
                style={[
                  styles.nextSetBox,
                  {
                    backgroundColor: palette.highlightSoft,
                    borderColor: palette.highlightBorder,
                  },
                ]}
              >
                <Text style={[styles.noteLabel, { color: palette.textTertiary }]}>
                  {t('下一组建议', 'Next set')}
                </Text>
                <Text style={[styles.nextSetText, { color: palette.textPrimary }]}>
                  {feedback.nextSet}
                </Text>
              </View>
            ) : null}
          </View>
        ) : !aiLoading && aiConfigured && !aiError ? (
          <View
            style={[
              styles.hintBox,
              {
                backgroundColor: palette.surfaceMuted,
              },
            ]}
          >
            <Text style={[styles.hintText, { color: palette.textSecondary }]}>
              {t(
                '点击上方按钮，让 Gemini 结合速度曲线与关键帧点评这一组动作。',
                'Tap the button above to let Gemini review this set with your velocity curve and keyframes.',
              )}
            </Text>
          </View>
        ) : null}
      </GeminiGlassCard>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: spacing.lg,
  },

  /* Lift direction mismatch reminder */
  directionBanner: {
    borderRadius: radius.md,
    borderWidth: 1.5,
    padding: spacing.md,
  },
  directionBannerText: {
    ...typography.footnote,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 18,
  },

  /* Summary strip */
  summaryCard: {
    borderRadius: radius.xl,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  summaryCell: {
    flex: 1,
    gap: 4,
  },
  summaryDivider: {
    width: 1,
    alignSelf: 'stretch',
    marginHorizontal: spacing.md,
  },
  summaryLabel: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  summaryValueRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  summaryValue: {
    ...typography.headline,
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
    fontVariant: ['tabular-nums'],
  },
  summaryUnit: {
    ...typography.footnote,
    fontSize: 12,
    fontWeight: '600',
    marginLeft: 4,
    marginBottom: 3,
  },
  summaryNote: {
    ...typography.footnote,
    fontSize: 11,
  },

  /* Chart + reps */
  blockCard: {
    gap: spacing.md,
  },
  sectionHeader: {
    gap: 2,
  },
  sectionTitle: {
    ...typography.subhead,
    fontWeight: '700',
  },
  sectionSubtitle: {
    ...typography.footnote,
    fontSize: 12,
    lineHeight: 17,
  },
  chartScrollContent: {
    alignItems: 'flex-end',
    paddingRight: spacing.md,
  },
  barColumn: {
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingVertical: 4,
    marginRight: 6,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  barTrack: {
    width: 18,
    height: CHART_HEIGHT,
    borderRadius: radius.sm,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  barFill: {
    width: '100%',
    borderRadius: radius.sm,
  },
  barCaption: {
    ...typography.footnote,
    fontSize: 11,
    marginTop: 6,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: radius.full,
  },
  legendText: {
    ...typography.footnote,
    fontSize: 11,
  },
  emptyText: {
    ...typography.footnote,
    fontSize: 12,
  },
  repList: {
    gap: spacing.sm,
  },
  repRow: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing.md,
    gap: spacing.sm,
  },
  repRowHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  repBadge: {
    width: 30,
    height: 30,
    borderRadius: radius.full,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  repBadgeText: {
    ...typography.footnote,
    fontSize: 12,
    fontWeight: '700',
  },
  repMain: {
    flex: 1,
    gap: 2,
  },
  repTitle: {
    ...typography.subhead,
    fontSize: 14,
    fontWeight: '700',
  },
  repSub: {
    ...typography.footnote,
    fontSize: 11,
  },
  repVelocity: {
    alignItems: 'flex-end',
    gap: 2,
  },
  repVelocityText: {
    ...typography.footnote,
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  repVelocitySub: {
    ...typography.footnote,
    fontSize: 11,
  },
  metricRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  metricChip: {
    borderRadius: radius.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    maxWidth: '100%',
  },
  metricChipText: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '600',
  },
  stickingRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  stickingChip: {
    minHeight: 36,
    justifyContent: 'center',
    borderRadius: radius.sm,
    borderWidth: 1.5,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    maxWidth: '100%',
    flexShrink: 1,
  },
  stickingChipText: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '700',
    flexShrink: 1,
  },
  flagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  flagPill: {
    borderRadius: radius.xs,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    maxWidth: '100%',
  },
  flagPillText: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '600',
  },

  /* Sticking point & keyframe snapshots */
  keyframeCard: {
    gap: spacing.md,
  },
  keyframeScroll: {
    gap: spacing.md,
    paddingRight: spacing.md,
  },
  keyframeItem: {
    width: 140,
    borderRadius: radius.md,
    borderWidth: 1.5,
    padding: spacing.sm,
    gap: 6,
  },
  keyframeImage: {
    width: '100%',
    height: 120,
    borderRadius: radius.sm,
  },
  keyframeBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  keyframeBadge: {
    borderRadius: radius.xs,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  keyframeBadgeText: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '700',
  },
  keyframeTime: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  keyframeSub: {
    ...typography.footnote,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },

  /* AI coach card */
  aiCard: {
    gap: spacing.md,
  },
  aiHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  aiHeaderText: {
    flex: 1,
    gap: 2,
  },
  aiTitle: {
    ...typography.headline,
    fontSize: 16,
    fontWeight: '700',
  },
  aiSubtitle: {
    ...typography.footnote,
    fontSize: 12,
    lineHeight: 17,
  },
  aiButtonRow: {
    flexDirection: 'row',
  },
  toggleRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  switchTrack: {
    width: 42,
    height: 24,
    borderRadius: radius.full,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  switchKnob: {
    width: 20,
    height: 20,
    borderRadius: radius.full,
  },
  toggleTextWrap: {
    flex: 1,
    gap: 2,
  },
  toggleText: {
    ...typography.footnote,
    fontSize: 13,
    fontWeight: '600',
  },
  toggleSub: {
    ...typography.footnote,
    fontSize: 11,
  },
  thumbScroll: {
    gap: spacing.sm,
    paddingRight: spacing.md,
  },
  thumbWrap: {
    width: 62,
    borderRadius: radius.md,
    padding: 4,
    alignItems: 'center',
    gap: 4,
  },
  thumb: {
    width: 52,
    height: 52,
    borderRadius: radius.sm,
  },
  thumbTag: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '600',
  },
  errorBanner: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing.md,
  },
  errorText: {
    ...typography.footnote,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  hintBox: {
    borderRadius: radius.md,
    padding: spacing.md,
  },
  hintText: {
    ...typography.footnote,
    fontSize: 12,
    lineHeight: 17,
  },
  feedbackBlock: {
    gap: spacing.md,
  },
  scoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  scoreBadge: {
    minWidth: 62,
    borderRadius: radius.md,
    borderWidth: 1.5,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scoreValue: {
    ...typography.headline,
    fontSize: 22,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  scoreUnit: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '600',
  },
  verdictWrap: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  verdict: {
    ...typography.subhead,
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 20,
  },
  verdictSub: {
    ...typography.footnote,
    fontSize: 11,
  },
  block: {
    gap: spacing.sm,
  },
  blockLabel: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  chipWrap: {
    width: '100%',
    gap: spacing.sm,
  },
  strengthChip: {
    width: '100%',
    maxWidth: '100%',
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  strengthChipText: {
    ...typography.footnote,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 18,
    flexShrink: 1,
  },
  issueCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing.md,
    gap: 6,
  },
  issueHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  issueDot: {
    width: 8,
    height: 8,
    borderRadius: radius.full,
  },
  issueTitle: {
    ...typography.subhead,
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  issueSeverity: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '700',
  },
  issueDetail: {
    ...typography.footnote,
    fontSize: 12,
    lineHeight: 18,
  },
  issueLine: {
    ...typography.footnote,
    fontSize: 12,
    lineHeight: 18,
  },
  issueLineLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  noteBox: {
    borderRadius: radius.md,
    padding: spacing.md,
    gap: 4,
  },
  noteLabel: {
    ...typography.footnote,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  noteText: {
    ...typography.footnote,
    fontSize: 12,
    lineHeight: 18,
  },
  nextSetBox: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing.md,
    gap: 4,
  },
  nextSetText: {
    ...typography.subhead,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 19,
  },
});

export default FormReportSection;
