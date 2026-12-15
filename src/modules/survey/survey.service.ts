import { badRequest } from '../../core/errors.js';
import type { SurveyRepository } from './survey.repository.js';
import type { SurveyBody } from './survey.schema.js';

export function createSurveyService(repo: SurveyRepository) {
  return {
    async record(answers: SurveyBody, now = new Date()): Promise<{ ok: true }> {
      if (['downloaded', 'installed'].includes(answers.stage) && answers.usage !== 'none') {
        throw badRequest('Usage requires opening Strata.', 'survey_invalid');
      }
      const week = new Date(now);
      week.setUTCHours(0, 0, 0, 0);
      week.setUTCDate(week.getUTCDate() - (week.getUTCDay() + 6) % 7);
      await repo.increment(week, answers);
      return { ok: true };
    },
  };
}

export type SurveyService = ReturnType<typeof createSurveyService>;
