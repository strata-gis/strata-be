import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GalleryTrustLevel, Prisma } from '../src/generated/prisma/index.js';
import { createPrisma } from '../src/core/prisma.js';
import { createGalleryRepository } from '../src/modules/gallery/gallery.repository.js';
import type { GalleryRepository } from '../src/modules/gallery/gallery.repository.js';

interface GallerySource {
  kind: 'paper' | 'blog' | 'github' | 'dataset';
  url: string;
  title: string;
  doi?: string;
  author?: string;
  year?: number;
}

interface ManifestEntry {
  type: 'skill' | 'rule';
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  source: GallerySource;
  license: string;
  attribution: string;
  trustLevel: GalleryTrustLevel;
  enabled: boolean;
  path: string;
  sha256: string;
  globs?: string[];
  alwaysApply?: boolean;
}

interface GalleryManifest {
  version: 1;
  items: ManifestEntry[];
}

function contentDirectory(): string {
  const flagIndex = process.argv.indexOf('--content-dir');
  const value = flagIndex >= 0 ? process.argv[flagIndex + 1] : process.env.GALLERY_CONTENT_DIR;
  if (!value) throw new Error('Pass --content-dir or set GALLERY_CONTENT_DIR');
  return resolve(value);
}

export function safeContentPath(root: string, entryPath: string): string {
  if (isAbsolute(entryPath)) throw new Error(`Gallery path must be relative: ${entryPath}`);
  const target = resolve(root, entryPath);
  const withinRoot = relative(root, target);
  if (withinRoot.startsWith(`..${sep}`) || withinRoot === '..') throw new Error(`Gallery path escapes content root: ${entryPath}`);
  return target;
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function validateManifest(value: unknown): GalleryManifest {
  if (!value || typeof value !== 'object') throw new Error('Gallery manifest must be an object');
  const manifest = value as Partial<GalleryManifest>;
  if (manifest.version !== 1 || !Array.isArray(manifest.items)) throw new Error('Unsupported gallery manifest');
  const seen = new Set<string>();
  for (const item of manifest.items) {
    if (!item || !['skill', 'rule'].includes(item.type) || !item.slug || !item.path || !item.sha256) {
      throw new Error('Gallery manifest contains an invalid item');
    }
    const key = `${item.type}:${item.slug}`;
    if (seen.has(key)) throw new Error(`Duplicate gallery manifest item: ${key}`);
    seen.add(key);
  }
  return manifest as GalleryManifest;
}

export async function seedGallery(repo: GalleryRepository, root: string): Promise<{ skills: number; rules: number; disabled: number }> {
  const manifest = validateManifest(JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8')));
  const skillPaths: string[] = [];
  const rulePaths: string[] = [];
  for (const item of manifest.items) {
    const content = await readFile(safeContentPath(root, item.path), 'utf8');
    const actualHash = sha256(content);
    if (actualHash !== item.sha256) throw new Error(`Gallery content hash mismatch: ${item.path}`);
    const common = {
      slug: item.slug,
      name: item.name,
      description: item.description,
      content,
      category: item.category,
      tags: item.tags,
      source: item.source as Prisma.InputJsonValue,
      license: item.license,
      attribution: item.attribution,
      trustLevel: item.trustLevel,
      enabled: item.enabled,
      contentHash: actualHash,
      seedPath: item.path,
    };
    if (item.type === 'skill') {
      skillPaths.push(item.path);
      await repo.upsertSeedSkill(common);
    } else {
      rulePaths.push(item.path);
      await repo.upsertSeedRule({ ...common, globs: item.globs ?? [], alwaysApply: item.alwaysApply ?? true });
    }
  }
  const [disabledSkills, disabledRules] = await Promise.all([
    repo.disableMissingSeedSkills(skillPaths),
    repo.disableMissingSeedRules(rulePaths),
  ]);
  return { skills: skillPaths.length, rules: rulePaths.length, disabled: disabledSkills.count + disabledRules.count };
}

async function main(): Promise<void> {
  const directUrl = process.env.DIRECT_URL;
  if (!directUrl) throw new Error('DIRECT_URL is required to seed the gallery');
  const root = contentDirectory();
  const prisma = createPrisma(directUrl);
  const repo = createGalleryRepository(prisma);
  try {
    const result = await seedGallery(repo, root);
    process.stdout.write(
      `[gallery-seed] upserted ${result.skills} skills and ${result.rules} rules; disabled ${result.disabled} removed seed items\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
