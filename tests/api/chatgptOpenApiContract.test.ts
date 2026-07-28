import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const yaml = require('js-yaml') as { load: (text: string) => Record<string, unknown> };
const OPENAPI_PATH = join(process.cwd(), 'docs/chatgpt-action/ironbase-preview-openapi.yaml');

type Parameter = {
  name?: string;
  in?: string;
  required?: boolean;
  description?: string;
  schema?: Record<string, unknown>;
  $ref?: string;
};

type Operation = {
  operationId?: string;
  parameters?: Parameter[];
  requestBody?: {
    content?: {
      'application/json'?: {
        schema?: { $ref?: string };
      };
    };
  };
};

const operationAt = (spec: Record<string, unknown>, path: string, method: string): Operation =>
  (((spec.paths as Record<string, Record<string, Operation>>)[path] ?? {})[method]);

const pathVariables = (path: string): string[] => Array.from(path.matchAll(/\{([^}]+)\}/g), (match) => match[1]);

const expectInlinePathParameters = (path: string, operation: Operation, expectedNames: string[]) => {
  const parameters = operation.parameters ?? [];
  expect(parameters.map((parameter) => parameter.name)).toEqual(expectedNames);
  expect(parameters.every((parameter) => parameter.$ref === undefined)).toBe(true);
  expect(parameters.every((parameter) => parameter.in === 'path' && parameter.required === true)).toBe(true);
  expect(parameters.map((parameter) => parameter.name)).toEqual(pathVariables(path));
};

describe('GPT Builder Preview OpenAPI contract', () => {
  const spec = yaml.load(readFileSync(OPENAPI_PATH, 'utf8'));
  const uploadPath = '/api/actions/chatgpt/plan-uploads/{uploadId}/weeks/{weekSlot}';
  const finalizePath = '/api/actions/chatgpt/plan-uploads/{uploadId}/finalize';

  it('parses with the Preview Worker server and exactly three unique operations', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers).toEqual([{ url: 'https://powerlog-backend-preview.powerlog-api.workers.dev', description: 'Isolated PowerLog Preview Cloudflare Worker' }]);
    const paths = spec.paths as Record<string, Record<string, Operation>>;
    const operationIds = Object.values(paths).flatMap((pathItem) => Object.values(pathItem).map((operation) => operation.operationId));
    expect(operationIds).toEqual(expect.arrayContaining([
      'beginTrainingPlanUploadToIronBasePreview',
      'uploadTrainingPlanWeekToIronBasePreview',
      'finalizeTrainingPlanUploadToIronBasePreview',
    ]));
    expect(new Set(operationIds).size).toBe(3);
  });

  it('inlines GPT Builder-compatible path parameters whose names exactly match the templates', () => {
    const upload = operationAt(spec, uploadPath, 'put');
    const finalize = operationAt(spec, finalizePath, 'post');
    expectInlinePathParameters(uploadPath, upload, ['uploadId', 'weekSlot']);
    expect(upload.parameters?.map((parameter) => parameter.name)).not.toContain('weekNumber');
    expectInlinePathParameters(finalizePath, finalize, ['uploadId']);
    expect(upload.parameters?.[0]).toMatchObject({
      name: 'uploadId', in: 'path', required: true,
      description: 'Upload session identifier returned by the begin operation.',
      schema: { type: 'string', minLength: 1 },
    });
    expect(upload.parameters?.[1]).toMatchObject({
      name: 'weekSlot', in: 'path', required: true,
      description: 'One-based week position in the upload. This value must exactly equal the weekNumber property in the request body.\n',
      schema: { type: 'integer', minimum: 1, maximum: 52 },
    });
    expect(finalize.parameters?.[0]).toMatchObject({
      name: 'uploadId', in: 'path', required: true,
      description: 'Upload session identifier returned by the begin operation.',
      schema: { type: 'string', minLength: 1 },
    });
    expect((spec.components as Record<string, unknown>).parameters).toBeUndefined();
  });

  it('keeps the staged backend payload schemas unchanged', () => {
    const schemas = ((spec.components as Record<string, Record<string, Record<string, unknown>>>).schemas);
    const upload = operationAt(spec, uploadPath, 'put');
    const trainingWeek = schemas.TrainingWeek;
    const bodyPropertyNames = Object.keys(trainingWeek.properties as Record<string, unknown>);
    expect(upload.requestBody?.content?.['application/json']?.schema?.$ref).toBe('#/components/schemas/TrainingWeek');
    expect(bodyPropertyNames).toContain('weekNumber');
    expect((upload.parameters ?? []).some((parameter) => bodyPropertyNames.includes(parameter.name ?? ''))).toBe(false);
    expect(trainingWeek).toMatchObject({
      type: 'object', required: ['weekNumber', 'days'],
      properties: {
        weekNumber: { type: 'integer', minimum: 1 },
        name: { type: 'string' }, notes: { type: 'string' },
        days: { type: 'array', minItems: 1, items: { $ref: '#/components/schemas/TrainingDay' } },
      },
    });
    expect(schemas.TrainingDay).toMatchObject({
      required: ['dayNumber', 'name', 'exercises'],
      properties: { exercises: { type: 'array', minItems: 1, items: { $ref: '#/components/schemas/Exercise' } } },
    });
    expect(schemas.Exercise).toMatchObject({
      required: ['name', 'sets'],
      properties: { variation: { type: 'string' }, notes: { type: 'string' } },
    });
    expect(schemas.SetPrescription).toMatchObject({
      required: ['setRole', 'sets', 'reps'],
      properties: {
        targetRpe: { type: 'number', minimum: 1, maximum: 10 },
        percentage: { type: 'number', minimum: 0, maximum: 100 },
        weightKg: { type: 'number', minimum: 0 },
        restSeconds: { type: 'number', minimum: 0 },
        notes: { type: 'string' },
      },
    });
  });
});
