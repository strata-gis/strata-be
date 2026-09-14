import type { AppConfig } from '../../core/config.js';
import { createFrasmaTaskClient } from './frasma.client.js';
import { createGithubIssueClient } from './github.client.js';
import { createFeedbackOptimizer, type FeedbackOptimize } from './feedback.optimize.js';
import { createFeedbackService, type FeedbackService } from './feedback.service.js';
import type { FrasmaTaskClient, GithubIssueClient } from './feedback.types.js';

export function createFeedbackFactory(
  config: AppConfig,
  overrides: {
    github?: GithubIssueClient;
    frasma?: FrasmaTaskClient;
    optimize?: FeedbackOptimize;
  } = {},
): FeedbackService {
  return createFeedbackService({
    optimize: overrides.optimize ?? createFeedbackOptimizer(config),
    github: overrides.github ?? createGithubIssueClient(config),
    frasma: overrides.frasma ?? createFrasmaTaskClient(config),
  });
}
