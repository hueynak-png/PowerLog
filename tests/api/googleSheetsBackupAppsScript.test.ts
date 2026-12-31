import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

const SCRIPT_PATH = path.resolve(__dirname, '../../docs/google-sheets-backup-apps-script.gs');
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

const DEFAULT_TOKEN = 'secret-token';
const DEFAULT_SPREADSHEET_NAME = 'PowerLog Test Spreadsheet';
const CONFIG_SHEET_NAME = 'IronBase_Config';
const LOG_SHEET_NAME = 'IronBase_RPE_Log';

interface PostEvent {
  postData?: {
    contents?: string;
  };
}

interface TextOutput {
  content: string;
  mimeType?: string;
  setMimeType(mimeType: string): TextOutput;
}

interface RangeMock {
  setValues(values: unknown[][]): RangeMock;
  setFontWeight(weight: string): RangeMock;
  setBackground(color: string): RangeMock;
}

interface RecordedSetValues {
  row: number;
  col: number;
  numRows: number;
  numCols: number;
  values: unknown[][];
}

interface RecordedFontWeight {
  row: number;
  col: number;
  numRows: number;
  numCols: number;
  weight: string;
}

interface RecordedBackground {
  row: number;
  col: number;
  numRows: number;
  numCols: number;
  color: string;
}

class FakeSheet {
  public clearContentsCalls = 0;
  public readonly setValuesCalls: RecordedSetValues[] = [];
  public readonly frozenRows: number[] = [];
  public readonly fontWeights: RecordedFontWeight[] = [];
  public readonly backgrounds: RecordedBackground[] = [];

  private lastRowValue: number;

  constructor(initialLastRow = 0) {
    this.lastRowValue = initialLastRow;
  }

  getLastRow(): number {
    return this.lastRowValue;
  }

  clearContents(): void {
    this.clearContentsCalls += 1;
    this.lastRowValue = 0;
  }

  getRange(row: number, col: number, numRows: number, numCols: number): RangeMock {
    return new FakeRange(this, row, col, numRows, numCols);
  }

  setFrozenRows(rows: number): void {
    this.frozenRows.push(rows);
  }

  updateLastRowAtLeast(row: number): void {
    if (row > this.lastRowValue) {
      this.lastRowValue = row;
    }
  }
}

class FakeRange implements RangeMock {
  constructor(
    private readonly sheet: FakeSheet,
    private readonly row: number,
    private readonly col: number,
    private readonly numRows: number,
    private readonly numCols: number,
  ) {}

  setValues(values: unknown[][]): RangeMock {
    this.sheet.setValuesCalls.push({
      row: this.row,
      col: this.col,
      numRows: this.numRows,
      numCols: this.numCols,
      values,
    });
    this.sheet.updateLastRowAtLeast(this.row + values.length - 1);
    return this;
  }

  setFontWeight(weight: string): RangeMock {
    this.sheet.fontWeights.push({
      row: this.row,
      col: this.col,
      numRows: this.numRows,
      numCols: this.numCols,
      weight,
    });
    return this;
  }

  setBackground(color: string): RangeMock {
    this.sheet.backgrounds.push({
      row: this.row,
      col: this.col,
      numRows: this.numRows,
      numCols: this.numCols,
      color,
    });
    return this;
  }
}

class FakeSpreadsheet {
  public readonly sheets = new Map<string, FakeSheet>();

  constructor(public readonly name: string) {}

  getSheetByName(name: string): FakeSheet | null {
    return this.sheets.get(name) ?? null;
  }

  insertSheet(name: string): FakeSheet {
    const sheet = new FakeSheet();
    this.sheets.set(name, sheet);
    return sheet;
  }

  getName(): string {
    return this.name;
  }

  allSheets(): FakeSheet[] {
    return Array.from(this.sheets.values());
  }

  allSetValuesCalls(): RecordedSetValues[] {
    return this.allSheets().flatMap((sheet) => sheet.setValuesCalls);
  }

  allClearContentsCalls(): number {
    return this.allSheets().reduce((total, sheet) => total + sheet.clearContentsCalls, 0);
  }
}

interface HarnessOptions {
  token?: string | null;
  spreadsheetName?: string;
  initialConfigLastRow?: number;
  initialLogLastRow?: number;
}

interface Harness {
  readonly spreadsheet: FakeSpreadsheet;
  readonly doPost: (event: PostEvent) => TextOutput;
}

interface BackupResponse {
  ok: boolean;
  error?: string;
  configRows?: number;
  rowsWritten?: number;
  spreadsheetName?: string;
  syncedAt?: string;
  skippedEmptyLogOverwrite?: boolean;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const token = options.token !== undefined ? options.token : DEFAULT_TOKEN;
  const spreadsheet = new FakeSpreadsheet(options.spreadsheetName ?? DEFAULT_SPREADSHEET_NAME);

  if (options.initialConfigLastRow !== undefined) {
    spreadsheet.sheets.set(CONFIG_SHEET_NAME, new FakeSheet(options.initialConfigLastRow));
  }
  if (options.initialLogLastRow !== undefined) {
    spreadsheet.sheets.set(LOG_SHEET_NAME, new FakeSheet(options.initialLogLastRow));
  }

  const createTextOutput = (content: string): TextOutput => {
    const output: TextOutput = {
      content,
      setMimeType(mimeType: string): TextOutput {
        output.mimeType = mimeType;
        return output;
      },
    };
    return output;
  };

  const sandbox: Record<string, unknown> = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key: string): string | null => {
          if (key !== 'IRONBASE_BACKUP_TOKEN') {
            return null;
          }
          return token;
        },
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: (): FakeSpreadsheet => spreadsheet,
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput,
    },
    console,
  };

  vm.runInNewContext(SCRIPT_SOURCE, sandbox, { filename: SCRIPT_PATH });

  const candidate = sandbox.doPost;
  if (typeof candidate !== 'function') {
    throw new Error('doPost was not defined by the Apps Script source');
  }

  return {
    spreadsheet,
    doPost: candidate as (event: PostEvent) => TextOutput,
  };
}

function post(harness: Harness, payload: unknown): TextOutput {
  return harness.doPost({
    postData: {
      contents: JSON.stringify(payload),
    },
  });
}

function parseResponse(output: TextOutput): BackupResponse {
  return JSON.parse(output.content) as BackupResponse;
}

describe('Google Sheets backup Apps Script P0-6 hardening', () => {
  test('fail-closed when IRONBASE_BACKUP_TOKEN is missing or blank', () => {
    for (const configuredToken of [null, ''] as const) {
      const harness = createHarness({ token: configuredToken });
      const response = parseResponse(
        post(harness, {
          token: DEFAULT_TOKEN,
          config: { activeProgramName: 'Should not be written' },
          workoutRows: [{ exerciseName: 'Squat' }],
        }),
      );

      expect(response.ok).toBe(false);
      expect(response.error).toContain('not configured');
      expect(harness.spreadsheet.sheets.size).toBe(0);
      expect(harness.spreadsheet.allSetValuesCalls()).toHaveLength(0);
      expect(harness.spreadsheet.allClearContentsCalls()).toBe(0);
    }
  });

  test('rejects wrong or non-string tokens with Unauthorized backup token and writes nothing', () => {
    const badTokens: unknown[] = [
      'wrong-token',
      12345,
      null,
      { token: DEFAULT_TOKEN },
      [DEFAULT_TOKEN],
    ];

    for (const badToken of badTokens) {
      const harness = createHarness({ token: DEFAULT_TOKEN });
      const response = parseResponse(
        post(harness, {
          token: badToken,
          config: { activeProgramName: 'Should not be written' },
          workoutRows: [{ exerciseName: 'Squat' }],
        }),
      );

      expect(response).toEqual({ ok: false, error: 'Unauthorized backup token' });
      expect(harness.spreadsheet.sheets.size).toBe(0);
      expect(harness.spreadsheet.allSetValuesCalls()).toHaveLength(0);
      expect(harness.spreadsheet.allClearContentsCalls()).toBe(0);
    }
  });

  test('sanitizes formula-like user strings while preserving normal strings and numbers', () => {
    const harness = createHarness();
    const notes = '=IMPORTXML("https://evil","//x")';

    const response = parseResponse(
      post(harness, {
        token: DEFAULT_TOKEN,
        exportedAt: '2024-05-01T00:00:00.000Z',
        config: {
          activeProgramName: '  -1+1',
          injuryStatus: '@cmd',
          currentMicrocycle: '第1周 / 第2天',
          bodyweightKg: 82.5,
          totalSessions: 12,
          blacklistExercises: '常规文本',
        },
        workoutRows: [
          {
            date: '2024-05-01',
            programContext: 'Week 1 - Day 1',
            exerciseName: '+SUM(A1:A2)',
            role: 'main',
            setNumber: 1,
            plannedWeight: 100,
            actualWeight: 102.5,
            plannedReps: 5,
            actualReps: 5,
            plannedRpe: 8,
            actualRpe: 8.5,
            setVolume: 512.5,
            notes,
            sessionId: 'sess-1',
          },
        ],
      }),
    );

    expect(response.ok).toBe(true);

    const configSheet = harness.spreadsheet.getSheetByName(CONFIG_SHEET_NAME);
    if (!configSheet) {
      throw new Error('Config sheet was not created');
    }
    expect(configSheet.setValuesCalls).toHaveLength(1);

    const configValues = configSheet.setValuesCalls[0].values;
    const findConfigValue = (label: string): unknown => {
      const matchingRow = configValues.find((row) => row[0] === label);
      return matchingRow ? matchingRow[1] : undefined;
    };

    expect(findConfigValue('当前激活计划')).toBe("'  -1+1");
    expect(findConfigValue('下背伤病红线')).toBe("'@cmd");
    expect(findConfigValue('当前周期进度')).toBe('第1周 / 第2天');
    expect(findConfigValue('最新体重 (kg)')).toBe(82.5);
    expect(findConfigValue('累计训练课次')).toBe(12);
    expect(findConfigValue('严格禁用黑名单')).toBe('常规文本');

    const logSheet = harness.spreadsheet.getSheetByName(LOG_SHEET_NAME);
    if (!logSheet) {
      throw new Error('Log sheet was not created');
    }
    expect(logSheet.setValuesCalls).toHaveLength(1);

    const logValues = logSheet.setValuesCalls[0].values;
    expect(logValues).toHaveLength(2);

    const row = logValues[1];
    expect(row[0]).toBe('2024-05-01');
    expect(row[1]).toBe('Week 1 - Day 1');
    expect(row[2]).toBe("'+SUM(A1:A2)");
    expect(row[3]).toBe('main');
    expect(row[4]).toBe(1);
    expect(row[5]).toBe(100);
    expect(row[6]).toBe(102.5);
    expect(row[7]).toBe(5);
    expect(row[8]).toBe(5);
    expect(row[9]).toBe(8);
    expect(row[10]).toBe(8.5);
    expect(row[11]).toBe(512.5);
    expect(row[12]).toBe("'=IMPORTXML(\"https://evil\",\"//x\")");
    expect(row[13]).toBe('sess-1');
  });

  test('does not clear an existing RPE log on empty workoutRows unless allowEmpty is true', () => {
    const harness = createHarness({ token: DEFAULT_TOKEN, initialLogLastRow: 5 });
    const response = parseResponse(
      post(harness, {
        token: DEFAULT_TOKEN,
        config: {},
        workoutRows: [],
      }),
    );

    expect(response.ok).toBe(true);
    expect(response.skippedEmptyLogOverwrite).toBe(true);
    expect(response.rowsWritten).toBe(4);
    expect(response.configRows).toBe(14);

    const logSheet = harness.spreadsheet.getSheetByName(LOG_SHEET_NAME);
    if (!logSheet) {
      throw new Error('Log sheet was not created');
    }
    expect(logSheet.clearContentsCalls).toBe(0);
    expect(logSheet.setValuesCalls).toHaveLength(0);
    expect(logSheet.getLastRow()).toBe(5);
  });

  test('allows clearing an existing RPE log when allowEmpty is explicitly true', () => {
    const harness = createHarness({ token: DEFAULT_TOKEN, initialLogLastRow: 5 });
    const response = parseResponse(
      post(harness, {
        token: DEFAULT_TOKEN,
        allowEmpty: true,
        config: {},
        workoutRows: [],
      }),
    );

    expect(response.ok).toBe(true);
    expect(response.rowsWritten).toBe(0);
    expect(response.skippedEmptyLogOverwrite).toBeUndefined();

    const logSheet = harness.spreadsheet.getSheetByName(LOG_SHEET_NAME);
    if (!logSheet) {
      throw new Error('Log sheet was not created');
    }
    expect(logSheet.clearContentsCalls).toBe(1);
    expect(logSheet.setValuesCalls).toHaveLength(1);
    expect(logSheet.setValuesCalls[0].values).toHaveLength(1);
    expect(logSheet.setValuesCalls[0].values[0][0]).toBe('日期');
  });

  test('syncs a valid token payload into both backup sheets and returns a summary', () => {
    const harness = createHarness({
      token: DEFAULT_TOKEN,
      spreadsheetName: 'PowerLog 测试表格',
    });

    const response = parseResponse(
      post(harness, {
        token: DEFAULT_TOKEN,
        exportedAt: '2024-05-01T12:00:00.000Z',
        config: {
          activeProgramName: '5x5',
          squat1RM: 140,
          bench1RM: 100,
          deadlift1RM: 180,
          total1RM: 420,
        },
        workoutRows: [
          {
            date: '2024-05-01',
            exerciseName: '深蹲',
            setNumber: 1,
            actualWeight: 120,
            actualReps: 5,
          },
          {
            date: '2024-05-01',
            exerciseName: '卧推',
            setNumber: 1,
            actualWeight: 80,
            actualReps: 5,
          },
        ],
      }),
    );

    expect(response.ok).toBe(true);
    expect(response.configRows).toBe(14);
    expect(response.rowsWritten).toBe(2);
    expect(response.spreadsheetName).toBe('PowerLog 测试表格');
    expect(typeof response.syncedAt).toBe('string');
    expect(new Date(response.syncedAt as string).toISOString()).toBe(response.syncedAt);

    const configSheet = harness.spreadsheet.getSheetByName(CONFIG_SHEET_NAME);
    if (!configSheet) {
      throw new Error('Config sheet was not created');
    }
    expect(configSheet.clearContentsCalls).toBe(1);
    expect(configSheet.setValuesCalls).toHaveLength(1);
    expect(configSheet.setValuesCalls[0].values).toHaveLength(15);

    const logSheet = harness.spreadsheet.getSheetByName(LOG_SHEET_NAME);
    if (!logSheet) {
      throw new Error('Log sheet was not created');
    }
    expect(logSheet.clearContentsCalls).toBe(1);
    expect(logSheet.setValuesCalls).toHaveLength(1);
    expect(logSheet.setValuesCalls[0].values).toHaveLength(3);
    expect(logSheet.setValuesCalls[0].values[0]).toHaveLength(14);
  });

  test('neutralizes formula injection in numeric log fields and validates rows before clearing sheets', () => {
    const harness = createHarness({ token: DEFAULT_TOKEN, initialLogLastRow: 4 });

    const injectionResponse = parseResponse(
      post(harness, {
        token: DEFAULT_TOKEN,
        config: {},
        workoutRows: [
          {
            date: '2024-05-02',
            exerciseName: 'Squat',
            setNumber: '=1+1',
            plannedWeight: '+100',
            actualWeight: '-200',
            plannedReps: '@SUM(A1:A2)',
            actualReps: 5,
            plannedRpe: '=IMPORTXML("https://evil","//x")',
            actualRpe: 8,
            setVolume: '=CMD|calc',
          },
        ],
      }),
    );

    expect(injectionResponse.ok).toBe(true);
    const logSheet = harness.spreadsheet.getSheetByName(LOG_SHEET_NAME);
    if (!logSheet) throw new Error('Log sheet missing');
    const row = logSheet.setValuesCalls[0].values[1];
    expect(row[4]).toBe("'=1+1");
    expect(row[5]).toBe("'+100");
    expect(row[6]).toBe("'-200");
    expect(row[7]).toBe("'@SUM(A1:A2)");
    expect(row[8]).toBe(5);
    expect(row[9]).toBe("'=IMPORTXML(\"https://evil\",\"//x\")");
    expect(row[10]).toBe(8);
    expect(row[11]).toBe("'=CMD|calc");

    // Malformed row must fail BEFORE clearContents is called on the existing log sheet
    const prevClearCalls = logSheet.clearContentsCalls;
    const invalidRowResponse = parseResponse(
      post(harness, {
        token: DEFAULT_TOKEN,
        config: {},
        workoutRows: [
          {
            date: '2024-05-03',
            exerciseName: 'Squat',
            actualWeight: { nested: 'object' },
          },
        ],
      }),
    );
    expect(invalidRowResponse.ok).toBe(false);
    expect(logSheet.clearContentsCalls).toBe(prevClearCalls);
  });
});
