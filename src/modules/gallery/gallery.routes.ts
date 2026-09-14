import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { GalleryService } from './gallery.service.js';
import {
  GalleryDeleteResponse,
  GalleryListQuery,
  GalleryRuleBody,
  GalleryRulePatchBody,
  GalleryRuleResponse,
  GalleryRulesResponse,
  GallerySkillBody,
  GallerySkillPatchBody,
  GalleryPackBody,
  GalleryPackCloneBody,
  GalleryPackCloneResponse,
  GalleryPackPatchBody,
  GalleryPackResponse,
  GalleryPacksResponse,
  GallerySkillResponse,
  GallerySkillsResponse,
  GallerySlugParams,
} from './gallery.schema.js';

export function createGalleryRoutes(deps: {
  galleryService: GalleryService;
  requireStaff: preHandlerAsyncHookHandler;
}): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    const staffOnly = [app.authenticate, deps.requireStaff];

    app.get('/gallery/skills', {
      schema: {
        tags: ['gallery'],
        summary: 'List published public skills',
        querystring: GalleryListQuery,
        response: { 200: GallerySkillsResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.listSkills(request.query));

    app.get('/gallery/skills/:slug', {
      schema: {
        tags: ['gallery'],
        summary: 'Get one published public skill',
        params: GallerySlugParams,
        response: { 200: GallerySkillResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.getSkill(request.params.slug));

    app.get('/gallery/rules', {
      schema: {
        tags: ['gallery'],
        summary: 'List published public rules',
        querystring: GalleryListQuery,
        response: { 200: GalleryRulesResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.listRules(request.query));

    app.get('/gallery/rules/:slug', {
      schema: {
        tags: ['gallery'],
        summary: 'Get one published public rule',
        params: GallerySlugParams,
        response: { 200: GalleryRuleResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.getRule(request.params.slug));

    app.get('/gallery/packs', {
      schema: {
        tags: ['gallery'],
        summary: 'List published public plugin packs',
        querystring: GalleryListQuery,
        response: { 200: GalleryPacksResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.listPacks(request.query));

    app.get('/gallery/packs/:slug', {
      schema: {
        tags: ['gallery'],
        summary: 'Get one published public plugin pack',
        params: GallerySlugParams,
        response: { 200: GalleryPackResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.getPack(request.params.slug));

    app.post('/gallery/packs/:slug/clone', {
      preHandler: app.authenticate,
      schema: {
        tags: ['gallery'],
        summary: 'Copy pack skills and rules into a workspace',
        security: [{ bearerAuth: [] }],
        params: GallerySlugParams,
        body: GalleryPackCloneBody,
        response: { 200: GalleryPackCloneResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.clonePack(request.user, request.params.slug, request.body));

    app.post('/gallery/skills', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Publish a staff-curated skill',
        security: [{ bearerAuth: [] }],
        body: GallerySkillBody,
        response: { 201: GallerySkillResponse, ...errorResponses },
      },
    }, async (request, reply) => reply.code(201).send(await deps.galleryService.createSkill(request.body)));

    app.patch('/gallery/skills/:slug', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Update a staff-curated skill',
        security: [{ bearerAuth: [] }],
        params: GallerySlugParams,
        body: GallerySkillPatchBody,
        response: { 200: GallerySkillResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.updateSkill(request.params.slug, request.body));

    app.delete('/gallery/skills/:slug', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Delete a staff-curated skill',
        security: [{ bearerAuth: [] }],
        params: GallerySlugParams,
        response: { 200: GalleryDeleteResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.deleteSkill(request.params.slug));

    app.post('/gallery/rules', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Publish a staff-curated rule',
        security: [{ bearerAuth: [] }],
        body: GalleryRuleBody,
        response: { 201: GalleryRuleResponse, ...errorResponses },
      },
    }, async (request, reply) => reply.code(201).send(await deps.galleryService.createRule(request.body)));

    app.patch('/gallery/rules/:slug', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Update a staff-curated rule',
        security: [{ bearerAuth: [] }],
        params: GallerySlugParams,
        body: GalleryRulePatchBody,
        response: { 200: GalleryRuleResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.updateRule(request.params.slug, request.body));

    app.delete('/gallery/rules/:slug', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Delete a staff-curated rule',
        security: [{ bearerAuth: [] }],
        params: GallerySlugParams,
        response: { 200: GalleryDeleteResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.deleteRule(request.params.slug));

    app.post('/gallery/packs', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Publish a staff-curated plugin pack',
        security: [{ bearerAuth: [] }],
        body: GalleryPackBody,
        response: { 201: GalleryPackResponse, ...errorResponses },
      },
    }, async (request, reply) => reply.code(201).send(await deps.galleryService.createPack(request.body)));

    app.patch('/gallery/packs/:slug', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Update a staff-curated plugin pack',
        security: [{ bearerAuth: [] }],
        params: GallerySlugParams,
        body: GalleryPackPatchBody,
        response: { 200: GalleryPackResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.updatePack(request.params.slug, request.body));

    app.delete('/gallery/packs/:slug', {
      preHandler: staffOnly,
      schema: {
        tags: ['gallery'],
        summary: 'Delete a staff-curated plugin pack',
        security: [{ bearerAuth: [] }],
        params: GallerySlugParams,
        response: { 200: GalleryDeleteResponse, ...errorResponses },
      },
    }, async (request) => deps.galleryService.deletePack(request.params.slug));
  };
}
