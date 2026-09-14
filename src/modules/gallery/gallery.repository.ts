import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export interface GalleryFilter {
  category?: string | undefined;
  q?: string | undefined;
}

function publishedWhere(filter: GalleryFilter) {
  return {
    enabled: true,
    ...(filter.category ? { category: filter.category } : {}),
    ...(filter.q ? {
      OR: [
        { slug: { contains: filter.q, mode: 'insensitive' as const } },
        { name: { contains: filter.q, mode: 'insensitive' as const } },
        { description: { contains: filter.q, mode: 'insensitive' as const } },
        { tags: { has: filter.q.toLowerCase() } },
      ],
    } : {}),
  };
}

export function createGalleryRepository(prisma: Database) {
  return {
    listSkills(filter: GalleryFilter) {
      return prisma.gallerySkill.findMany({ where: publishedWhere(filter), orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    },
    listRules(filter: GalleryFilter) {
      return prisma.galleryRule.findMany({ where: publishedWhere(filter), orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    },
    listPacks(filter: GalleryFilter) {
      return prisma.galleryPluginPack.findMany({ where: publishedWhere(filter), orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    },
    findPublishedSkill(slug: string) {
      return prisma.gallerySkill.findFirst({ where: { slug, enabled: true } });
    },
    findPublishedRule(slug: string) {
      return prisma.galleryRule.findFirst({ where: { slug, enabled: true } });
    },
    findPublishedPack(slug: string) {
      return prisma.galleryPluginPack.findFirst({ where: { slug, enabled: true } });
    },
    findSkill(slug: string) { return prisma.gallerySkill.findUnique({ where: { slug } }); },
    findRule(slug: string) { return prisma.galleryRule.findUnique({ where: { slug } }); },
    findPack(slug: string) { return prisma.galleryPluginPack.findUnique({ where: { slug } }); },
    createSkill(data: Prisma.GallerySkillUncheckedCreateInput) { return prisma.gallerySkill.create({ data }); },
    createRule(data: Prisma.GalleryRuleUncheckedCreateInput) { return prisma.galleryRule.create({ data }); },
    createPack(data: Prisma.GalleryPluginPackUncheckedCreateInput) { return prisma.galleryPluginPack.create({ data }); },
    updateSkill(slug: string, data: Prisma.GallerySkillUpdateInput) {
      return prisma.gallerySkill.update({ where: { slug }, data });
    },
    updateRule(slug: string, data: Prisma.GalleryRuleUpdateInput) {
      return prisma.galleryRule.update({ where: { slug }, data });
    },
    updatePack(slug: string, data: Prisma.GalleryPluginPackUpdateInput) {
      return prisma.galleryPluginPack.update({ where: { slug }, data });
    },
    deleteSkill(slug: string) { return prisma.gallerySkill.deleteMany({ where: { slug } }); },
    deleteRule(slug: string) { return prisma.galleryRule.deleteMany({ where: { slug } }); },
    deletePack(slug: string) { return prisma.galleryPluginPack.deleteMany({ where: { slug } }); },
    upsertSeedSkill(data: Prisma.GallerySkillUncheckedCreateInput) {
      return prisma.gallerySkill.upsert({ where: { slug: data.slug }, create: data, update: data });
    },
    upsertSeedRule(data: Prisma.GalleryRuleUncheckedCreateInput) {
      return prisma.galleryRule.upsert({ where: { slug: data.slug }, create: data, update: data });
    },
    upsertSeedPack(data: Prisma.GalleryPluginPackUncheckedCreateInput) {
      return prisma.galleryPluginPack.upsert({ where: { slug: data.slug }, create: data, update: data });
    },
    disableMissingSeedSkills(seedPaths: string[]) {
      return prisma.gallerySkill.updateMany({ where: { seedPath: { not: null, notIn: seedPaths } }, data: { enabled: false } });
    },
    disableMissingSeedRules(seedPaths: string[]) {
      return prisma.galleryRule.updateMany({ where: { seedPath: { not: null, notIn: seedPaths } }, data: { enabled: false } });
    },
    disableMissingSeedPacks(seedPaths: string[]) {
      return prisma.galleryPluginPack.updateMany({ where: { seedPath: { not: null, notIn: seedPaths } }, data: { enabled: false } });
    },
    async clonePackToWorkspace(input: {
      workspaceId: string;
      skills: Array<{ slug: string; name: string; description: string; content: string }>;
      rules: Array<{ slug: string; name: string; description: string; content: string; globs: string[]; alwaysApply: boolean }>;
    }) {
      return prisma.$transaction(async (tx) => {
        const items: Array<{ type: 'skill' | 'rule'; slug: string; status: 'copied' | 'existing' }> = [];
        const skillMax = await tx.agentSkill.aggregate({ where: { workspaceId: input.workspaceId }, _max: { sortOrder: true } });
        const ruleMax = await tx.agentRule.aggregate({ where: { workspaceId: input.workspaceId }, _max: { sortOrder: true } });
        let skillOrder = (skillMax._max.sortOrder ?? -1) + 1;
        let ruleOrder = (ruleMax._max.sortOrder ?? -1) + 1;
        for (const skill of input.skills) {
          const existing = await tx.agentSkill.findUnique({
            where: { workspaceId_slug: { workspaceId: input.workspaceId, slug: skill.slug } },
          });
          if (existing) {
            items.push({ type: 'skill', slug: skill.slug, status: 'existing' });
            continue;
          }
          await tx.agentSkill.create({
            data: { workspaceId: input.workspaceId, ...skill, enabled: true, sortOrder: skillOrder },
          });
          skillOrder += 1;
          items.push({ type: 'skill', slug: skill.slug, status: 'copied' });
        }
        for (const rule of input.rules) {
          const existing = await tx.agentRule.findUnique({
            where: { workspaceId_slug: { workspaceId: input.workspaceId, slug: rule.slug } },
          });
          if (existing) {
            items.push({ type: 'rule', slug: rule.slug, status: 'existing' });
            continue;
          }
          await tx.agentRule.create({
            data: { workspaceId: input.workspaceId, ...rule, enabled: true, sortOrder: ruleOrder },
          });
          ruleOrder += 1;
          items.push({ type: 'rule', slug: rule.slug, status: 'copied' });
        }
        return items;
      });
    },
  };
}

export type GalleryRepository = ReturnType<typeof createGalleryRepository>;
