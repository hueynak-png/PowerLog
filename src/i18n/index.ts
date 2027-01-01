import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';

import {
  getLocalStorageItem,
  setLocalStorageItem,
} from '@/src/lib/storageNamespace';

import en from './locales/en/common.json';
import zhCN from './locales/zh-CN/common.json';

export const LANGUAGE_STORAGE_KEY = 'powerlog_language';

const resolveLocale = (tag: string): 'en' | 'zh-CN' =>
  tag.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';

const readSavedLanguage = (): 'en' | 'zh-CN' | null => {
  const saved = getLocalStorageItem(LANGUAGE_STORAGE_KEY);
  if (saved === 'en' || saved === 'zh-CN') return saved;
  return null;
};

const syncDocumentLanguage = (lng: string): void => {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = lng;
  }
};

const deviceLocale = getLocales()[0]?.languageTag ?? 'en-US';
const initialLanguage = readSavedLanguage() ?? resolveLocale(deviceLocale);

// Initialize synchronously using persisted preference so first paint never flashes.
i18n.use(initReactI18next).init({
  compatibilityJSON: 'v4',
  resources: {
    en: { common: en },
    'zh-CN': { common: zhCN },
  },
  lng: initialLanguage,
  fallbackLng: 'en',
  defaultNS: 'common',
  interpolation: {
    escapeValue: false,
  },
});

syncDocumentLanguage(initialLanguage);

// Persist language choice and keep <html lang> in sync when user toggles.
const originalChangeLanguage = i18n.changeLanguage.bind(i18n);
i18n.changeLanguage = async (lng: string | undefined) => {
  const result = await originalChangeLanguage(lng);
  if (lng) {
    setLocalStorageItem(LANGUAGE_STORAGE_KEY, lng);
    syncDocumentLanguage(lng);
  }
  return result;
};

export default i18n;
