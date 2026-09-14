import { Type } from 'typebox';
import { ManagedToolContext } from '../search/search.schema.js';

export const McpServerSummary = Type.Object({
  slug: Type.String(),
  name: Type.String(),
  description: Type.String(),
  transport: Type.Union([Type.Literal('builtin'), Type.Literal('http')]),
  mutating: Type.Boolean(),
  enabled: Type.Boolean(),
  scanStatus: Type.String(),
});

export const McpServersResponse = Type.Object({ items: Type.Array(McpServerSummary) });
export const McpServerToggleBody = Type.Object({ enabled: Type.Boolean() });
export const McpServerSlugParams = Type.Object({ slug: Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-z0-9][a-z0-9-_]*$' }) });

export const McpCallBody = Type.Intersect([
  Type.Object({
    name: Type.String({ minLength: 1, maxLength: 200 }),
    arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  }),
  ManagedToolContext,
]);

export const McpCallResponse = Type.Object({
  tool: Type.String(),
  output: Type.String(),
  creditsCharged: Type.Integer(),
});
