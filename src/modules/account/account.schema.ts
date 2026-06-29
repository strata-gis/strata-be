import { Type, type Static } from 'typebox';
import { TierSchema } from '../../core/schemas.js';

export const ProfileResponse = Type.Object(
  {
    id: Type.String(),
    userId: Type.String(),
    email: Type.String(),
    displayName: Type.Union([Type.String(), Type.Null()]),
    tier: TierSchema,
    createdAt: Type.String({ format: 'date-time' }),
    updatedAt: Type.String({ format: 'date-time' }),
  },
  { $id: 'ProfileResponse' },
);

export const UpdateProfileBody = Type.Object(
  { displayName: Type.Optional(Type.String({ maxLength: 120 })) },
  { $id: 'UpdateProfileBody', additionalProperties: false },
);

export type UpdateProfileBody = Static<typeof UpdateProfileBody>;
