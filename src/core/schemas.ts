import { Type, type Static } from 'typebox';

/**
 * Shared response schemas. The error envelope is the single shape every endpoint returns on
 * failure — `error` is the stable machine code, `message` is human-readable.
 */
export const ErrorResponse = Type.Object(
  {
    error: Type.String({ description: 'Stable machine-readable error code' }),
    message: Type.String(),
    statusCode: Type.Integer(),
    request_id: Type.Optional(Type.String()),
    recoverable: Type.Optional(Type.Boolean()),
    retry_after: Type.Optional(Type.Integer({ minimum: 0 })),
    limit_source: Type.Optional(Type.String()),
    reason: Type.Optional(Type.String()),
    upstream_status: Type.Optional(Type.Integer()),
    partial_output: Type.Optional(Type.Boolean()),
    details: Type.Optional(
      Type.Object({
        purchaseUrl: Type.Optional(Type.String({ format: 'uri' })),
        availableCredits: Type.Optional(Type.Integer({ minimum: 0 })),
        requiredCredits: Type.Optional(Type.Integer({ minimum: 0 })),
      }),
    ),
  },
  { $id: 'ErrorResponse', description: 'Standard error envelope' },
);

export type ErrorResponse = Static<typeof ErrorResponse>;

/** Subscription tier, kept in sync with the Prisma `Tier` enum. */
export const TierSchema = Type.Union(
  [
    Type.Literal('FREE'),
    Type.Literal('PRO'),
    Type.Literal('ULTRA'),
    Type.Literal('ENTERPRISE'),
  ],
  { $id: 'Tier' },
);

/** Reusable set of error responses to attach to a route schema's `response` map. */
export const errorResponses = {
  400: ErrorResponse,
  401: ErrorResponse,
  402: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
  409: ErrorResponse,
  413: ErrorResponse,
  422: ErrorResponse,
  429: ErrorResponse,
  500: ErrorResponse,
  502: ErrorResponse,
  503: ErrorResponse,
} as const;
