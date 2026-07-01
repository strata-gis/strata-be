import { Type } from 'typebox';

export const ModelEntry = Type.Object({
  id: Type.String(),
  label: Type.String(),
  provider: Type.String(),
  contextWindow: Type.Integer(),
  priceInCredits: Type.Object({ input: Type.Integer(), output: Type.Integer() }),
  capabilities: Type.Array(Type.String()),
  tierAvailability: Type.Array(Type.String()),
});

export const ModelsResponse = Type.Object({
  items: Type.Array(ModelEntry),
});
