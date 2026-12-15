import { describe, expect, it, vi } from 'vitest';
import { createSurveyService } from '../../src/modules/survey/survey.service.js';

const answers = { channel: 'desktop', period: '90plus', stage: 'completed', usage: '2to4', barrier: 'skip' } as const;

describe('survey counters', () => {
  it.each([
    ['2027-01-03T23:59:59.999Z', '2026-12-28'],
    ['2027-01-04T00:00:00.000Z', '2027-01-04'],
  ])('rounds %s to its UTC Monday before persistence', async (now, monday) => {
    const increment = vi.fn();
    const clock = new Date(now);
    expect(await createSurveyService({ increment }).record(answers, clock)).toEqual({ ok: true });
    expect(increment).toHaveBeenCalledWith(new Date(monday), answers);
    expect(clock.toISOString()).toBe(now);
  });

  it('does not count contradictory answers', async () => {
    const increment = vi.fn();
    await expect(createSurveyService({ increment }).record({ ...answers, stage: 'installed' })).rejects.toMatchObject({
      code: 'survey_invalid',
    });
    expect(increment).not.toHaveBeenCalled();
  });
});
