import { Type, type Static } from 'typebox';

export const BalanceResponse = Type.Object(
  {
    available: Type.Integer({ description: 'Spendable credits' }),
    held: Type.Integer({ description: 'Credits currently reserved by open holds' }),
    tier: Type.String({ description: 'Account subscription tier' }),
    monthlyCredits: Type.Integer({ description: 'Monthly credit quota for the current tier (0 = unlimited)' }),
    status: Type.Union([Type.Literal('ok'), Type.Literal('low'), Type.Literal('depleted')], {
      description: 'Balance health: low = ~80% of last top-up consumed, depleted = out of credits',
    }),
    warnThreshold: Type.Integer({ description: 'Credit level at/below which status becomes "low" (0 = no reference)' }),
  },
  { $id: 'BalanceResponse' },
);

const LedgerType = Type.Union(
  [
    Type.Literal('GRANT'),
    Type.Literal('DEBIT'),
    Type.Literal('HOLD'),
    Type.Literal('RELEASE'),
    Type.Literal('REFUND'),
  ],
  { $id: 'LedgerType' },
);

export const LedgerQuery = Type.Object(
  {
    cursor: Type.Optional(Type.String()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 20 })),
  },
  { $id: 'LedgerQuery', additionalProperties: false },
);

const LedgerEntry = Type.Object(
  {
    id: Type.String(),
    type: LedgerType,
    amount: Type.Integer(),
    reason: Type.String(),
    refType: Type.Union([Type.String(), Type.Null()]),
    refId: Type.Union([Type.String(), Type.Null()]),
    createdAt: Type.String({ format: 'date-time' }),
  },
  { $id: 'LedgerEntry' },
);

export const LedgerResponse = Type.Object(
  {
    items: Type.Array(LedgerEntry),
    nextCursor: Type.Union([Type.String(), Type.Null()]),
  },
  { $id: 'LedgerResponse' },
);

export type LedgerQuery = Static<typeof LedgerQuery>;
