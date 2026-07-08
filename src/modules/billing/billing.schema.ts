import { Type, type Static } from 'typebox';
import { TierSchema } from '../../core/schemas.js';

export const CheckoutBody = Type.Object(
  { tier: Type.Union([Type.Literal('PRO'), Type.Literal('ULTRA')]) },
  { $id: 'CheckoutBody', additionalProperties: false },
);

export const CheckoutResponse = Type.Object(
  { url: Type.String({ description: 'Stripe Checkout session URL' }) },
  { $id: 'CheckoutResponse' },
);

/** Same tier set as CheckoutBody — bank transfer buys the plan's credit pack as a one-off top-up. */
export const BankTransferCheckoutBody = Type.Object(
  { tier: Type.Union([Type.Literal('PRO'), Type.Literal('ULTRA')]) },
  { $id: 'BankTransferCheckoutBody', additionalProperties: false },
);

const PlanSummary = Type.Object(
  {
    tier: TierSchema,
    name: Type.String(),
    priceCents: Type.Integer({ description: 'One-off/monthly price in cents (EUR)' }),
    monthlyCredits: Type.Integer({ description: 'Credits granted by this plan' }),
  },
  { $id: 'PlanSummary' },
);

export const PlanListResponse = Type.Object(
  { plans: Type.Array(PlanSummary) },
  { $id: 'PlanListResponse' },
);

export const PortalResponse = Type.Object(
  { url: Type.String({ description: 'Stripe Billing Portal URL' }) },
  { $id: 'PortalResponse' },
);

export const SubscriptionResponse = Type.Object(
  {
    status: Type.String(),
    tier: TierSchema,
    currentPeriodEnd: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  },
  { $id: 'SubscriptionResponse' },
);

export const WebhookResponse = Type.Object({ received: Type.Boolean() }, { $id: 'WebhookResponse' });

export type CheckoutBody = Static<typeof CheckoutBody>;
