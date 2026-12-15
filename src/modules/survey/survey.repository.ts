import type { Database } from '../../core/prisma.js';
import type { SurveyBody } from './survey.schema.js';

export function createSurveyRepository(prisma: Database) {
  return {
    async increment(week: Date, { channel, period, stage, usage, barrier }: SurveyBody): Promise<void> {
      const bucket = { week, channel, period, stage, usage, barrier };
      await prisma.surveyCount.upsert({
        where: { week_channel_period_stage_usage_barrier: bucket },
        create: { ...bucket, count: 1, createdAt: week, updatedAt: week },
        update: { count: { increment: 1 } },
      });
    },
  };
}

export type SurveyRepository = ReturnType<typeof createSurveyRepository>;
