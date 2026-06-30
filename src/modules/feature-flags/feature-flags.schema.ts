import { Type } from 'typebox';
import { TierSchema } from '../../core/schemas.js';

export const FeaturesResponse = Type.Object(
  {
    tier: TierSchema,
    monthlyCredits: Type.Integer({ description: 'Credits granted per month for this tier' }),
    rateLimitPerMin: Type.Integer(),
    allowedModels: Type.Array(Type.String()),
    allowedTools: Type.Array(Type.String()),
  },
  { $id: 'FeaturesResponse' },
);
