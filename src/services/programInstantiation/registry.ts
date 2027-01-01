import { preserveStructureRecalculateLoads } from './strategies/preserveStructureRecalculateLoads';
import type { ProgramInstantiationStrategy } from './types';

/**
 * Direct strategy resolver for program instantiation.
 * PowerLog uses a single canonical instantiation strategy (`preserveStructureRecalculateLoads`),
 * eliminating import-time `Map` registration indirection.
 */
export const resolveStrategy = (_templateKey?: string): ProgramInstantiationStrategy =>
  preserveStructureRecalculateLoads;
