import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export interface GalleryFilter {
  category?: string | undefined;
  q?: string | undefined;
}

function skillWhere(filter: GalleryFilter): Prisma.GallerySkillWhereInput {
  return {
    enabled: true,
    ...(filter.category ? { category: filter.category } : {}),
    ...(filter.q ? {
      OR: [
        { slug: { contains: filter.q, mode: 'insensitive' } },
        { name: { contains: filter.q, mode: 'insensitive' } },
        { description: { contains: filter.q, mode: 'insensitive' } },
        { tags: { has: filter.q.toLowerCase() } },
      ],
    } : {}),
  };
}

function ruleWhere(filter: GalleryFilter): Prisma.GalleryRuleWhereInput {
  return {
    enabled: true,
    ...(filter.category ? { category: filter.category } : {}),
    ...(filter.q ? {
      OR: [
        { slug: { contains: filter.q, mode: 'insensitive' } },
        { name: { contains: filter.q, mode: 'insensitive' } },
        { description: { contains: filter.q, mode: 'insensitive' } },
        { tags: { has: filter.q.toLowerCase() } },
      ],
    } : {}),
  };
}

export function createGalleryRepository(prisma: Database) {
  return {
    listSkills(filter: GalleryFilter) {
      return prisma.gallerySkill.findMany({ where: skillWhere(filter), orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    },
    listRules(filter: GalleryFilter) {
      return prisma.galleryRule.findMany({ where: ruleWhere(filter), orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    },
    findPublishedSkill(slug: string) {
      return prisma.gallerySkill.findFirst({ where: { slug, enabled: true } });
    },
    findPublishedRule(slug: string) {
      return prisma.galleryRule.findFirst({ where: { slug, enabled: true } });
    },
    findSkill(slug: string) { return prisma.gallerySkill.findUnique({ where: { slug } }); },
    findRule(slug: string) { return prisma.galleryRule.findUnique({ where: { slug } }); },
    createSkill(data: Prisma.GallerySkillUncheckedCreateInput) { return prisma.gallerySkill.create({ data }); },
    createRule(data: Prisma.GalleryRuleUncheckedCreateInput) { return prisma.galleryRule.create({ data }); },
    updateSkill(slug: string, data: Prisma.GallerySkillUpdateInput) {
      return prisma.gallerySkill.update({ where: { slug }, data });
    },
    updateRule(slug: string, data: Prisma.GalleryRuleUpdateInput) {
      return prisma.galleryRule.update({ where: { slug }, data });
    },
    deleteSkill(slug: string) { return prisma.gallerySkill.deleteMany({ where: { slug } }); },
    deleteRule(slug: string) { return prisma.galleryRule.deleteMany({ where: { slug } }); },
    upsertSeedSkill(data: Prisma.GallerySkillUncheckedCreateInput) {
      return prisma.gallerySkill.upsert({ where: { slug: data.slug }, create: data, update: data });
    },
    upsertSeedRule(data: Prisma.GalleryRuleUncheckedCreateInput) {
      return prisma.galleryRule.upsert({ where: { slug: data.slug }, create: data, update: data });
    },
    disableMissingSeedSkills(seedPaths: string[]) {
      return prisma.gallerySkill.updateMany({ where: { seedPath: { not: null, notIn: seedPaths } }, data: { enabled: false } });
    },
    disableMissingSeedRules(seedPaths: string[]) {
      return prisma.galleryRule.updateMany({ where: { seedPath: { not: null, notIn: seedPaths } }, data: { enabled: false } });
    },
  };
}

export type GalleryRepository = ReturnType<typeof createGalleryRepository>;
