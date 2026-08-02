import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/index.js';
import { conflict, notFound, unprocessable } from '../../core/errors.js';
import type { GalleryRepository } from './gallery.repository.js';
import type {
  GalleryListQuery,
  GalleryRuleBody,
  GalleryRulePatchBody,
  GallerySkillBody,
  GallerySkillPatchBody,
  GallerySource,
} from './gallery.schema.js';

const ALLOWED_LICENSES = new Set(['CC-BY-4.0', 'MIT']);
const contentHash = (content: string): string => createHash('sha256').update(content, 'utf8').digest('hex');
const normalizeCategory = (value: string): string => value.trim().toLowerCase();
const normalizeTags = (values: string[]): string[] => [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))];

function validateLicense(license: string | undefined): void {
  if (license !== undefined && !ALLOWED_LICENSES.has(license)) {
    throw unprocessable('License is not approved for public gallery content', 'gallery_license_not_allowed');
  }
}

function common(row: {
  id: string; slug: string; name: string; description: string; category: string; tags: string[];
  source: Prisma.JsonValue; license: string; attribution: string; trustLevel: 'CURATED' | 'VERIFIED';
  enabled: boolean; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    tags: row.tags,
    source: row.source as GallerySource,
    license: row.license,
    attribution: row.attribution,
    trustLevel: row.trustLevel,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const toSkillSummary = (row: Parameters<typeof common>[0]) => ({ type: 'skill' as const, ...common(row) });
const toRuleSummary = (row: Parameters<typeof common>[0] & { globs: string[]; alwaysApply: boolean }) => ({
  type: 'rule' as const,
  ...common(row),
  globs: row.globs,
  alwaysApply: row.alwaysApply,
});

function normalizeCommon<T extends {
  category?: string; tags?: string[]; license?: string; content?: string; source?: GallerySource;
}>(input: T) {
  validateLicense(input.license);
  return {
    ...input,
    ...(input.category !== undefined ? { category: normalizeCategory(input.category) } : {}),
    ...(input.tags !== undefined ? { tags: normalizeTags(input.tags) } : {}),
    ...(input.content !== undefined ? { contentHash: contentHash(input.content) } : {}),
    ...(input.source !== undefined ? { source: input.source as Prisma.InputJsonValue } : {}),
  };
}

export function createGalleryService(deps: { repo: GalleryRepository }) {
  const { repo } = deps;
  return {
    async listSkills(query: GalleryListQuery) {
      return { items: (await repo.listSkills(query)).map(toSkillSummary) };
    },
    async listRules(query: GalleryListQuery) {
      return { items: (await repo.listRules(query)).map(toRuleSummary) };
    },
    async getSkill(slug: string) {
      const row = await repo.findPublishedSkill(slug);
      if (!row) throw notFound('Gallery skill not found', 'gallery_skill_not_found');
      return { ...toSkillSummary(row), content: row.content };
    },
    async getRule(slug: string) {
      const row = await repo.findPublishedRule(slug);
      if (!row) throw notFound('Gallery rule not found', 'gallery_rule_not_found');
      return { ...toRuleSummary(row), content: row.content };
    },
    async createSkill(input: GallerySkillBody) {
      if (await repo.findSkill(input.slug)) throw conflict('Gallery skill slug already exists', 'gallery_skill_slug_taken');
      const row = await repo.createSkill({
        ...normalizeCommon(input),
        contentHash: contentHash(input.content),
        source: input.source as Prisma.InputJsonValue,
      });
      return { ...toSkillSummary(row), content: row.content };
    },
    async createRule(input: GalleryRuleBody) {
      if (await repo.findRule(input.slug)) throw conflict('Gallery rule slug already exists', 'gallery_rule_slug_taken');
      const row = await repo.createRule({
        ...normalizeCommon(input),
        contentHash: contentHash(input.content),
        source: input.source as Prisma.InputJsonValue,
      });
      return { ...toRuleSummary(row), content: row.content };
    },
    async updateSkill(slug: string, input: GallerySkillPatchBody) {
      if (!await repo.findSkill(slug)) throw notFound('Gallery skill not found', 'gallery_skill_not_found');
      const row = await repo.updateSkill(slug, normalizeCommon(input));
      return { ...toSkillSummary(row), content: row.content };
    },
    async updateRule(slug: string, input: GalleryRulePatchBody) {
      if (!await repo.findRule(slug)) throw notFound('Gallery rule not found', 'gallery_rule_not_found');
      const row = await repo.updateRule(slug, normalizeCommon(input));
      return { ...toRuleSummary(row), content: row.content };
    },
    async deleteSkill(slug: string) {
      if ((await repo.deleteSkill(slug)).count === 0) throw notFound('Gallery skill not found', 'gallery_skill_not_found');
      return { success: true };
    },
    async deleteRule(slug: string) {
      if ((await repo.deleteRule(slug)).count === 0) throw notFound('Gallery rule not found', 'gallery_rule_not_found');
      return { success: true };
    },
  };
}

export type GalleryService = ReturnType<typeof createGalleryService>;
