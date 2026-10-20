import { describe, expect, it, vi } from 'vitest';
import { formatContentType, resolveArtifact } from '../../src/modules/datahub/artifact-resolvers.js';

describe('artifact resolvers', () => {
  it('maps artifact formats to content types', () => {
    expect(formatContentType('ZIP')).toBe('application/zip');
    expect(formatContentType('geojson')).toBe('application/geo+json');
    expect(formatContentType('HTML')).toBe('text/html; charset=utf-8');
    expect(formatContentType('unknown')).toBe('application/octet-stream');
  });

  it('returns the first owner that recognizes the path', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const first = vi.fn(async () => null);
    const second = vi.fn(async () => ({ expiresAt, contentType: 'application/json', fileName: 'result.json' }));
    const third = vi.fn(async () => ({ expiresAt, contentType: 'text/plain' }));
    await expect(resolveArtifact([first, second, third], 'agent-jobs/job_1/result.json'))
      .resolves.toEqual({ expiresAt, contentType: 'application/json', fileName: 'result.json' });
    expect(third).not.toHaveBeenCalled();
    await expect(resolveArtifact([first], 'missing')).resolves.toBeNull();
  });
});
