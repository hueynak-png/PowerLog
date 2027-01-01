import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Path } from 'react-native-svg';

import { AnimatedDialog, SheetHeader } from '@/src/components/ui';
import { getExerciseMedia } from '@/src/data/exerciseMedia';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

type Media = { posterUrl?: string; videoUrl?: string } | null;

type ExerciseMediaThumbProps = {
  nameEn?: string;
  liftFamily?: string;
  size?: number;
  onPress?: () => void;
  showPlayBadge?: boolean;
};

type ExerciseDemoModalProps = {
  visible: boolean;
  onClose: () => void;
  nameEn: string;
  nameZh?: string;
  liftFamily?: string;
  muscleTags?: string[];
};

function useMedia(nameEn?: string, liftFamily?: string): Media {
  return (getExerciseMedia(nameEn, liftFamily) as Media) ?? null;
}

function monogram(nameEn?: string): string {
  return nameEn?.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'EX';
}

export function ExerciseMediaThumb({
  nameEn,
  liftFamily,
  size = 48,
  onPress,
  showPlayBadge = false,
}: ExerciseMediaThumbProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const theme = useThemeColors();
  const media = useMedia(nameEn, liftFamily);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);

  useEffect(() => {
    setImgError(false);
    setImgLoaded(false);
  }, [media?.posterUrl]);

  const canShowImage = Platform.OS === 'web' && !!media && !imgError;

  const box = (
    <View
      style={[
        styles.thumbBox,
        {
          width: size,
          height: size,
          backgroundColor: theme.surfaceMuted,
          borderColor: theme.borderLight,
        },
      ]}
    >
      {!canShowImage || !imgLoaded ? (
        <Text
          style={{
            fontSize: Math.max(12, Math.round(size * 0.3)),
            fontWeight: '700',
            color: theme.textSecondary,
          }}
        >
          {monogram(nameEn)}
        </Text>
      ) : null}

      {canShowImage
        ? React.createElement('img', {
            src: media?.posterUrl,
            alt: nameEn ?? 'exercise',
            loading: 'lazy',
            decoding: 'async',
            onLoad: () => setImgLoaded(true),
            onError: () => {
              setImgError(true);
              setImgLoaded(false);
            },
            style: {
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
              opacity: imgLoaded ? 1 : 0,
              transition: 'opacity 160ms ease',
            },
          })
        : null}

      {showPlayBadge && media && !imgError && (Platform.OS !== 'web' || imgLoaded) ? (
        <View style={styles.playBadge}>
          <Svg width={10} height={10} viewBox="0 0 12 12">
            <Path d="M3.5 2.4 9.6 6 3.5 9.6V2.4Z" fill="#FFFFFF" />
          </Svg>
        </View>
      ) : null}
    </View>
  );

  if (!onPress) {
    return box;
  }

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={isZh ? '查看 3D 动作演示' : 'View 3D exercise demo'}
    >
      {box}
    </Pressable>
  );
}

export function ExerciseDemoModal({
  visible,
  onClose,
  nameEn,
  nameZh,
  liftFamily,
  muscleTags,
}: ExerciseDemoModalProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const theme = useThemeColors();
  const media = useMedia(nameEn, liftFamily);
  const [videoError, setVideoError] = useState(false);

  useEffect(() => {
    setVideoError(false);
  }, [visible, media?.videoUrl]);

  const canPlay = Platform.OS === 'web' && !!media && !videoError;
  const primaryTitle = isZh ? (nameZh || nameEn) : (nameEn || nameZh || '');
  const secondarySubtitle =
    isZh && nameEn && nameEn !== primaryTitle
      ? nameEn
      : !isZh && nameZh && nameZh !== primaryTitle
        ? nameZh
        : undefined;
  const tags = (muscleTags ?? []).filter(Boolean);

  return (
    <AnimatedDialog visible={visible} onClose={onClose} contentStyle={styles.modalContent}>
      <SheetHeader
        title={primaryTitle}
        subtitle={secondarySubtitle}
        onClose={onClose}
        style={styles.modalHeader}
      />

      <View style={styles.videoFrame}>
        {canPlay
          ? React.createElement('video', {
              src: media?.videoUrl,
              poster: media?.posterUrl,
              autoPlay: true,
              loop: true,
              muted: true,
              playsInline: true,
              controls: true,
              onError: () => setVideoError(true),
              style: {
                width: '100%',
                height: '100%',
                objectFit: 'contain',
                display: 'block',
                backgroundColor: '#111317',
              },
            })
          : (
            <Text style={styles.offlineText}>
              {isZh ? '离线或暂不支持播放 3D 演示' : '3D demo unavailable offline'}
            </Text>
          )}
      </View>

      {tags.length > 0 ? (
        <View style={styles.tagsRow}>
          {tags.map((tag) => (
            <View
              key={tag}
              style={[
                styles.tagChip,
                {
                  borderColor: theme.borderLight,
                  backgroundColor: theme.surfaceMuted,
                },
              ]}
            >
              <Text style={[styles.tagText, { color: theme.textSecondary }]}>{tag}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {media ? (
        <Text style={[styles.attribution, { color: theme.textTertiary }]}>
          {isZh
            ? '3D 动作预览由 MoveKit 提供 · 个人训练评估使用'
            : '3D exercise preview powered by MoveKit · Personal training use'}
        </Text>
      ) : null}
    </AnimatedDialog>
  );
}

const styles = StyleSheet.create({
  thumbBox: {
    position: 'relative',
    borderRadius: radius.md,
    borderWidth: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBadge: {
    position: 'absolute',
    right: spacing.xs,
    bottom: spacing.xs,
    width: 18,
    height: 18,
    borderRadius: radius.full,
    backgroundColor: 'rgba(17,19,23,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalContent: {
    padding: spacing.lg,
  },
  modalHeader: {
    paddingHorizontal: 0,
    paddingBottom: 0,
  },
  videoFrame: {
    height: 220,
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: '#111317',
    marginTop: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  offlineText: {
    ...typography.footnote,
    color: '#9AA3AE',
    textAlign: 'center',
    paddingHorizontal: spacing.xl,
  },
  tagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  tagChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.xs,
    borderWidth: 1,
  },
  tagText: {
    fontSize: 12,
    fontWeight: '500',
  },
  attribution: {
    ...typography.caption,
    marginTop: spacing.sm,
  },
});
