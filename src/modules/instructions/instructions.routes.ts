import type { FastifyPluginAsync } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import type { InstructionsService } from './instructions.service.js';
import {
  AgentRuleBody,
  AgentRulePatchBody,
  AgentRuleResponse,
  AgentRulesResponse,
  AgentSkillBody,
  AgentSkillPatchBody,
  AgentSkillResponse,
  AgentSkillsResponse,
  DeleteResponse,
  RuleParams,
  SkillParams,
  WorkspaceIdParams,
} from './instructions.schema.js';

export function createInstructionsRoutes(deps: { instructionsService: InstructionsService }): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

    app.get('/workspaces/:id/rules', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: WorkspaceIdParams, response: { 200: AgentRulesResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.listRules(request.user, request.params.id));

    app.post('/workspaces/:id/rules', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: WorkspaceIdParams, body: AgentRuleBody, response: { 200: AgentRuleResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.createRule(request.user, request.params.id, request.body));

    app.patch('/workspaces/:id/rules/:ruleId', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: RuleParams, body: AgentRulePatchBody, response: { 200: AgentRuleResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.updateRule(request.user, request.params.id, request.params.ruleId, request.body));

    app.delete('/workspaces/:id/rules/:ruleId', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: RuleParams, response: { 200: DeleteResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.deleteRule(request.user, request.params.id, request.params.ruleId));

    app.get('/workspaces/:id/skills', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: WorkspaceIdParams, response: { 200: AgentSkillsResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.listSkills(request.user, request.params.id));

    app.post('/workspaces/:id/skills', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: WorkspaceIdParams, body: AgentSkillBody, response: { 200: AgentSkillResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.createSkill(request.user, request.params.id, request.body));

    app.patch('/workspaces/:id/skills/:skillId', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: SkillParams, body: AgentSkillPatchBody, response: { 200: AgentSkillResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.updateSkill(request.user, request.params.id, request.params.skillId, request.body));

    app.delete('/workspaces/:id/skills/:skillId', {
      preHandler: app.authenticate,
      schema: { tags: ['instructions'], security: [{ bearerAuth: [] }], params: SkillParams, response: { 200: DeleteResponse, ...errorResponses } },
    }, async (request) => deps.instructionsService.deleteSkill(request.user, request.params.id, request.params.skillId));
  };
}
