import { hasIdempotencyPayloadConflict } from './chatgptPlanInbox';

describe('hasIdempotencyPayloadConflict', () => {
  const existing = { payload_hash: 'a'.repeat(64), payload_json: '{"weeks":5}' };

  it('accepts an exact idempotent retry', () => {
    expect(hasIdempotencyPayloadConflict(existing, existing.payload_hash, existing.payload_json)).toBe(false);
  });

  it('rejects the same idempotency key when the payload changes', () => {
    expect(hasIdempotencyPayloadConflict(existing, existing.payload_hash, '{"weeks":4}')).toBe(true);
  });
});
