import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/index.js';
import { conflict, notFound, unprocessable } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import type { GalleryRepository } from './gallery.repository.js';
import type {
  GalleryListQuery,
  GalleryPackBody,
  GalleryPackCloneBody,
  GalleryPackPatchBody,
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

function packConnectors(value: Prisma.JsonValue): Array<{ slug: string; enabled?: boolean }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !('slug' in item) || typeof item.slug !== 'string') return [];
    return [{ slug: item.slug, ...(typeof item.enabled === 'boolean' ? { enabled: item.enabled } : {}) }];
  });
}

const toPackSummary = (row: Parameters<typeof common>[0] & { skillSlugs: string[]; ruleSlugs: string[]; connectors: Prisma.JsonValue }) => ({
  type: 'pack' as const,
  ...common(row),
  skills: row.skillSlugs,
  rules: row.ruleSlugs,
  connectors: packConnectors(row.connectors),
});

function serializePackContent(input: { name: string; description: string; skills: string[]; rules: string[]; connectors?: Array<{ slug: string; enabled?: boolean }> }): string {
  return `${JSON.stringify({
    name: input.name,
    description: input.description,
    version: '1.0.0',
    skills: input.skills,
    rules: input.rules,
    connectors: input.connectors ?? [],
  }, null, 2)}\n`;
}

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

export function createGalleryService(deps: {
  repo: GalleryRepository;
  authorize?: WorkspaceAuthorizer;
  enableConnectors?: (user: UserContext, connectors: Array<{ slug: string; enabled?: boolean }>) => Promise<void>;
}) {
  const { repo } = deps;

  async function assertPackChildren(skills: string[], rules: string[]): Promise<void> {
    for (const slug of skills) {
      if (!await repo.findPublishedSkill(slug)) throw unprocessable(`Gallery pack references missing skill: ${slug}`, 'gallery_pack_child_missing');
    }
    for (const slug of rules) {
      if (!await repo.findPublishedRule(slug)) throw unprocessable(`Gallery pack references missing rule: ${slug}`, 'gallery_pack_child_missing');
    }
  }

  async function packDetail(row: Awaited<ReturnType<GalleryRepository['findPublishedPack']>>) {
    if (!row) throw notFound('Gallery pack not found', 'gallery_pack_not_found');
    const children = [];
    for (const slug of row.skillSlugs) {
      const skill = await repo.findPublishedSkill(slug);
      if (skill) children.push({ type: 'skill' as const, slug: skill.slug, name: skill.name, description: skill.description, enabled: skill.enabled });
    }
    for (const slug of row.ruleSlugs) {
      const rule = await repo.findPublishedRule(slug);
      if (rule) children.push({ type: 'rule' as const, slug: rule.slug, name: rule.name, description: rule.description, enabled: rule.enabled });
    }
    return { ...toPackSummary(row), content: row.content, children };
  }

  return {
    async listSkills(query: GalleryListQuery) {
      return { items: (await repo.listSkills(query)).map(toSkillSummary) };
    },
    async listRules(query: GalleryListQuery) {
      return { items: (await repo.listRules(query)).map(toRuleSummary) };
    },
    async listPacks(query: GalleryListQuery) {
      return { items: (await repo.listPacks(query)).map(toPackSummary) };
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
    async getPack(slug: string) {
      return packDetail(await repo.findPublishedPack(slug));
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
    async createPack(input: GalleryPackBody) {
      if (await repo.findPack(input.slug)) throw conflict('Gallery pack slug already exists', 'gallery_pack_slug_taken');
      await assertPackChildren(input.skills, input.rules);
      const content = serializePackContent(input);
      const { skills, rules, connectors, slug, ...rest } = input;
      const row = await repo.createPack({
        slug,
        ...normalizeCommon({ ...rest, content }),
        skillSlugs: skills,
        ruleSlugs: rules,
        connectors: (connectors ?? []) as Prisma.InputJsonValue,
        contentHash: contentHash(content),
        source: input.source as Prisma.InputJsonValue,
      });
      return packDetail(row);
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
    async updatePack(slug: string, input: GalleryPackPatchBody) {
      const existing = await repo.findPack(slug);
      if (!existing) throw notFound('Gallery pack not found', 'gallery_pack_not_found');
      const skills = input.skills ?? existing.skillSlugs;
      const rules = input.rules ?? existing.ruleSlugs;
      if (input.skills || input.rules) await assertPackChildren(skills, rules);
      const content = serializePackContent({
        name: input.name ?? existing.name,
        description: input.description ?? existing.description,
        skills,
        rules,
        connectors: input.connectors ?? packConnectors(existing.connectors),
      });
      const row = await repo.updatePack(slug, {
        ...normalizeCommon({
          name: input.name,
          description: input.description,
          category: input.category,
          tags: input.tags,
          source: input.source,
          license: input.license,
          attribution: input.attribution,
          trustLevel: input.trustLevel,
          enabled: input.enabled,
          content,
        }),
        skillSlugs: skills,
        ruleSlugs: rules,
        ...(input.connectors ? { connectors: input.connectors as Prisma.InputJsonValue } : {}),
      });
      return packDetail(row);
    },
    async deleteSkill(slug: string) {
      if ((await repo.deleteSkill(slug)).count === 0) throw notFound('Gallery skill not found', 'gallery_skill_not_found');
      return { success: true };
    },
    async deleteRule(slug: string) {
      if ((await repo.deleteRule(slug)).count === 0) throw notFound('Gallery rule not found', 'gallery_rule_not_found');
      return { success: true };
    },
    async deletePack(slug: string) {
      if ((await repo.deletePack(slug)).count === 0) throw notFound('Gallery pack not found', 'gallery_pack_not_found');
      return { success: true };
    },
    async clonePack(user: UserContext, slug: string, input: GalleryPackCloneBody) {
      if (!deps.authorize) throw unprocessable('Workspace authorization is not configured', 'gallery_clone_unavailable');
      const pack = await repo.findPublishedPack(slug);
      if (!pack) throw notFound('Gallery pack not found', 'gallery_pack_not_found');
      await deps.authorize(user, input.workspaceId, 'write');
      const skills = [];
      for (const childSlug of pack.skillSlugs) {
        const published = await repo.findPublishedSkill(childSlug);
        if (!published) continue;
        skills.push({ slug: published.slug, name: published.name, description: published.description, content: published.content });
      }
      const rules = [];
      for (const childSlug of pack.ruleSlugs) {
        const published = await repo.findPublishedRule(childSlug);
        if (!published) continue;
        rules.push({
          slug: published.slug, name: published.name, description: published.description,
          content: published.content, globs: published.globs, alwaysApply: published.alwaysApply,
        });
      }
      const items = await repo.clonePackToWorkspace({ workspaceId: input.workspaceId, skills, rules });
      await deps.enableConnectors?.(user, packConnectors(pack.connectors));
      return { slug: pack.slug, workspaceId: input.workspaceId, items };
    },
  };
}

export type GalleryService = ReturnType<typeof createGalleryService>;
