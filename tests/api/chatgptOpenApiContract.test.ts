import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const yaml = require('js-yaml') as { load: (text: string) => Record<string, unknown> };
const OPENAPI_PATH = join(process.cwd(), 'docs/chatgpt-action/ironbase-preview-openapi.yaml');
const PRODUCTION_OPENAPI_PATH = join(process.cwd(), 'docs/chatgpt-action/ironbase-production-openapi.yaml');
const PRODUCTION_INSTRUCTIONS_PATH = join(process.cwd(), 'docs/chatgpt-action/ironbase-production-gpt-instructions.md');

type Schema = {
  $ref?: string;
  type?: string;
  required?: string[];
  properties?: Record<string, Schema>;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean;
  const?: unknown;
};

type Operation = {
  operationId?: string;
  'x-openai-isConsequential'?: boolean;
  requestBody?: { content?: { 'application/json'?: { schema?: Schema } } };
};

describe('GPT Builder Preview plan text OpenAPI contract', () => {
  const spec = yaml.load(readFileSync(OPENAPI_PATH, 'utf8'));
  const path = '/api/actions/chatgpt/plan-text';
  const paths = spec.paths as Record<string, Record<string, Operation>>;
  const operation = paths[path]?.post;

  it('parses with the unchanged Preview Worker server and exactly one consequential operation', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers).toEqual([{ url: 'https://powerlog-backend-preview.powerlog-api.workers.dev', description: 'Isolated PowerLog Preview Cloudflare Worker' }]);
    expect(Object.keys(paths)).toEqual([path]);
    const operationIds = Object.values(paths).flatMap((pathItem) => Object.values(pathItem).map((item) => item.operationId));
    expect(operationIds).toEqual(['sendTrainingPlanTextToIronBasePreview']);
    expect(operation?.['x-openai-isConsequential']).toBe(true);
  });

  it('exposes only seven simple fields and no plan JSON or nested construction schema', () => {
    const bodySchema = operation?.requestBody?.content?.['application/json']?.schema;
    expect(bodySchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['schemaVersion', 'source', 'sourcePlanId', 'idempotencyKey', 'planName', 'durationWeeks', 'planText'],
      properties: {
        schemaVersion: { type: 'integer', const: 1 },
        source: { type: 'string', const: 'chatgpt_project' },
        sourcePlanId: { type: 'string', minLength: 1 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 512 },
        planName: { type: 'string', minLength: 1 },
        durationWeeks: { type: 'integer', minimum: 1, maximum: 52 },
        planText: { type: 'string', minLength: 10, maxLength: 65536 },
      },
    });
    expect(bodySchema?.$ref).toBeUndefined();
    expect(Object.keys(bodySchema?.properties ?? {})).toEqual([
      'schemaVersion', 'source', 'sourcePlanId', 'idempotencyKey', 'planName', 'durationWeeks', 'planText',
    ]);
    expect(Object.values(bodySchema?.properties ?? {}).every((property) => property.$ref === undefined)).toBe(true);
    expect(JSON.stringify(spec)).not.toContain('planJson');
    expect(JSON.stringify(spec)).not.toContain('TrainingWeek');
    expect(JSON.stringify(spec)).not.toContain('plan-uploads');
  });
});

describe('GPT Builder Production plan text OpenAPI contract', () => {
  const spec = yaml.load(readFileSync(PRODUCTION_OPENAPI_PATH, 'utf8'));
  const path = '/api/actions/chatgpt/plan-text';
  const paths = spec.paths as Record<string, Record<string, Operation>>;
  const operation = paths[path]?.post;

  it('uses the verified Production Worker and exposes exactly one consequential action', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers).toEqual([{ url: 'https://powerlog-backend.powerlog-api.workers.dev', description: 'IronBase Production Cloudflare Worker' }]);
    expect(Object.keys(paths)).toEqual([path]);
    expect(operation?.operationId).toBe('sendTrainingPlanTextToIronBase');
    expect(operation?.['x-openai-isConsequential']).toBe(true);
  });

  it('matches the Worker seven-field request contract without Preview leakage', () => {
    const bodySchema = operation?.requestBody?.content?.['application/json']?.schema;
    expect(bodySchema).toMatchObject({
      type: 'object', additionalProperties: false,
      required: ['schemaVersion', 'source', 'sourcePlanId', 'idempotencyKey', 'planName', 'durationWeeks', 'planText'],
    });
    expect(Object.keys(bodySchema?.properties ?? {})).toEqual([
      'schemaVersion', 'source', 'sourcePlanId', 'idempotencyKey', 'planName', 'durationWeeks', 'planText',
    ]);
    const rendered = JSON.stringify(spec);
    expect(rendered).not.toContain('preview');
    expect(rendered).not.toContain('planJson');
    expect(rendered).not.toContain('plan-uploads');
  });

  it('keeps Production instructions separate from the Preview integration', () => {
    const instructions = readFileSync(PRODUCTION_INSTRUCTIONS_PATH, 'utf8');
    expect(instructions).toContain('IronBase Sync');
    expect(instructions).toContain('sendTrainingPlanTextToIronBase');
    expect(instructions).toContain('WeekPhase:');
    expect(instructions).toContain('SetNotes:');
    expect(instructions).toContain('Production Web');
    expect(instructions).not.toContain('IronBase Sync Preview');
    expect(instructions).not.toContain('Preview Web');
    expect(instructions).not.toContain('powerlog-backend-preview');
  });
});
