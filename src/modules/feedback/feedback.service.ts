import { badGateway } from '../../core/errors.js';
import { formatFeedbackBody, githubIssueTitle, type FeedbackCopy } from './feedback.format.js';
import type { FeedbackSource } from './feedback.schema.js';
import type { FeedbackOptimize } from './feedback.optimize.js';
import type { FrasmaTaskClient, GithubIssueClient } from './feedback.types.js';

export interface SubmitFeedbackInput {
  email: string;
  title: string;
  description: string;
  source?: FeedbackSource;
}

export interface FeedbackServiceDeps {
  optimize: FeedbackOptimize;
  github: GithubIssueClient;
  frasma: FrasmaTaskClient;
}

export function createFeedbackService(deps: FeedbackServiceDeps) {
  return {
    async submit(input: SubmitFeedbackInput): Promise<{ ok: true }> {
      const source = input.source ?? 'scrivici';
      const original: FeedbackCopy = { title: input.title.trim(), description: input.description.trim() };
      let optimized = original;
      try {
        optimized = await deps.optimize(original);
      } catch {
        optimized = original;
      }
      const title = githubIssueTitle(optimized.title, source);
      const github = await deps.github.createIssue({
        title,
        body: formatFeedbackBody({ email: input.email, source, original, optimized }),
      });
      const frasma = await deps.frasma.createTask({
        title,
        description: formatFeedbackBody({
          email: input.email,
          source,
          original,
          optimized,
          ...(github.ok && github.url ? { githubUrl: github.url } : {}),
        }),
      });
      if (!github.ok && !frasma.ok) {
        throw badGateway('Impossibile salvare il messaggio. Riprova tra poco.', 'feedback_publish_failed');
      }
      return { ok: true };
    },
  };
}

export type FeedbackService = ReturnType<typeof createFeedbackService>;
