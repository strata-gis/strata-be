import { Type } from 'typebox';

export const WorkspaceIdParams = Type.Object({ id: Type.String({ minLength: 1 }) });
export const RuleParams = Type.Object({
  id: Type.String({ minLength: 1 }),
  ruleId: Type.String({ minLength: 1 }),
});
export const SkillParams = Type.Object({
  id: Type.String({ minLength: 1 }),
  skillId: Type.String({ minLength: 1 }),
});

const Slug = Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-z0-9][a-z0-9-_]*$' });

export const AgentRuleBody = Type.Object({
  slug: Slug,
  name: Type.String({ minLength: 1, maxLength: 200 }),
  description: Type.Optional(Type.String({ maxLength: 2000 })),
  globs: Type.Optional(Type.Array(Type.String({ maxLength: 200 }))),
  alwaysApply: Type.Optional(Type.Boolean()),
  enabled: Type.Optional(Type.Boolean()),
  content: Type.String({ maxLength: 200000 }),
  sortOrder: Type.Optional(Type.Integer()),
}, { additionalProperties: false });

export const AgentRulePatchBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  description: Type.Optional(Type.String({ maxLength: 2000 })),
  globs: Type.Optional(Type.Array(Type.String({ maxLength: 200 }))),
  alwaysApply: Type.Optional(Type.Boolean()),
  enabled: Type.Optional(Type.Boolean()),
  content: Type.Optional(Type.String({ maxLength: 200000 })),
  sortOrder: Type.Optional(Type.Integer()),
}, { additionalProperties: false });

export const AgentRuleResponse = Type.Object({
  id: Type.String(),
  slug: Type.String(),
  name: Type.String(),
  description: Type.Union([Type.String(), Type.Null()]),
  globs: Type.Array(Type.String()),
  alwaysApply: Type.Boolean(),
  enabled: Type.Boolean(),
  content: Type.String(),
  sortOrder: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const AgentRulesResponse = Type.Object({ items: Type.Array(AgentRuleResponse) });

export const AgentSkillBody = Type.Object({
  slug: Slug,
  name: Type.String({ minLength: 1, maxLength: 200 }),
  description: Type.String({ minLength: 1, maxLength: 2000 }),
  enabled: Type.Optional(Type.Boolean()),
  content: Type.String({ maxLength: 200000 }),
  sortOrder: Type.Optional(Type.Integer()),
}, { additionalProperties: false });

export const AgentSkillPatchBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  description: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
  enabled: Type.Optional(Type.Boolean()),
  content: Type.Optional(Type.String({ maxLength: 200000 })),
  sortOrder: Type.Optional(Type.Integer()),
}, { additionalProperties: false });

export const AgentSkillResponse = Type.Object({
  id: Type.String(),
  slug: Type.String(),
  name: Type.String(),
  description: Type.String(),
  enabled: Type.Boolean(),
  content: Type.String(),
  sortOrder: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const AgentSkillsResponse = Type.Object({ items: Type.Array(AgentSkillResponse) });

export const DeleteResponse = Type.Object({ success: Type.Boolean() });
