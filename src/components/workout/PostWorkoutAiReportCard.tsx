import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import type {
  DailyAdjustmentAction,
  DailyReadinessTag,
  NormalizedDailyAnalysis,
  NormalizedDailyAnalysisLegacy,
  NormalizedDailyAnalysisV2,
} from '@/src/lib/aiReportNormalizer';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface PostWorkoutAiReportCardProps {
  analysis: NormalizedDailyAnalysis | null;
  loading: boolean;
  streamChars: number;
  error: string | null;
  canRetry: boolean;
  onReanalyze: () => void;
}

interface Tone {
  fg: string;
  bg: string;
}

interface ScoreItem {
  key: string;
  label: string;
  value: number;
}

const chunk = <T,>(items: T[], size: number): T[][] => {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
};

/** 0–10 分值 → 进度条填充百分比（下限 10%，上限 100%） */
const barWidth = (value: number): `${number}%` =>
  `${Math.min(100, Math.max(10, value * 10))}%` as `${number}%`;

export function PostWorkoutAiReportCard({
  analysis,
  loading,
  streamChars,
  error,
  canRetry,
  onReanalyze,
}: PostWorkoutAiReportCardProps) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();

  const readinessTones: Record<
    DailyReadinessTag,
    { labelKey: string; tone: Tone }
  > = {
    on_track: {
      labelKey: 'workoutSummary.readinessOnTrack',
      tone: { fg: colors.success, bg: colors.successSoft },
    },
    conservative: {
      labelKey: 'workoutSummary.readinessConservative',
      tone: { fg: colors.primary, bg: colors.primarySoft },
    },
    fatigue_warning: {
      labelKey: 'workoutSummary.readinessFatigueWarning',
      tone: { fg: colors.warning, bg: colors.warningSoft },
    },
    deload_executed: {
      labelKey: 'workoutSummary.readinessDeloadExecuted',
      tone: { fg: colors.recovery, bg: colors.successSoft },
    },
  };

  const actionTones: Record<
    DailyAdjustmentAction,
    { labelKey: string; tone: Tone }
  > = {
    increase: {
      labelKey: 'workoutSummary.actionIncrease',
      tone: { fg: colors.success, bg: colors.successSoft },
    },
    reduce: {
      labelKey: 'workoutSummary.actionReduce',
      tone: { fg: colors.warning, bg: colors.warningSoft },
    },
    swap: {
      labelKey: 'workoutSummary.actionSwap',
      tone: { fg: colors.coach, bg: colors.coachSoft },
    },
    hold: {
      labelKey: 'workoutSummary.actionHold',
      tone: { fg: colors.textSecondary, bg: colors.surfaceMuted },
    },
  };

  const scoreTone = (value: number): string =>
    value >= 8
      ? colors.success
      : value >= 6
        ? colors.primary
        : colors.warning;

  const rowDivider = {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderLight,
  };

  const sectionTitle = (text: string) => (
    <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
      {text}
    </Text>
  );

  const renderTopBar = (pill?: { labelKey: string; tone: Tone }) => (
    <View style={styles.topBar}>
      <View style={styles.topBarLeft}>
        <View style={[styles.coachPill, { backgroundColor: colors.coach }]}>
          <Text style={styles.coachPillText}>
            {t('workoutSummary.coachVerdict')}
          </Text>
        </View>
        {pill ? (
          <View style={[styles.tagPill, { backgroundColor: pill.tone.bg }]}>
            <View style={[styles.tagDot, { backgroundColor: pill.tone.fg }]} />
            <Text style={[styles.tagPillText, { color: pill.tone.fg }]}>
              {t(pill.labelKey)}
            </Text>
          </View>
        ) : null}
      </View>
      <Button
        title={loading ? t('workoutSummary.analyzing') : t('workout.reAnalyze')}
        size="sm"
        variant="secondary"
        onPress={onReanalyze}
        disabled={loading || !canRetry}
      />
    </View>
  );

  const renderVerdict = (text: string) => (
    <View
      style={[
        styles.whiteCard,
        styles.verdictCard,
        { backgroundColor: colors.surface, borderColor: colors.borderLight },
      ]}
    >
      <Text style={[styles.verdictText, { color: colors.textPrimary }]}>
        {text}
      </Text>
    </View>
  );

  const renderScoreGrid = (items: ScoreItem[]) => (
    <View style={styles.scoreGrid}>
      {chunk(items, 3).map((row, rowIndex) => (
        <View key={`score-row-${rowIndex}`} style={styles.scoreRow}>
          {row.map((item) => {
            const tone = scoreTone(item.value);
            return (
              <View
                key={item.key}
                style={[
                  styles.scoreTile,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.borderLight,
                  },
                ]}
              >
                <View style={styles.scoreValueRow}>
                  <Text style={[styles.scoreValue, { color: tone }]}>
                    {item.value}
                  </Text>
                  <Text
                    style={[styles.scoreSuffix, { color: colors.textTertiary }]}
                  >
                    /10
                  </Text>
                </View>
                <View
                  style={[
                    styles.scoreTrack,
                    { backgroundColor: colors.surfaceMuted },
                  ]}
                >
                  <View
                    style={[
                      styles.scoreFill,
                      { width: barWidth(item.value), backgroundColor: tone },
                    ]}
                  />
                </View>
                <Text
                  style={[styles.scoreLabel, { color: colors.textSecondary }]}
                  numberOfLines={1}
                >
                  {item.label}
                </Text>
              </View>
            );
          })}
          {Array.from({ length: 3 - row.length }).map((_, index) => (
            <View key={`score-spacer-${index}`} style={styles.scoreSpacer} />
          ))}
        </View>
      ))}
    </View>
  );

  const renderV2 = (data: NormalizedDailyAnalysisV2) => {
    const scores: ScoreItem[] = [
      {
        key: 'execution',
        label: t('workoutSummary.scoreExecution'),
        value: data.scores.execution,
      },
      {
        key: 'stimulus',
        label: t('workoutSummary.scoreStimulus'),
        value: data.scores.stimulus,
      },
      {
        key: 'safetyAndFatigue',
        label: t('workoutSummary.scoreSafety'),
        value: data.scores.safetyAndFatigue,
      },
    ];

    return (
      <View style={styles.content}>
        {renderTopBar(readinessTones[data.readinessTag])}

        {data.verdict ? renderVerdict(data.verdict) : null}

        {renderScoreGrid(scores)}

        {data.liftHighlights.length > 0 ? (
          <View>
            {sectionTitle(t('workoutSummary.liftHighlights'))}
            <View
              style={[
                styles.groupCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.borderLight,
                },
              ]}
            >
              {data.liftHighlights.map((item, index) => (
                <View
                  key={`${item.lift}-${index}`}
                  style={[styles.groupRow, index > 0 && rowDivider]}
                >
                  <View style={styles.liftHeader}>
                    <View
                      style={[styles.dot, { backgroundColor: colors.primary }]}
                    />
                    <Text
                      style={[styles.liftName, { color: colors.textPrimary }]}
                      numberOfLines={2}
                    >
                      {item.lift}
                    </Text>
                  </View>
                  {item.note ? (
                    <Text
                      style={[styles.liftNote, { color: colors.textSecondary }]}
                    >
                      {item.note}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {data.trainingQuality ? (
          <View>
            {sectionTitle(t('workoutSummary.trainingQuality'))}
            <View
              style={[
                styles.whiteCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.borderLight,
                },
              ]}
            >
              <Text style={[styles.bodyText, { color: colors.textPrimary }]}>
                {data.trainingQuality}
              </Text>
            </View>
          </View>
        ) : null}

        {data.fatigueAndRisk ? (
          <View
            style={[
              styles.tintCard,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warningBorder,
              },
            ]}
          >
            <View style={styles.inlineTitle}>
              <View
                style={[styles.dotLg, { backgroundColor: colors.warning }]}
              />
              <Text
                style={[styles.inlineTitleText, { color: colors.warning }]}
              >
                {t('workoutSummary.fatigueAndRisk')}
              </Text>
            </View>
            <Text style={[styles.riskText, { color: colors.textPrimary }]}>
              {data.fatigueAndRisk}
            </Text>
          </View>
        ) : null}

        {data.nextSessionAdjustments.length > 0 ? (
          <View>
            {sectionTitle(t('workoutSummary.nextAdjustment'))}
            <View
              style={[
                styles.groupCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.borderLight,
                },
              ]}
            >
              {data.nextSessionAdjustments.map((item, index) => {
                const action = actionTones[item.action];
                return (
                  <View
                    key={`${item.exercise}-${index}`}
                    style={[styles.adjustRow, index > 0 && rowDivider]}
                  >
                    <View style={styles.adjustHeader}>
                      <Text
                        style={[
                          styles.adjustExercise,
                          { color: colors.textPrimary },
                        ]}
                      >
                        {item.exercise}
                      </Text>
                      <View
                        style={[
                          styles.actionPill,
                          { backgroundColor: action.tone.bg },
                        ]}
                      >
                        <Text
                          style={[
                            styles.actionPillText,
                            { color: action.tone.fg },
                          ]}
                        >
                          {t(action.labelKey)}
                        </Text>
                      </View>
                    </View>
                    {item.prescription ? (
                      <Text
                        style={[styles.prescription, { color: colors.primary }]}
                      >
                        {item.prescription}
                      </Text>
                    ) : null}
                    {item.reason ? (
                      <Text
                        style={[styles.reason, { color: colors.textSecondary }]}
                      >
                        {item.reason}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {data.nextFocus ? (
          <View
            style={[
              styles.tintCard,
              {
                backgroundColor: colors.primarySoft,
                borderColor: colors.primaryBorder,
              },
            ]}
          >
            <View style={styles.inlineTitle}>
              <View
                style={[styles.dot, { backgroundColor: colors.primary }]}
              />
              <Text
                style={[styles.inlineTitleText, { color: colors.primary }]}
              >
                {t('workoutSummary.nextFocus')}
              </Text>
            </View>
            <Text style={[styles.focusText, { color: colors.textPrimary }]}>
              {data.nextFocus}
            </Text>
          </View>
        ) : null}
      </View>
    );
  };

  const renderV1 = (data: NormalizedDailyAnalysisLegacy) => {
    const scores: ScoreItem[] = [
      {
        key: 'completion',
        label: t('workoutSummary.completenessAnalysis'),
        value: data.scores.completion,
      },
      {
        key: 'stimulusEffectiveness',
        label: t('workoutSummary.trainingStimulus'),
        value: data.scores.stimulusEffectiveness,
      },
      {
        key: 'intensityRationality',
        label: t('workoutSummary.intensityJudgment'),
        value: data.scores.intensityRationality,
      },
      {
        key: 'fatigueControl',
        label: t('workoutSummary.fatigueAndRisk'),
        value: data.scores.fatigueControl,
      },
      {
        key: 'exerciseStructure',
        label: t('workoutSummary.structuredSummary'),
        value: data.scores.exerciseStructure,
      },
    ];

    const paragraphs = [
      {
        key: 'completionAnalysis',
        label: t('workoutSummary.completenessAnalysis'),
        body: data.completionAnalysis,
      },
      {
        key: 'stimulusAnalysis',
        label: t('workoutSummary.trainingStimulus'),
        body: data.stimulusAnalysis,
      },
      {
        key: 'intensityAnalysis',
        label: t('workoutSummary.intensityJudgment'),
        body: data.intensityAnalysis,
      },
      {
        key: 'fatigueAndRiskAnalysis',
        label: t('workoutSummary.fatigueAndRisk'),
        body: data.fatigueAndRiskAnalysis,
      },
      {
        key: 'goalMatchAnalysis',
        label: t('workoutSummary.goalMatch'),
        body: data.goalMatchAnalysis,
      },
    ].filter((paragraph) => paragraph.body.length > 0);

    const summary = data.structuredSummary;
    const summaryRows = [
      {
        key: 'goal',
        label: t('workoutSummary.goal'),
        value: summary.identifiedGoal,
      },
      {
        key: 'sets',
        label: t('workoutSummary.effectiveSets'),
        value: summary.effectiveSets > 0 ? String(summary.effectiveSets) : '',
      },
      {
        key: 'focus',
        label: t('workoutSummary.nextFocus'),
        value: summary.nextFocus,
      },
    ].filter((row) => row.value.length > 0);
    const libraryNote = summary.libraryNote;
    const hasSummary = summaryRows.length > 0 || Boolean(libraryNote);

    return (
      <View style={styles.content}>
        {renderTopBar()}

        {data.oneLineConclusion ? renderVerdict(data.oneLineConclusion) : null}

        {renderScoreGrid(scores)}

        {paragraphs.map((paragraph) => (
          <View key={paragraph.key}>
            {sectionTitle(paragraph.label)}
            <View
              style={[
                styles.whiteCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.borderLight,
                },
              ]}
            >
              <Text style={[styles.bodyText, { color: colors.textPrimary }]}>
                {paragraph.body}
              </Text>
            </View>
          </View>
        ))}

        {data.nextSessionAdjustments.length > 0 ? (
          <View>
            {sectionTitle(t('workoutSummary.nextAdjustment'))}
            <View
              style={[
                styles.groupCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.borderLight,
                },
              ]}
            >
              {data.nextSessionAdjustments.map((item, index) => (
                <View
                  key={`${item.exercise}-${index}`}
                  style={[styles.adjustRow, index > 0 && rowDivider]}
                >
                  {item.exercise ? (
                    <Text
                      style={[
                        styles.adjustExercise,
                        { color: colors.textPrimary },
                      ]}
                    >
                      {item.exercise}
                    </Text>
                  ) : null}
                  {item.recommendation ? (
                    <Text
                      style={[styles.prescription, { color: colors.primary }]}
                    >
                      {item.recommendation}
                    </Text>
                  ) : null}
                  {item.reason ? (
                    <Text
                      style={[styles.reason, { color: colors.textSecondary }]}
                    >
                      {item.reason}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {hasSummary ? (
          <View>
            {sectionTitle(t('workoutSummary.structuredSummary'))}
            <View
              style={[
                styles.groupCard,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.borderLight,
                },
              ]}
            >
              {summaryRows.map((row, index) => (
                <View
                  key={row.key}
                  style={[styles.groupRow, index > 0 && rowDivider]}
                >
                  <Text
                    style={[styles.metaLabel, { color: colors.textTertiary }]}
                  >
                    {row.label}
                  </Text>
                  <Text style={[styles.bodyText, { color: colors.textPrimary }]}>
                    {row.value}
                  </Text>
                </View>
              ))}
              {libraryNote ? (
                <View
                  style={[
                    styles.groupRow,
                    summaryRows.length > 0 && rowDivider,
                  ]}
                >
                  <Text
                    style={[styles.bodyText, { color: colors.textSecondary }]}
                  >
                    {libraryNote}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    );
  };

  if (loading) {
    const isChinese = (i18n.language ?? '').toLowerCase().startsWith('zh');
    const loadingText =
      streamChars > 0
        ? isChinese
          ? `AI 实时分析中 · 已接收 ${streamChars} 字…`
          : `Streaming AI analysis · ${streamChars} chars…`
        : t('workoutSummary.aiAnalyzing');

    return (
      <Card variant="coach" style={styles.card}>
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
            {loadingText}
          </Text>
        </View>
      </Card>
    );
  }

  if (error) {
    const notConfigured = error === 'AI service not configured';
    const message = notConfigured
      ? t('common.aiNotConfiguredSetup')
      : `${t('common.aiUnavailable')}: ${error}`;

    return (
      <Card variant="coach" style={styles.card}>
        <View
          style={[
            styles.errorBox,
            {
              backgroundColor: colors.dangerSoft,
              borderColor: colors.dangerBorder,
            },
          ]}
        >
          <Text style={[styles.errorText, { color: colors.danger }]}>
            {message}
          </Text>
        </View>
        {!notConfigured && canRetry ? (
          <View style={styles.errorActions}>
            <Button
              title={
                (i18n.language ?? '').toLowerCase().startsWith('zh')
                  ? '重试分析'
                  : 'Retry Analysis'
              }
              size="sm"
              variant="secondary"
              onPress={onReanalyze}
              disabled={loading || !canRetry}
            />
          </View>
        ) : null}
      </Card>
    );
  }

  if (!analysis) {
    return (
      <Card variant="coach" style={styles.card}>
        <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
          {t('workoutSummary.aiNotConfiguredLocal')}
        </Text>
      </Card>
    );
  }

  return (
    <Card variant="coach" style={styles.card}>
      {analysis.schemaVersion === 2 ? renderV2(analysis) : renderV1(analysis)}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.lg,
  },
  content: {
    gap: spacing.lg,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  loadingText: {
    ...typography.body,
    flexShrink: 1,
  },
  errorBox: {
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  errorText: {
    ...typography.subhead,
    lineHeight: 21,
  },
  errorActions: {
    marginTop: spacing.sm,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  emptyText: {
    ...typography.subhead,
    lineHeight: 21,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  topBarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    flexShrink: 1,
  },
  coachPill: {
    borderRadius: radius.xs,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  coachPillText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.2,
    color: '#FFFFFF',
  },
  tagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radius.xs,
    paddingVertical: 4,
    paddingHorizontal: 9,
  },
  tagPillText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  tagDot: {
    width: 6,
    height: 6,
    borderRadius: radius.full,
  },
  whiteCard: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 14,
  },
  verdictCard: {
    padding: spacing.lg,
  },
  verdictText: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: '600',
  },
  scoreGrid: {
    gap: spacing.sm,
  },
  scoreRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  scoreTile: {
    flex: 1,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingVertical: 12,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  scoreSpacer: {
    flex: 1,
  },
  scoreValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
  },
  scoreValue: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  scoreSuffix: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    marginLeft: 2,
  },
  scoreTrack: {
    width: '100%',
    height: 3,
    borderRadius: radius.xs,
    overflow: 'hidden',
  },
  scoreFill: {
    height: '100%',
    borderRadius: radius.xs,
  },
  scoreLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  sectionTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.3,
    paddingHorizontal: 4,
    marginBottom: 6,
  },
  groupCard: {
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  groupRow: {
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  liftHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: radius.full,
  },
  dotLg: {
    width: 7,
    height: 7,
    borderRadius: radius.full,
  },
  liftName: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
    flexShrink: 1,
  },
  liftNote: {
    fontSize: 13.5,
    lineHeight: 20,
    marginTop: 4,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 22,
  },
  tintCard: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 14,
  },
  inlineTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inlineTitleText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  riskText: {
    fontSize: 14,
    lineHeight: 22,
    marginTop: 6,
  },
  focusText: {
    fontSize: 14,
    lineHeight: 21,
    fontWeight: '600',
    marginTop: 5,
  },
  adjustRow: {
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  adjustHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  adjustExercise: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
    flexShrink: 1,
  },
  actionPill: {
    borderRadius: radius.xs,
    paddingVertical: 3,
    paddingHorizontal: 9,
  },
  actionPillText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  prescription: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    marginTop: 4,
  },
  reason: {
    fontSize: 12.5,
    lineHeight: 18,
    marginTop: 3,
  },
  metaLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    marginBottom: 2,
  },
});
