import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createInstructionsRepository(prisma: Database) {
  return {
    listRules(workspaceId: string) {
      return prisma.agentRule.findMany({ where: { workspaceId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    },

    findRule(workspaceId: string, ruleId: string) {
      return prisma.agentRule.findFirst({ where: { id: ruleId, workspaceId } });
    },

    findRuleBySlug(workspaceId: string, slug: string) {
      return prisma.agentRule.findUnique({ where: { workspaceId_slug: { workspaceId, slug } } });
    },

    createRule(input: {
      workspaceId: string;
      slug: string;
      name: string;
      description?: string;
      globs?: string[];
      alwaysApply?: boolean;
      enabled?: boolean;
      content: string;
      sortOrder?: number;
    }) {
      return prisma.agentRule.create({ data: input });
    },

    updateRule(workspaceId: string, ruleId: string, data: Prisma.AgentRuleUpdateInput) {
      return prisma.agentRule.update({ where: { id: ruleId, workspaceId }, data });
    },

    deleteRule(workspaceId: string, ruleId: string) {
      return prisma.agentRule.deleteMany({ where: { id: ruleId, workspaceId } });
    },

    listSkills(workspaceId: string) {
      return prisma.agentSkill.findMany({ where: { workspaceId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    },

    findSkill(workspaceId: string, skillId: string) {
      return prisma.agentSkill.findFirst({ where: { id: skillId, workspaceId } });
    },

    findSkillBySlug(workspaceId: string, slug: string) {
      return prisma.agentSkill.findUnique({ where: { workspaceId_slug: { workspaceId, slug } } });
    },

    createSkill(input: {
      workspaceId: string;
      slug: string;
      name: string;
      description: string;
      enabled?: boolean;
      content: string;
      sortOrder?: number;
    }) {
      return prisma.agentSkill.create({ data: input });
    },

    updateSkill(workspaceId: string, skillId: string, data: Prisma.AgentSkillUpdateInput) {
      return prisma.agentSkill.update({ where: { id: skillId, workspaceId }, data });
    },

    deleteSkill(workspaceId: string, skillId: string) {
      return prisma.agentSkill.deleteMany({ where: { id: skillId, workspaceId } });
    },
  };
}

export type InstructionsRepository = ReturnType<typeof createInstructionsRepository>;
