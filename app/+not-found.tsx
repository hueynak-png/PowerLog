import { useMemo } from 'react';
import { Stack, useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/src/components/ui/Button';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

export default function NotFoundScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <>
      <Stack.Screen options={{ title: t('notFound.title'), headerShown: false }} />
      <View style={styles.container}>
        <View style={styles.card}>
          <Text style={styles.eyebrow}>404</Text>
          <Text style={styles.title}>{t('notFound.title')}</Text>
          <Text style={styles.message}>{t('notFound.message')}</Text>
          <Button
            title={t('route.goToHome')}
            variant="primary"
            size="lg"
            fullWidth
            onPress={() => router.replace('/')}
            style={styles.button}
          />
        </View>
      </View>
    </>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    container: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.background,
      padding: spacing.xl,
    },
    card: {
      width: '100%',
      maxWidth: 440,
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: radius.lg,
      padding: spacing.xl,
    },
    eyebrow: {
      ...typography.overline,
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    title: {
      ...typography.title2,
      color: theme.textPrimary,
      marginTop: spacing.xs,
    },
    message: {
      ...typography.callout,
      color: theme.textSecondary,
      marginTop: spacing.sm,
    },
    button: {
      marginTop: spacing.xl,
    },
  });
