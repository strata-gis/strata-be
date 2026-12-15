import { Type, type Static } from 'typebox';

export const SurveyBody = Type.Object({
  channel: Type.Union([Type.Literal('web'), Type.Literal('desktop')]),
  period: Type.Union([
    Type.Literal('under7'), Type.Literal('7to29'), Type.Literal('30to89'),
    Type.Literal('90plus'), Type.Literal('unknown'),
  ]),
  stage: Type.Union([
    Type.Literal('downloaded'), Type.Literal('installed'), Type.Literal('tried'), Type.Literal('completed'),
  ]),
  usage: Type.Union([
    Type.Literal('none'), Type.Literal('one'), Type.Literal('2to4'), Type.Literal('5plus'),
  ]),
  barrier: Type.Union([
    Type.Literal('skip'), Type.Literal('none'), Type.Literal('installation'), Type.Literal('setup'),
    Type.Literal('workflow'), Type.Literal('speed'), Type.Literal('errors'), Type.Literal('other'),
  ]),
}, { $id: 'SurveyBody', additionalProperties: false });

export type SurveyBody = Static<typeof SurveyBody>;
export const SurveyResponse = Type.Object({ ok: Type.Literal(true) });
