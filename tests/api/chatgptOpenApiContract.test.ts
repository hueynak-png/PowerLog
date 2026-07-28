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
  const?: unknown;
};

type Operation = {
  operationId?: string;
  'x-openai-isConsequential'?: boolean;
  requestBody?: { content?: { 'application/json'?: { schema?: Schema } } };
};

describe('GPT Builder Preview complete plan JSON OpenAPI contract', () => {
  const spec = yaml.load(readFileSync(OPENAPI_PATH, 'utf8'));
  const path = '/api/actions/chatgpt/plan-json';
  const paths = spec.paths as Record<string, Record<string, Operation>>;
  const operation = paths[path]?.post;

  it('parses with the unchanged Preview Worker server and exactly one GPT operation', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers).toEqual([{ url: 'https://powerlog-backend-preview.powerlog-api.workers.dev', description: 'Isolated PowerLog Preview Cloudflare Worker' }]);
    expect(Object.keys(paths)).toEqual([path]);
    const operationIds = Object.values(paths).flatMap((pathItem) => Object.values(pathItem).map((item) => item.operationId));
    expect(operationIds).toEqual(['sendTrainingPlanJsonToIronBasePreview']);
    expect(operation?.['x-openai-isConsequential']).toBe(true);
  });

  it('exposes only five simple top-level fields and no nested plan-construction schema', () => {
    const bodySchema = operation?.requestBody?.content?.['application/json']?.schema;
    expect(bodySchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['schemaVersion', 'source', 'sourcePlanId', 'idempotencyKey', 'planJson'],
      properties: {
        schemaVersion: { type: 'integer', const: 1 },
        source: { type: 'string', const: 'chatgpt_project' },
        sourcePlanId: { type: 'string', minLength: 1 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 512 },
        planJson: { type: 'string', minLength: 2, maxLength: 196608 },
      },
    });
    expect(bodySchema?.$ref).toBeUndefined();
    expect(Object.keys(bodySchema?.properties ?? {})).toEqual([
      'schemaVersion', 'source', 'sourcePlanId', 'idempotencyKey', 'planJson',
    ]);
    expect(Object.values(bodySchema?.properties ?? {}).every((property) => property.$ref === undefined)).toBe(true);
    expect(JSON.stringify(bodySchema)).not.toContain('TrainingWeek');
    expect(JSON.stringify(bodySchema)).not.toContain('TrainingDay');
    const schemas = ((spec.components as Record<string, Record<string, unknown>>).schemas);
    expect(schemas.TrainingWeek).toBeUndefined();
    expect(schemas.TrainingDay).toBeUndefined();
    expect(schemas.Exercise).toBeUndefined();
    expect(schemas.SetPrescription).toBeUndefined();
  });
});
