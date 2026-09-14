export interface FeedbackCopy {
  title: string;
  description: string;
}

const FEEDBACK_PREFIX = '[Feedback]';

export function githubIssueTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.toLowerCase().startsWith(FEEDBACK_PREFIX.toLowerCase())) {
    return trimmed.slice(0, 120);
  }
  return `${FEEDBACK_PREFIX} ${trimmed}`.slice(0, 120);
}

export function formatFeedbackBody(input: {
  email: string;
  original: FeedbackCopy;
  optimized: FeedbackCopy;
  githubUrl?: string;
}): string {
  const sections = [
    '## Contatto',
    input.email,
    '',
    '## Issue',
    input.optimized.description.trim(),
    '',
    '## Testo originale',
    `**Titolo:** ${input.original.title.trim()}`,
    `**Messaggio:** ${input.original.description.trim()}`,
  ];
  if (input.githubUrl) {
    sections.push('', `GitHub: ${input.githubUrl}`);
  }
  return sections.join('\n');
}
