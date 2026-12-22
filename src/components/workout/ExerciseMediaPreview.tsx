import React, { useEffect, useState } from 'react';
import { Modal, Platform, Pressable, Text, View } from 'react-native';
import { useThemeColors } from '@/src/theme/colors';
import { getExerciseMedia } from '@/src/data/exerciseMedia';

type Media = { posterUrl?: string; videoUrl?: string } | null;

type ThemeColors = ReturnType<typeof useThemeColors> & {
  surfaceMuted?: string;
  borderLight?: string;
  textPrimary?: string;
  textSecondary?: string;
  surface?: string;
  border?: string;
  overlay?: string;
};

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
  const theme = useThemeColors() as ThemeColors;
  const media = useMedia(nameEn, liftFamily);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [media?.posterUrl]);

  const canShowImage = Platform.OS === 'web' && !!media && !imgError;

  const box = (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: 12,
        backgroundColor: theme.surfaceMuted,
        borderWidth: 1,
        borderColor: theme.borderLight,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {canShowImage
        ? React.createElement('img', {
            src: media?.posterUrl,
            alt: nameEn ?? 'exercise',
            loading: 'lazy',
            decoding: 'async',
            onError: () => setImgError(true),
            style: {
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
            },
          })
        : (
          <Text
            style={{
              fontSize: Math.max(11, Math.round(size * 0.3)),
              fontWeight: '700',
              color: theme.textSecondary,
            }}
          >
            {monogram(nameEn)}
          </Text>
        )}

      {showPlayBadge && media && !imgError ? (
        <View
          style={{
            position: 'absolute',
            right: 4,
            bottom: 4,
            width: 18,
            height: 18,
            borderRadius: 9,
            backgroundColor: 'rgba(17,19,23,0.78)',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ color: '#FFFFFF', fontSize: 8, lineHeight: 10 }}>▶</Text>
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
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel="查看 3D 动作演示"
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
  const theme = useThemeColors() as ThemeColors;
  const media = useMedia(nameEn, liftFamily);
  const [videoError, setVideoError] = useState(false);

  useEffect(() => {
    setVideoError(false);
  }, [visible, media?.videoUrl]);

  const canPlay = Platform.OS === 'web' && !!media && !videoError;
  const title = nameZh || nameEn;
  const tags = (muscleTags ?? []).filter(Boolean);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View
        style={{
          flex: 1,
          backgroundColor: theme.overlay,
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
        }}
      >
        <View
          style={{
            maxWidth: 420,
            width: '92%',
            borderRadius: 20,
            backgroundColor: theme.surface,
            borderWidth: 1,
            borderColor: theme.border,
            padding: 16,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={{ fontSize: 18, fontWeight: '700', color: theme.textPrimary }}>
                {title}
              </Text>
              {nameEn && nameEn !== title ? (
                <Text style={{ fontSize: 12, color: theme.textSecondary, marginTop: 2 }}>
                  {nameEn}
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="关闭"
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ fontSize: 13, color: theme.textSecondary }}>关闭</Text>
            </Pressable>
          </View>

          <View
            style={{
              height: 220,
              borderRadius: 14,
              overflow: 'hidden',
              backgroundColor: '#111317',
              marginTop: 12,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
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
                <Text style={{ fontSize: 13, color: '#9AA3AE', textAlign: 'center', paddingHorizontal: 24 }}>
                  离线或暂不支持播放 3D 演示
                </Text>
              )}
          </View>

          {tags.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 }}>
              {tags.map((tag) => (
                <View
                  key={tag}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: theme.borderLight,
                    backgroundColor: theme.surfaceMuted,
                    marginRight: 6,
                    marginBottom: 6,
                  }}
                >
                  <Text style={{ fontSize: 11, color: theme.textSecondary }}>{tag}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {media ? (
            <Text style={{ fontSize: 10, color: theme.textSecondary, marginTop: 6, opacity: 0.8 }}>
              3D 动作预览由 MoveKit 提供 · 个人训练评估使用
            </Text>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}
