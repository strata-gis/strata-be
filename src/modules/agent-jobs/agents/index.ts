import type { AgentDefinition } from '../agent-jobs.types.js';
import { demoAreaReportDefinition } from './demo-area-report/definition.js';
import { createScreeningVincoliDefinition } from './screening-vincoli/definition.js';

/** Agents shipped with the backend. Tests inject their own definitions through AppDeps. */
export const DEFAULT_AGENT_DEFINITIONS: readonly AgentDefinition[] = [demoAreaReportDefinition, createScreeningVincoliDefinition()];
