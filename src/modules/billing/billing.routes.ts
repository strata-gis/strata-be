import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { BillingService } from './billing.service.js';
import {
  BankTransferCheckoutBody,
  CheckoutBody,
  CheckoutResponse,
  PlanListResponse,
  PortalResponse,
  SubscriptionResponse,
  TopupCheckoutBody,
  WebhookResponse,
} from './billing.schema.js';

const sensitiveRateLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };

/**
 * Billing routes (B1 Stripe). Mounted under /v1/billing. The webhook lives in an encapsulated child
 * scope with a raw-body (Buffer) content-type parser so signature verification sees the exact bytes,
 * while checkout/portal keep normal JSON parsing in the parent scope.
 */
export function createBillingRoutes(deps: { billingService: BillingService }): FastifyPluginAsync {
  const { billingService } = deps;

  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.get(
      '/plans',
      {
        schema: {
          tags: ['billing'],
          summary: 'List purchasable plans (price + credits) — public, no auth required',
          response: { 200: PlanListResponse, ...errorResponses },
        },
      },
      async () => billingService.listPlans(),
    );

    app.post(
      '/checkout',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['billing'],
          summary: 'Create a Stripe Checkout session to upgrade tier',
          security: [{ bearerAuth: [] }],
          body: CheckoutBody,
          response: { 200: CheckoutResponse, ...errorResponses },
        },
      },
      async (request) => billingService.createCheckout(request.user.id, request.body.tier),
    );

    app.post(
      '/checkout/topup',
      {
        preHandler: app.authenticate,
        config: sensitiveRateLimit,
        schema: {
          tags: ['billing'],
          summary: 'Create a one-off card Checkout session to buy credits (fixed pack or custom amount)',
          security: [{ bearerAuth: [] }],
          body: TopupCheckoutBody,
          response: { 200: CheckoutResponse, ...errorResponses },
        },
      },
      async (request) => billingService.createCardTopupCheckout(request.user.id, request.body.amountCents),
    );

    app.post(
      '/checkout/bank-transfer',
      {
        preHandler: app.authenticate,
        config: sensitiveRateLimit,
        schema: {
          tags: ['billing'],
          summary: 'Create a one-off Stripe Checkout session to buy a credit pack via SEPA bank transfer',
          security: [{ bearerAuth: [] }],
          body: BankTransferCheckoutBody,
          response: { 200: CheckoutResponse, ...errorResponses },
        },
      },
      async (request) => billingService.createBankTransferCheckout(request.user.id, request.body.tier),
    );

    app.get(
      '/portal',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['billing'],
          summary: 'Create a Stripe Billing Portal session',
          security: [{ bearerAuth: [] }],
          response: { 200: PortalResponse, ...errorResponses },
        },
      },
      async (request) => billingService.createPortal(request.user.id),
    );

    app.get(
      '/subscription',
      {
        preHandler: app.authenticate,
        schema: {
          tags: ['billing'],
          summary: 'Get the current subscription status',
          security: [{ bearerAuth: [] }],
          response: { 200: SubscriptionResponse, ...errorResponses },
        },
      },
      async (request) => billingService.getSubscription(request.user.id),
    );

    // Webhook: no auth, raw body, exempt from rate limiting. Encapsulated so the buffer parser is local.
    await app.register(async (webhookScope) => {
      webhookScope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
        done(null, body);
      });
      webhookScope.post(
        '/webhook',
        {
          config: { rateLimit: false },
          schema: {
            tags: ['billing'],
            summary: 'Stripe webhook — raw body, signature-verified, idempotent on event id',
            response: { 200: WebhookResponse, ...errorResponses },
          },
        },
        async (request, reply) => {
          const sigHeader = request.headers['stripe-signature'];
          const signature = typeof sigHeader === 'string' ? sigHeader : undefined;
          const result = await billingService.handleWebhook(request.body as Buffer, signature);
          return reply.code(200).send(result);
        },
      );
    });
  };
}
