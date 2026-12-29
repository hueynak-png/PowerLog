/**
 * P1-3 — i18n completeness guard test.
 *
 * Guards against three classes of i18n regressions:
 *   1. Key drift between the `en` and `zh-CN` dictionaries (one-sided keys).
 *   2. Broken interpolation placeholders (`{{count}}`, ...) between locales.
 *   3. Static `t('some.key')` / `t("some.key")` usages in `app/` and `src/`
 *      that point at keys which do not exist in the locale files.
 *
 * Pure Node `fs` / `path` + Jest — zero external dependencies.
 */

import * as fs from 'fs';
import * as path from 'path';

/* --------------------------------------------------------------------------
 * Paths & constants
 * ------------------------------------------------------------------------ */

const I18N_DIR = __dirname;
const PROJECT_ROOT = path.resolve(I18N_DIR, '..', '..');

const EN_LOCALE_FILE = path.join(I18N_DIR, 'locales', 'en', 'common.json');
const ZH_LOCALE_FILE = path.join(I18N_DIR, 'locales', 'zh-CN', 'common.json');

/** Source roots that may contain `t('...')` calls. */
const SCAN_ROOTS: string[] = [
  path.join(PROJECT_ROOT, 'app'),
  path.join(PROJECT_ROOT, 'src'),
];

/** Directories that never contain production source code. */
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  'node_modules',
  '__tests__',
  '__mocks__',
  '__snapshots__',
  'coverage',
  'dist',
  'build',
]);

const SOURCE_FILE_PATTERN = /\.tsx?$/;
const TEST_FILE_PATTERN = /\.(test|spec)\.tsx?$/;
const DECLARATION_FILE_PATTERN = /\.d\.ts$/;

/* --------------------------------------------------------------------------
 * Locale JSON helpers
 * ------------------------------------------------------------------------ */

type JsonObject = { [key: string]: unknown };
type FlatLocale = Map<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLocaleFile(filePath: string): JsonObject {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Locale file not found: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonObject(parsed)) {
    throw new Error(`Locale file must contain a JSON object: ${filePath}`);
  }
  return parsed;
}

/**
 * Flattens a nested locale object into dot-separated keys, e.g.
 * `{ auth: { login: { title: 'Login' } } }` -> `'auth.login.title'`.
 * Non-plain-object values (strings, numbers, arrays, empty objects) are leaves.
 */
function flattenLocale(
  value: unknown,
  prefix = '',
  target: FlatLocale = new Map<string, unknown>(),
): FlatLocale {
  if (!isJsonObject(value)) {
    return target;
  }

  for (const [key, child] of Object.entries(value)) {
    const flatKey = prefix.length > 0 ? `${prefix}.${key}` : key;
    if (isJsonObject(child) && Object.keys(child).length > 0) {
      flattenLocale(child, flatKey, target);
    } else {
      target.set(flatKey, child);
    }
  }

  return target;
}

/**
 * Extracts and normalizes the `{{var}}` interpolation placeholders of a value.
 * Returns a sorted list so comparisons are order-independent.
 */
function extractPlaceholders(value: unknown): string[] {
  if (typeof value !== 'string') {
    return [];
  }

  const pattern = /\{\{\s*([^{}\s]+)\s*\}\}/g;
  const names: string[] = [];

  let match: RegExpExecArray | null = pattern.exec(value);
  while (match !== null) {
    const name = match[1];
    if (typeof name === 'string' && name.length > 0) {
      names.push(name);
    }
    match = pattern.exec(value);
  }

  return names.sort();
}

/* --------------------------------------------------------------------------
 * Source scanning helpers
 * ------------------------------------------------------------------------ */

interface StaticKeyUsage {
  key: string;
  file: string;
  line: number;
}

/**
 * Removes block and full-line comments while preserving line numbers, so that
 * commented-out `t('legacy.key')` calls cannot produce phantom failures.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  const limit = Math.min(index, source.length);
  for (let i = 0; i < limit; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

function collectSourceFiles(directory: string, collected: string[] = []): string[] {
  if (!fs.existsSync(directory)) {
    return collected;
  }

  const entries = fs.readdirSync(directory, { withFileTypes: true });

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      collectSourceFiles(entryPath, collected);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }
    if (!SOURCE_FILE_PATTERN.test(entry.name)) {
      continue;
    }
    if (TEST_FILE_PATTERN.test(entry.name)) {
      continue;
    }
    if (DECLARATION_FILE_PATTERN.test(entry.name)) {
      continue;
    }

    collected.push(entryPath);
  }

  return collected;
}

/** Extracts every static `t('key')` / `t("key")` call from a single file. */
function extractStaticKeyUsages(filePath: string): StaticKeyUsage[] {
  const source = stripComments(fs.readFileSync(filePath, 'utf8'));
  const relativeFile = path.relative(PROJECT_ROOT, filePath).split(path.sep).join('/');

  // Canonical pattern: /\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/
  const pattern = /\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/g;
  const usages: StaticKeyUsage[] = [];

  let match: RegExpExecArray | null = pattern.exec(source);
  while (match !== null) {
    const key = match[1];
    if (typeof key === 'string' && key.length > 0) {
      usages.push({
        key,
        file: relativeFile,
        line: lineNumberAt(source, match.index),
      });
    }
    match = pattern.exec(source);
  }

  return usages;
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}

/* --------------------------------------------------------------------------
 * Tests
 * ------------------------------------------------------------------------ */

describe('i18n completeness (P1-3 guard)', () => {
  const enFlat: FlatLocale = flattenLocale(readLocaleFile(EN_LOCALE_FILE));
  const zhFlat: FlatLocale = flattenLocale(readLocaleFile(ZH_LOCALE_FILE));

  const enKeys: string[] = Array.from(enFlat.keys()).sort();
  const zhKeys: string[] = Array.from(zhFlat.keys()).sort();

  describe('locale dictionaries', () => {
    it('loads a non-empty key set from both en and zh-CN', () => {
      expect(enKeys.length).toBeGreaterThan(0);
      expect(zhKeys.length).toBeGreaterThan(0);
    });

    it('exposes an identical key set in en and zh-CN', () => {
      const missingInZh = enKeys.filter((key) => !zhFlat.has(key));
      const missingInEn = zhKeys.filter((key) => !enFlat.has(key));

      expect(missingInZh).toEqual([]);
      expect(missingInEn).toEqual([]);
    });

    it('uses identical {{placeholder}} sets for every shared key', () => {
      const sharedKeys = enKeys.filter((key) => zhFlat.has(key));
      const mismatches: string[] = [];

      for (const key of sharedKeys) {
        const enPlaceholders = extractPlaceholders(enFlat.get(key));
        const zhPlaceholders = extractPlaceholders(zhFlat.get(key));

        if (enPlaceholders.join('|') !== zhPlaceholders.join('|')) {
          mismatches.push(
            `${key} -> en[${enPlaceholders.join(', ')}] vs zh-CN[${zhPlaceholders.join(', ')}]`,
          );
        }
      }

      expect(mismatches).toEqual([]);
    });
  });

  describe('static t() usages in app/ and src/', () => {
    const sourceFiles: string[] = [];
    for (const root of SCAN_ROOTS) {
      collectSourceFiles(root, sourceFiles);
    }

    const usages: StaticKeyUsage[] = [];
    for (const file of sourceFiles) {
      const fileUsages = extractStaticKeyUsages(file);
      for (const usage of fileUsages) {
        usages.push(usage);
      }
    }

    it('finds source files and static translation usages to check', () => {
      expect(SCAN_ROOTS.some((root) => fs.existsSync(root))).toBe(true);
      expect(sourceFiles.length).toBeGreaterThan(0);
      expect(usages.length).toBeGreaterThan(0);
    });

    it('resolves every static key in en/common.json', () => {
      const missingInEn = uniqueSorted(
        usages
          .filter((usage) => !enFlat.has(usage.key))
          .map((usage) => `${usage.key} (${usage.file}:${usage.line})`),
      );

      expect(missingInEn).toEqual([]);
    });

    it('resolves every static key in zh-CN/common.json', () => {
      const missingInZh = uniqueSorted(
        usages
          .filter((usage) => !zhFlat.has(usage.key))
          .map((usage) => `${usage.key} (${usage.file}:${usage.line})`),
      );

      expect(missingInZh).toEqual([]);
    });
  });
});
