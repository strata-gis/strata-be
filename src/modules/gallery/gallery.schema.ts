import { Type, type Static } from 'typebox';

const Slug = Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-z0-9][a-z0-9-_]*$' });
const Name = Type.String({ minLength: 1, maxLength: 200 });
const Description = Type.String({ minLength: 1, maxLength: 2000 });
const Category = Type.String({ minLength: 1, maxLength: 100, pattern: '^[a-z0-9][a-z0-9-_]*$' });
const Tags = Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 32 });
const License = Type.String({ minLength: 1, maxLength: 100 });
const Attribution = Type.String({ minLength: 1, maxLength: 2000 });
const Content = Type.String({ minLength: 1, maxLength: 200000 });
const TrustLevel = Type.Union([Type.Literal('CURATED'), Type.Literal('VERIFIED')]);

export const GallerySourceSchema = Type.Object({
  kind: Type.Union([Type.Literal('paper'), Type.Literal('blog'), Type.Literal('github'), Type.Literal('dataset')]),
  url: Type.String({ minLength: 1, maxLength: 2000, pattern: '^https://' }),
  title: Type.String({ minLength: 1, maxLength: 500 }),
  doi: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  author: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  year: Type.Optional(Type.Integer({ minimum: 1900, maximum: 2200 })),
}, { additionalProperties: false });

const CommonWriteProperties = {
  name: Name,
  description: Description,
  content: Content,
  category: Category,
  tags: Tags,
  source: GallerySourceSchema,
  license: License,
  attribution: Attribution,
  trustLevel: Type.Optional(TrustLevel),
  enabled: Type.Optional(Type.Boolean()),
};

export const GallerySkillBody = Type.Object({ slug: Slug, ...CommonWriteProperties }, { additionalProperties: false });
export const GallerySkillPatchBody = Type.Partial(Type.Object(CommonWriteProperties), { additionalProperties: false });
export const GalleryPackConnector = Type.Object({
  slug: Slug,
  enabled: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export const GalleryPackWriteProperties = {
  name: Name,
  description: Description,
  category: Category,
  tags: Tags,
  source: GallerySourceSchema,
  license: License,
  attribution: Attribution,
  skills: Type.Array(Slug, { maxItems: 64 }),
  rules: Type.Array(Slug, { maxItems: 64 }),
  connectors: Type.Optional(Type.Array(GalleryPackConnector, { maxItems: 32 })),
  trustLevel: Type.Optional(TrustLevel),
  enabled: Type.Optional(Type.Boolean()),
};
export const GalleryPackBody = Type.Object({ slug: Slug, ...GalleryPackWriteProperties }, { additionalProperties: false });
export const GalleryPackPatchBody = Type.Partial(Type.Object(GalleryPackWriteProperties), { additionalProperties: false });
export const GalleryPackCloneBody = Type.Object({
  workspaceId: Type.String({ minLength: 1, maxLength: 128 }),
}, { additionalProperties: false });
export const GalleryRuleBody = Type.Object({
  slug: Slug,
  ...CommonWriteProperties,
  globs: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 64 })),
  alwaysApply: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export const GalleryRulePatchBody = Type.Partial(Type.Object({
  ...CommonWriteProperties,
  globs: Type.Array(Type.String({ maxLength: 200 }), { maxItems: 64 }),
  alwaysApply: Type.Boolean(),
}), { additionalProperties: false });

export const GalleryListQuery = Type.Object({
  category: Type.Optional(Category),
  q: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
}, { additionalProperties: false });
export const GallerySlugParams = Type.Object({ slug: Slug }, { additionalProperties: false });

const CommonResponseProperties = {
  id: Type.String(),
  slug: Type.String(),
  name: Type.String(),
  description: Type.String(),
  category: Type.String(),
  tags: Type.Array(Type.String()),
  source: GallerySourceSchema,
  license: Type.String(),
  attribution: Type.String(),
  trustLevel: TrustLevel,
  enabled: Type.Boolean(),
  createdAt: Type.String({ format: 'date-time' }),
  updatedAt: Type.String({ format: 'date-time' }),
};

export const GallerySkillSummaryResponse = Type.Object({ type: Type.Literal('skill'), ...CommonResponseProperties });
export const GalleryRuleSummaryResponse = Type.Object({
  type: Type.Literal('rule'),
  ...CommonResponseProperties,
  globs: Type.Array(Type.String()),
  alwaysApply: Type.Boolean(),
});
export const GallerySkillResponse = Type.Object({ ...GallerySkillSummaryResponse.properties, content: Type.String() });
export const GalleryRuleResponse = Type.Object({ ...GalleryRuleSummaryResponse.properties, content: Type.String() });
export const GalleryChildSummary = Type.Object({
  type: Type.Union([Type.Literal('skill'), Type.Literal('rule')]),
  slug: Type.String(),
  name: Type.String(),
  description: Type.String(),
  enabled: Type.Boolean(),
});
export const GalleryPackSummaryResponse = Type.Object({
  type: Type.Literal('pack'),
  ...CommonResponseProperties,
  skills: Type.Array(Slug),
  rules: Type.Array(Slug),
  connectors: Type.Array(GalleryPackConnector),
});
export const GalleryPackResponse = Type.Object({
  ...GalleryPackSummaryResponse.properties,
  content: Type.String(),
  children: Type.Array(GalleryChildSummary),
});
export const GallerySkillsResponse = Type.Object({ items: Type.Array(GallerySkillSummaryResponse) });
export const GalleryRulesResponse = Type.Object({ items: Type.Array(GalleryRuleSummaryResponse) });
export const GalleryPacksResponse = Type.Object({ items: Type.Array(GalleryPackSummaryResponse) });
export const GalleryCloneItem = Type.Object({
  type: Type.Union([Type.Literal('skill'), Type.Literal('rule')]),
  slug: Type.String(),
  status: Type.Union([Type.Literal('copied'), Type.Literal('existing'), Type.Literal('failed')]),
  message: Type.Optional(Type.String()),
});
export const GalleryPackCloneResponse = Type.Object({
  slug: Type.String(),
  workspaceId: Type.String(),
  items: Type.Array(GalleryCloneItem),
});
export const GalleryDeleteResponse = Type.Object({ success: Type.Boolean() });

export type GallerySource = Static<typeof GallerySourceSchema>;
export type GallerySkillBody = Static<typeof GallerySkillBody>;
export type GallerySkillPatchBody = Static<typeof GallerySkillPatchBody>;
export type GalleryRuleBody = Static<typeof GalleryRuleBody>;
export type GalleryRulePatchBody = Static<typeof GalleryRulePatchBody>;
export type GalleryPackBody = Static<typeof GalleryPackBody>;
export type GalleryPackPatchBody = Static<typeof GalleryPackPatchBody>;
export type GalleryPackCloneBody = Static<typeof GalleryPackCloneBody>;
export type GalleryListQuery = Static<typeof GalleryListQuery>;
