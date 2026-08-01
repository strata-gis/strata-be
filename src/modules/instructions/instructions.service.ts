import { conflict, notFound } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { InstructionsRepository } from './instructions.repository.js';
import type { WorkspaceAuthorizer, WorkspaceCapability } from '../workspaces/workspaces.authorizer.js';

function toRule(row: {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  globs: string[];
  alwaysApply: boolean;
  enabled: boolean;
  content: string;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    globs: row.globs,
    alwaysApply: row.alwaysApply,
    enabled: row.enabled,
    content: row.content,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toSkill(row: {
  id: string;
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  content: string;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    content: row.content,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createInstructionsService(deps: { repo: InstructionsRepository; authorize: WorkspaceAuthorizer }) {
  const { repo, authorize } = deps;

  async function requireWorkspace(user: UserContext, workspaceId: string, capability: WorkspaceCapability) {
    return (await authorize(user, workspaceId, capability)).workspace;
  }

  return {
    async listRules(user: UserContext, workspaceId: string) {
      const workspace = await requireWorkspace(user, workspaceId, 'read');
      return { items: (await repo.listRules(workspace.id)).map(toRule) };
    },

    async createRule(
      user: UserContext,
      workspaceId: string,
      input: {
        slug: string;
        name: string;
        description?: string;
        globs?: string[];
        alwaysApply?: boolean;
        enabled?: boolean;
        content: string;
        sortOrder?: number;
      },
    ) {
      const workspace = await requireWorkspace(user, workspaceId, 'write');
      const existing = await repo.findRuleBySlug(workspace.id, input.slug);
      if (existing) throw conflict('A rule with this slug already exists', 'rule_slug_taken');
      return toRule(await repo.createRule({ workspaceId: workspace.id, ...input }));
    },

    async updateRule(
      user: UserContext,
      workspaceId: string,
      ruleId: string,
      input: {
        name?: string;
        description?: string;
        globs?: string[];
        alwaysApply?: boolean;
        enabled?: boolean;
        content?: string;
        sortOrder?: number;
      },
    ) {
      const workspace = await requireWorkspace(user, workspaceId, 'write');
      const existing = await repo.findRule(workspace.id, ruleId);
      if (!existing) throw notFound('Rule not found', 'rule_not_found');
      return toRule(await repo.updateRule(workspace.id, ruleId, input));
    },

    async deleteRule(user: UserContext, workspaceId: string, ruleId: string) {
      const workspace = await requireWorkspace(user, workspaceId, 'write');
      const deleted = await repo.deleteRule(workspace.id, ruleId);
      if (deleted.count === 0) throw notFound('Rule not found', 'rule_not_found');
      return { success: true };
    },

    async listSkills(user: UserContext, workspaceId: string) {
      const workspace = await requireWorkspace(user, workspaceId, 'read');
      return { items: (await repo.listSkills(workspace.id)).map(toSkill) };
    },

    async createSkill(
      user: UserContext,
      workspaceId: string,
      input: { slug: string; name: string; description: string; enabled?: boolean; content: string; sortOrder?: number },
    ) {
      const workspace = await requireWorkspace(user, workspaceId, 'write');
      const existing = await repo.findSkillBySlug(workspace.id, input.slug);
      if (existing) throw conflict('A skill with this slug already exists', 'skill_slug_taken');
      return toSkill(await repo.createSkill({ workspaceId: workspace.id, ...input }));
    },

    async updateSkill(
      user: UserContext,
      workspaceId: string,
      skillId: string,
      input: { name?: string; description?: string; enabled?: boolean; content?: string; sortOrder?: number },
    ) {
      const workspace = await requireWorkspace(user, workspaceId, 'write');
      const existing = await repo.findSkill(workspace.id, skillId);
      if (!existing) throw notFound('Skill not found', 'skill_not_found');
      return toSkill(await repo.updateSkill(workspace.id, skillId, input));
    },

    async deleteSkill(user: UserContext, workspaceId: string, skillId: string) {
      const workspace = await requireWorkspace(user, workspaceId, 'write');
      const deleted = await repo.deleteSkill(workspace.id, skillId);
      if (deleted.count === 0) throw notFound('Skill not found', 'skill_not_found');
      return { success: true };
    },
  };
}

export type InstructionsService = ReturnType<typeof createInstructionsService>;
