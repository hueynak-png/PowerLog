import { afterEach, describe, expect, it, jest } from '@jest/globals';

describe('synchronous Web i18n initialization', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  afterEach(() => {
    jest.resetModules();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: originalDocument,
    });
  });

  it('reads persisted language synchronously from localStorage before i18n.init and syncs documentElement.lang', async () => {
    const store = new Map<string, string>([['powerlog_language', 'zh-CN']]);
    const documentElement = { lang: 'en' };

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
          removeItem: (key: string) => {
            store.delete(key);
          },
        },
      },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { documentElement },
    });

    jest.resetModules();
    const { default: i18n, LANGUAGE_STORAGE_KEY } = require('./index') as typeof import('./index');

    // Immediately resolved to zh-CN on first tick without any async flash!
    expect(i18n.language).toBe('zh-CN');
    expect(documentElement.lang).toBe('zh-CN');

    // Switching language updates both localStorage and <html lang>.
    await i18n.changeLanguage('en');
    expect(store.get(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(documentElement.lang).toBe('en');
  });

  it('falls back to device locale when no persisted language exists', () => {
    const store = new Map<string, string>();
    const documentElement = { lang: '' };

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
          removeItem: (key: string) => {
            store.delete(key);
          },
        },
      },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { documentElement },
    });

    jest.resetModules();
    const { default: i18n } = require('./index') as typeof import('./index');

    // src/test/setup.ts mocks expo-localization getLocales() to 'en-US'
    expect(i18n.language).toBe('en');
    expect(documentElement.lang).toBe('en');
  });
});
