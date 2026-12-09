import { Type, type Static } from 'typebox';

export const FeedbackEmailSchema = Type.String({
  pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$',
  maxLength: 254,
  description: 'Contact email for the feedback author',
});

export const FEEDBACK_SOURCES = ['scrivici', 'first-trial'] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];

export const FeedbackBody = Type.Object(
  {
    email: FeedbackEmailSchema,
    title: Type.String({ minLength: 3, maxLength: 120 }),
    description: Type.String({ minLength: 10, maxLength: 4000 }),
    /** Honeypot. Humans leave this empty; a filled value is ignored without writing destinations. */
    website: Type.Optional(Type.String({ maxLength: 200 })),
    /** scrivici is the generic contact form. first-trial is the guide's first-map note. */
    source: Type.Optional(Type.Union([Type.Literal('scrivici'), Type.Literal('first-trial')])),
  },
  { $id: 'FeedbackBody', additionalProperties: false },
);

export const FeedbackResponse = Type.Object(
  { ok: Type.Literal(true) },
  { $id: 'FeedbackResponse' },
);

export type FeedbackBody = Static<typeof FeedbackBody>;
export type FeedbackResponse = Static<typeof FeedbackResponse>;
