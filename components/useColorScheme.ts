import { useColorScheme as useColorSchemeCore } from 'react-native';
import { useThemeStore } from '@/src/stores/useThemeStore';

export const useColorScheme = (): 'light' | 'dark' => {
  const mode = useThemeStore((state) => state.mode);
  const coreScheme = useColorSchemeCore();
  if (mode !== 'system') return mode;
  return coreScheme === 'dark' ? 'dark' : 'light';
};
