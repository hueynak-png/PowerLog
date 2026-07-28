import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const yaml = require('js-yaml') as { load: (text: string) => Record<string, unknown> };
const OPENAPI_PATH = join(process.cwd(), 'docs/chatgpt-action/ironbase-preview-openapi.yaml');

type Schema = {
  $ref?: string;
  type?: string;
  required?: string[];
  properties?: Record<string, Schema>;
  minLength?: number;
  maxLength?: number;
  additionalProperties?: boolean;
};

type Parameter = {
  name?: string;
  in?: string;
  required?: boolean;
  schema?: Schema;
  $ref?: string;
};

type Operation = {
  operationId?: string;
  parameters?: Parameter[];
  requestBody?: { content?: { 'application/json'?: { schema?: Schema } } };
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
  const uploadPath = '/api/actions/chatgpt/plan-uploads/{uploadId}/week-json/{weekSlot}';
  const oldStructuredUploadPath = '/api/actions/chatgpt/plan-uploads/{uploadId}/weeks/{weekSlot}';
  const finalizePath = '/api/actions/chatgpt/plan-uploads/{uploadId}/finalize';

  it('parses with the Preview Worker server and exactly three unique GPT operations', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers).toEqual([{ url: 'https://powerlog-backend-preview.powerlog-api.workers.dev', description: 'Isolated PowerLog Preview Cloudflare Worker' }]);
    const paths = spec.paths as Record<string, Record<string, Operation>>;
    const operationIds = Object.values(paths).flatMap((pathItem) => Object.values(pathItem).map((operation) => operation.operationId));
    expect(operationIds).toEqual(expect.arrayContaining([
      'beginTrainingPlanUploadToIronBasePreview',
      'uploadTrainingPlanWeekJsonToIronBasePreview',
      'finalizeTrainingPlanUploadToIronBasePreview',
    ]));
    expect(operationIds).not.toContain('uploadTrainingPlanWeekToIronBasePreview');
    expect(new Set(operationIds).size).toBe(3);
    expect(paths[oldStructuredUploadPath]).toBeUndefined();
  });

  it('exposes only a simple JSON-string week upload body with non-conflicting inline path parameters', () => {
    const upload = operationAt(spec, uploadPath, 'put');
    const finalize = operationAt(spec, finalizePath, 'post');
    expectInlinePathParameters(uploadPath, upload, ['uploadId', 'weekSlot']);
    expectInlinePathParameters(finalizePath, finalize, ['uploadId']);
    expect(upload.parameters?.map((parameter) => parameter.name)).not.toContain('weekNumber');
    expect(upload.parameters?.[0]?.schema).toMatchObject({ type: 'string', minLength: 1 });
    expect(upload.parameters?.[1]?.schema).toMatchObject({ type: 'integer', minimum: 1, maximum: 52 });

    const bodySchema = upload.requestBody?.content?.['application/json']?.schema;
    expect(bodySchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['weekJson'],
      properties: { weekJson: { type: 'string', minLength: 2, maxLength: 131072 } },
    });
    expect(bodySchema?.$ref).toBeUndefined();
    expect(Object.keys(bodySchema?.properties ?? {})).toEqual(['weekJson']);
    expect(Object.values(bodySchema?.properties ?? {}).every((property) => property.$ref === undefined)).toBe(true);
    expect((upload.parameters ?? []).some((parameter) => Object.hasOwn(bodySchema?.properties ?? {}, parameter.name ?? ''))).toBe(false);
  });

  it('keeps the declared TrainingWeek validation constraints intact outside the GPT request body', () => {
    const schemas = (spec.components as Record<string, Record<string, Record<string, unknown>>>).schemas;
    expect(schemas.TrainingWeek).toMatchObject({
      type: 'object', required: ['weekNumber', 'days'],
      properties: {
        weekNumber: { type: 'integer', minimum: 1 },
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
