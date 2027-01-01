import { describe, expect, it } from '@jest/globals';

import { resolveStrategy } from '@/src/services/programInstantiation/registry';
import { preserveStructureRecalculateLoads } from '@/src/services/programInstantiation/strategies/preserveStructureRecalculateLoads';

describe('programInstantiation/registry (direct strategy resolution)', () => {
  it('resolves directly to preserveStructureRecalculateLoads without Map registration side effects', () => {
    expect(resolveStrategy()).toBe(preserveStructureRecalculateLoads);
    expect(resolveStrategy('seed-program-531')).toBe(preserveStructureRecalculateLoads);
    expect(resolveStrategy('custom-template')).toBe(preserveStructureRecalculateLoads);
  });
});
