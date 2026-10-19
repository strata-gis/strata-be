import { allocateSelectionBudget } from './discovery.selection-budget.js';
import { discoveryDecision } from './discovery.decision.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';
import { assertCompleteBrief, extractDeterministicBrief, type DiscoveryBrief } from './discovery.intent.js';
import { profileFor } from './discovery.profiles.js';
import { requestIdentity } from '../../core/idempotency.js';
import { existingRequest } from './discovery.idempotency.js';
import { coverageFor, compareCandidates, type DiscoveryCandidate } from './discovery.candidates.js';
import type { DiscoveryPriceSnapshot, SelectionItem } from './discovery.requests.repository.js';
import { object } from '../datahub/connectors/catalog.types.js';
import { VERIFICATION_POLICY } from './discovery.assessment.js';
import { shortlist } from './discovery.shortlist.js';
import type { DiscoveryProfile } from './discovery.profiles.js';

export interface PlanInput extends ManagedToolContext { brief: unknown; maxCredits?: number }
export interface SelectedRunInput extends ManagedToolContext {
  brief?: unknown; planId?: string; planVersion?: number; maxCredits?: number;
  selection?: Array<{ candidateId: string; mode: 'file' | 'service'; maxBytes?: number; allowUnverifiedContent?: boolean }>;
}
export function createDiscoveryPreviewService(deps: DiscoveryDeps, dispatch: () => Promise<void>) {
  async function prices(): Promise<DiscoveryPriceSnapshot> {
    const tools = ['catalog_search', 'web_search', 'web_fetch', 'datahub_extract'] as const;
    const rows = await Promise.all(tools.map((tool) => deps.pricingRepo.findToolPrice(tool)));
    return Object.fromEntries(tools.map((tool, i) => [tool, rows[i]?.credits ?? 1])) as unknown as DiscoveryPriceSnapshot;
  }
  async function authorize(user: UserContext, tool: string, input: ManagedToolContext) {
    if (!deps.enabled) throw forbidden('Discovery is not enabled for new starts', 'discovery_disabled');
    if (!(await deps.featureFlagsService.isToolAllowedForTier(user.tier, tool))) throw forbidden('Tool is not available for this tier', 'tool_not_allowed');
    await authorizeManagedTool(deps.auditService, user, tool, input);
  }
  async function getPlan(user: UserContext, id: string) {
    const plan = await deps.repo.findPlanForUser(id, user.id);
    if (!plan) throw notFound('Plan not found', 'discovery_plan_not_found');
    const candidateKeys = new Set(shortlist(plan.candidates.map((row) => row.data as unknown as DiscoveryCandidate), plan.profile as unknown as DiscoveryProfile).map((c) => c.key));
    return { decisionCase: discoveryDecision(plan), id: plan.id, version: plan.version, status: plan.status, phase: plan.phase, brief: plan.brief as unknown as DiscoveryBrief,
      profile: object(plan.profile), coverage: object(plan.coverage), candidates: plan.candidates.filter((row) => candidateKeys.has(row.key)).map((row) => ({ ...(row.data as unknown as DiscoveryCandidate), id: row.id })).sort(compareCandidates),
      diagnostics: object(plan.steps.find((s) => s.key === 'diagnostics')?.output),
      budget: { maxCredits: plan.budgetCredits, creditsUsed: plan.spentCredits,
        creditsCharged: ['QUEUED', 'RUNNING'].includes(plan.status) ? 0 : plan.spentCredits,
        reservedCredits: ['QUEUED', 'RUNNING'].includes(plan.status) ? plan.budgetCredits : 0, prices: plan.prices },
      limits: { passes: 3, webQueries: 4, pagesRead: 4, llmCompletions: 2 },
      steps: plan.steps.map((s) => ({ id: s.id, kind: s.kind, status: s.status, error: s.error, costCredits: s.costCredits })),
      error: plan.error, cancelRequested: plan.cancelRequested, createdAt: plan.createdAt.toISOString(), expiresAt: plan.expiresAt.toISOString() };
  }
  async function requestPlan(user: UserContext, input: PlanInput, key: unknown) {
    const identity = requestIdentity(user.id, key, 'plan', input);
    const previous = await existingRequest(deps.repo, identity);
    if (previous) return getPlan(user, previous);
    await authorize(user, 'discovery_search', input);
    const raw = assertCompleteBrief(input.brief);
    const brief = assertCompleteBrief(extractDeterministicBrief('', { ...raw,
      bbox: raw.aoi?.kind === 'istat' ? undefined : raw.bbox,
      administrativeCode: raw.aoi?.kind === 'istat' ? raw.aoi.code : raw.administrativeCode,
      aoiSource: raw.aoi?.kind === 'map' ? 'map' : 'explicit_bbox' }));
    if (raw.aoi?.kind === 'istat' && (raw.aoi.version !== brief.aoi?.version || JSON.stringify(raw.bbox) !== JSON.stringify(brief.bbox))) {
      throw conflict('Administrative area changed; resolve the area again', 'discovery_aoi_stale');
    }
    const profile = profileFor(brief.workflow, brief.profile)!;
    const maxCredits = input.maxCredits ?? 20;
    if (!Number.isInteger(maxCredits) || maxCredits < 0 || maxCredits > 20) throw badRequest('Search budget must be between 0 and 20 credits');
    const snapshot = await prices();
    if (maxCredits < snapshot.catalog_search) throw conflict('Budget does not cover registry search', 'discovery_budget_insufficient');
    const accountId = await deps.creditsService.resolveAccountId(user.id);
    try {
      const plan = await deps.repo.createPlan(identity, { accountId, workspaceId: input.workspaceId, brief, profile,
        budgetCredits: maxCredits, prices: snapshot });
      await dispatch();
      return getPlan(user, plan.id);
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const id = await existingRequest(deps.repo, identity);
      if (!id) throw error;
      return getPlan(user, id);
    }
  }
  async function requestSelectedRun(user: UserContext, input: SelectedRunInput, key: unknown) {
    if (!input.planId) throw conflict('An approved discovery plan is required', 'discovery_plan_required');
    const identity = requestIdentity(user.id, key, 'run', input);
    const previous = await existingRequest(deps.repo, identity);
    if (previous) return { id: previous, status: (await deps.repo.findRunForUser(previous, user.id))!.status, format: 'zip' as const };
    await authorize(user, 'discovery_run', input);
    const plan = await deps.repo.findPlanForUser(input.planId, user.id);
    if (!plan) throw notFound('Plan not found', 'discovery_plan_not_found');
    const maxCredits = input.maxCredits;
    if (object(plan.profile).verificationPolicy !== VERIFICATION_POLICY) throw conflict('Verification policy changed; refresh preview', 'discovery_plan_stale');
    if (!Number.isSafeInteger(maxCredits) || maxCredits! < 0 || maxCredits! > 1_000_000) throw badRequest('An explicit acquisition budget is required');
    const chosen = input.selection ?? [];
    if (!chosen.length || chosen.length > 48 || new Set(chosen.map((s) => s.candidateId)).size !== chosen.length) throw badRequest('Select 1–48 distinct candidates');
    const currentPrices = await prices();
    const previewPrices = plan.prices as unknown as DiscoveryPriceSnapshot;
    if (currentPrices.datahub_extract !== previewPrices.datahub_extract) throw conflict('Acquisition price changed; refresh the preview', 'discovery_price_changed');
    const snapshots: Array<DiscoveryCandidate & { id: string }> = [];
    const selected = chosen.map((item) => {
      const row = plan.candidates.find((c) => c.id === item.candidateId);
      if (!row) throw badRequest('Candidate does not belong to this plan');
      const candidate = row.data as unknown as DiscoveryCandidate;
      if (candidate.verificationPolicy !== VERIFICATION_POLICY) throw conflict('Candidate verification is obsolete', 'discovery_plan_stale');
      if (candidate.spatialStatus === 'incompatible' || candidate.content?.kind === 'table' || candidate.content?.status === 'rejected') throw conflict('Candidate cannot be imported as GIS', 'discovery_candidate_unverified');
      if (item.mode === 'file' && candidate.distribution.protocol === 'HTTP' && candidate.content?.status !== 'identified'
        && (item.allowUnverifiedContent !== true || !Number.isSafeInteger(item.maxBytes) || item.maxBytes! < 1)) {
        throw conflict('Unverified content requires explicit consent and a byte limit', 'discovery_content_consent_required');
      }
      if (!candidate.modes.includes(item.mode) || !['publisher', 'license', 'protocol', 'freshness'].every((id) => candidate.checks.some((c) => c.id === id && c.passed))) {
        throw conflict('Candidate needs verification or review', 'discovery_candidate_unverified');
      }
      snapshots.push({ ...candidate, modes: [item.mode], id: row.id });
      return { candidateId: row.id, mode: item.mode, maxBytes: item.maxBytes, estimatedBytes: candidate.estimatedBytes, allowUnverifiedContent: item.allowUnverifiedContent === true };
    });
    const limits = allocateSelectionBudget(selected, maxCredits!, currentPrices.datahub_extract);
    const selection: SelectionItem[] = selected.map((item, index) => ({ candidateId: item.candidateId, mode: item.mode, allowUnverifiedContent: item.allowUnverifiedContent, ...limits[index]! }));
    const accountId = await deps.creditsService.resolveAccountId(user.id);
    try {
      const run = await deps.repo.createSelectedRun(identity, { accountId, planId: plan.id, planVersion: input.planVersion ?? 0,
        selection, budgetCredits: maxCredits!, metadata: { candidates: snapshots, prices: currentPrices,
          coverage: coverageFor(plan.profile as never, snapshots), projectCoverage: plan.coverage, results: [] } });
      await dispatch();
      return { id: run.id, status: run.status, format: 'zip' as const, createdAt: run.createdAt.toISOString() };
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const id = await existingRequest(deps.repo, identity);
      if (!id) throw error;
      return { id, status: (await deps.repo.findRunForUser(id, user.id))!.status, format: 'zip' as const };
    }
  }
  return { requestPlan, getPlan, requestSelectedRun };
}
