import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ViewStyle } from 'react-native';

import {
  hasPwaUpdateAvailable,
  reloadForPwaUpdate,
  subscribeToPwaUpdates,
} from '@/src/services/pwaUpdateService';

const webContainerStyle = {
  position: 'fixed',
  top: 'calc(env(safe-area-inset-top, 0px) + 12px)',
  left: 'calc(env(safe-area-inset-left, 0px) + 16px)',
  right: 'calc(env(safe-area-inset-right, 0px) + 16px)',
  maxWidth: 520,
  marginLeft: 'auto',
  marginRight: 'auto',
  zIndex: 99999,
  backdropFilter: 'blur(18px) saturate(160%)',
  WebkitBackdropFilter: 'blur(18px) saturate(160%)',
  boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
} as unknown as ViewStyle;

export function PwaUpdateBanner() {
  const [updateAvailable, setUpdateAvailable] = useState(hasPwaUpdateAvailable);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const unsubscribe = subscribeToPwaUpdates(() => {
      setUpdateAvailable(true);
      setDismissed(false);
    });
    return unsubscribe;
  }, []);

  if (Platform.OS !== 'web') return null;
  if (!updateAvailable || dismissed) return null;

  return (
    <View style={[styles.container, webContainerStyle]} accessibilityRole="alert">
      <View style={styles.textWrap}>
        <Text style={styles.message}>发现新版本，点击刷新即可升级</Text>
      </View>
      <Pressable
        style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
        hitSlop={6}
        accessibilityRole="button"
        onPress={() => reloadForPwaUpdate()}
      >
        <Text style={styles.primaryButtonText}>立即更新</Text>
      </Pressable>
      <Pressable
        style={({ pressed }) => [styles.dismissButton, pressed && styles.pressed]}
        hitSlop={6}
        accessibilityRole="button"
        onPress={() => setDismissed(true)}
      >
        <Text style={styles.dismissButtonText}>稍后</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 12,
    left: 16,
    right: 16,
    zIndex: 9999,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: 'rgba(24, 27, 34, 0.94)',
    borderWidth: 1,
    borderColor: '#2E3442',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  textWrap: {
    flex: 1,
  },
  message: {
    color: '#F2F4F8',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
  },
  primaryButton: {
    minHeight: 36,
    justifyContent: 'center',
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: '#F4B860',
  },
  primaryButtonText: {
    color: '#1C160D',
    fontSize: 13,
    fontWeight: '700',
  },
  dismissButton: {
    minHeight: 36,
    justifyContent: 'center',
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 999,
  },
  dismissButtonText: {
    color: '#A7AFBF',
    fontSize: 13,
    fontWeight: '500',
  },
  pressed: {
    opacity: 0.8,
  },
});
