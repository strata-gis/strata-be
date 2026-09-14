import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { seedGallery, validateManifest } from '../../prisma/seed-gallery.js';
import { createRequireStaff } from '../../src/modules/gallery/gallery.guard.js';
import type { GalleryRepository } from '../../src/modules/gallery/gallery.repository.js';
import { createGalleryService } from '../../src/modules/gallery/gallery.service.js';

const source = { kind: 'github' as const, url: 'https://github.com/francemazzi/strata', title: 'Strata' };
const now = new Date('2026-08-02T00:00:00.000Z');
const row = {
  id: 'gallery-1', slug: 'urban-green', name: 'Urban green', description: 'Method', content: 'Body',
  category: 'urban-green', tags: ['nbs'], source, license: 'CC-BY-4.0', attribution: 'Original',
  trustLevel: 'CURATED' as const, enabled: true, contentHash: 'hash', seedPath: null, createdAt: now, updatedAt: now,
};

describe('gallery service and staff guard', () => {
  it('normalizes category/tags, derives type and hashes canonical Markdown', async () => {
    const createSkill = vi.fn().mockImplementation(async (input) => ({ ...row, ...input }));
    const repo = { findSkill: vi.fn().mockResolvedValue(null), createSkill } as unknown as GalleryRepository;
    const service = createGalleryService({ repo });
    const result = await service.createSkill({
      slug: 'urban-green', name: 'Urban green', description: 'Method', content: 'Canonical Markdown',
      category: ' Urban-Green ', tags: ['NBS', ' nbs ', 'Raster'], source, license: 'CC-BY-4.0', attribution: 'Original',
    });
    expect(result.type).toBe('skill');
    expect(createSkill).toHaveBeenCalledWith(expect.objectContaining({
      category: 'urban-green', tags: ['nbs', 'raster'],
      contentHash: createHash('sha256').update('Canonical Markdown').digest('hex'),
    }));
  });

  it('rejects non-allowlisted licenses and regular users while allowing staff/admin', async () => {
    const repo = { findSkill: vi.fn().mockResolvedValue(null), createSkill: vi.fn().mockImplementation(async (input) => ({ ...row, ...input })) } as unknown as GalleryRepository;
    await expect(createGalleryService({ repo }).createSkill({
      slug: 'x', name: 'X', description: 'X', content: 'X', category: 'x', tags: [], source,
      license: 'ARR', attribution: 'X',
    })).rejects.toMatchObject({ statusCode: 422, code: 'gallery_license_not_allowed' });
    await expect(createGalleryService({ repo }).createSkill({
      slug: 'mit-skill', name: 'MIT Skill', description: 'Open skill', content: 'Body', category: 'architecture',
      tags: ['mit'], source, license: 'MIT', attribution: 'Copyright (c) 2026 Abhinav Bhardwaj. MIT.',
    })).resolves.toMatchObject({ type: 'skill', license: 'MIT' });
    const guard = createRequireStaff();
    await expect(guard({ user: { role: 'USER' } } as never, {} as never)).rejects.toMatchObject({ statusCode: 403, code: 'staff_role_required' });
    await expect(guard({ user: { role: 'STAFF' } } as never, {} as never)).resolves.toBeUndefined();
    await expect(guard({ user: { role: 'ADMIN' } } as never, {} as never)).resolves.toBeUndefined();
  });
});

describe('gallery seed', () => {
  it('verifies hashes, upserts canonical files and disables only missing seed paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strata-gallery-'));
    await mkdir(join(root, 'skills', 'sample'), { recursive: true });
    const content = '---\nname: Sample\n---\nBody\n';
    await writeFile(join(root, 'skills', 'sample', 'SKILL.md'), content);
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ version: 1, items: [{
      type: 'skill', slug: 'sample', name: 'Sample', description: 'Sample', category: 'test', tags: ['test'],
      source, license: 'CC-BY-4.0', attribution: 'Original', trustLevel: 'CURATED', enabled: true,
      path: 'skills/sample/SKILL.md', sha256: createHash('sha256').update(content).digest('hex'),
    }] }));
    const repo = {
      upsertSeedSkill: vi.fn().mockResolvedValue(row), upsertSeedRule: vi.fn(), upsertSeedPack: vi.fn(),
      disableMissingSeedSkills: vi.fn().mockResolvedValue({ count: 1 }),
      disableMissingSeedRules: vi.fn().mockResolvedValue({ count: 2 }),
      disableMissingSeedPacks: vi.fn().mockResolvedValue({ count: 0 }),
    } as unknown as GalleryRepository;
    await expect(seedGallery(repo, root)).resolves.toEqual({ skills: 1, rules: 0, packs: 0, disabled: 3 });
    expect(repo.upsertSeedSkill).toHaveBeenCalledWith(expect.objectContaining({ seedPath: 'skills/sample/SKILL.md', content }));
    expect(repo.disableMissingSeedSkills).toHaveBeenCalledWith(['skills/sample/SKILL.md']);
    expect(repo.disableMissingSeedRules).toHaveBeenCalledWith([]);
    expect(repo.disableMissingSeedPacks).toHaveBeenCalledWith([]);
  });

  it('accepts plugin packs whose children exist and rejects missing skill slugs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'strata-gallery-pack-'));
    await mkdir(join(root, 'skills', 'sample'), { recursive: true });
    await mkdir(join(root, 'packs', 'bundle'), { recursive: true });
    const skillContent = '---\nname: Sample\n---\nBody\n';
    const packContent = `${JSON.stringify({
      name: 'bundle', description: 'Pack', version: '1.0.0', skills: ['sample'], rules: [], connectors: [],
    }, null, 2)}\n`;
    await writeFile(join(root, 'skills', 'sample', 'SKILL.md'), skillContent);
    await writeFile(join(root, 'packs', 'bundle', 'plugin.json'), packContent);
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ version: 1, items: [
      {
        type: 'skill', slug: 'sample', name: 'Sample', description: 'Sample', category: 'test', tags: ['test'],
        source, license: 'CC-BY-4.0', attribution: 'Original', trustLevel: 'CURATED', enabled: true,
        path: 'skills/sample/SKILL.md', sha256: createHash('sha256').update(skillContent).digest('hex'),
      },
      {
        type: 'pack', slug: 'bundle', name: 'Bundle', description: 'Pack', category: 'test', tags: ['test'],
        source, license: 'CC-BY-4.0', attribution: 'Original', trustLevel: 'CURATED', enabled: true,
        path: 'packs/bundle/plugin.json', sha256: createHash('sha256').update(packContent).digest('hex'),
        skills: ['sample'], rules: [], connectors: [],
      },
    ] }));
    const repo = {
      upsertSeedSkill: vi.fn().mockResolvedValue(row), upsertSeedRule: vi.fn(), upsertSeedPack: vi.fn().mockResolvedValue(row),
      disableMissingSeedSkills: vi.fn().mockResolvedValue({ count: 0 }),
      disableMissingSeedRules: vi.fn().mockResolvedValue({ count: 0 }),
      disableMissingSeedPacks: vi.fn().mockResolvedValue({ count: 0 }),
    } as unknown as GalleryRepository;
    await expect(seedGallery(repo, root)).resolves.toEqual({ skills: 1, rules: 0, packs: 1, disabled: 0 });
    expect(repo.upsertSeedPack).toHaveBeenCalledWith(expect.objectContaining({ slug: 'bundle', skillSlugs: ['sample'] }));

    expect(() => validateManifest({
      version: 1,
      items: [{
        type: 'pack', slug: 'broken', name: 'Broken', description: 'x', category: 'test', tags: [],
        source, license: 'CC-BY-4.0', attribution: 'x', trustLevel: 'CURATED', enabled: true,
        path: 'packs/broken/plugin.json', sha256: 'abc', skills: ['missing-skill'], rules: [],
      }],
    })).toThrow(/missing skill/);
  });
});
