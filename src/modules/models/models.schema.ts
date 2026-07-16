import { Type } from 'typebox';

export const ModelEntry = Type.Object({
  id: Type.String(),
  label: Type.String(),
  provider: Type.String(),
  contextWindow: Type.Integer(),
  priceInCredits: Type.Object({ input: Type.Integer(), output: Type.Integer() }),
  capabilities: Type.Array(Type.String()),
  tierAvailability: Type.Array(Type.String()),
  agentMaxTokens: Type.Optional(Type.Integer()),
  agentToolRounds: Type.Optional(Type.Integer()),
});

export const ModelsResponse = Type.Object({
  items: Type.Array(ModelEntry),
});

export const ModelPreferenceEntry = Type.Object({
  modelId: Type.String(),
  enabled: Type.Boolean(),
});

export const ModelPreferencesResponse = Type.Object({
  items: Type.Array(ModelPreferenceEntry),
});

export const SetModelPreferenceParams = Type.Object({
  modelId: Type.String(),
});

export const SetModelPreferenceBody = Type.Object({
  enabled: Type.Boolean(),
});
