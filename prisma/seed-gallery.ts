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

interface PackConnector {
  slug: string;
  enabled?: boolean;
}

interface ManifestEntry {
  type: 'skill' | 'rule' | 'pack';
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
  skills?: string[];
  rules?: string[];
  connectors?: PackConnector[];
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
  const skillSlugs = new Set<string>();
  const ruleSlugs = new Set<string>();
  const packs: ManifestEntry[] = [];
  for (const item of manifest.items) {
    if (!item || !['skill', 'rule', 'pack'].includes(item.type) || !item.slug || !item.path || !item.sha256) {
      throw new Error('Gallery manifest contains an invalid item');
    }
    const key = `${item.type}:${item.slug}`;
    if (seen.has(key)) throw new Error(`Duplicate gallery manifest item: ${key}`);
    seen.add(key);
    if (item.type === 'skill') skillSlugs.add(item.slug);
    else if (item.type === 'rule') ruleSlugs.add(item.slug);
    else packs.push(item);
  }
  for (const pack of packs) {
    for (const slug of pack.skills ?? []) {
      if (!skillSlugs.has(slug)) throw new Error(`Gallery pack ${pack.slug} references missing skill: ${slug}`);
    }
    for (const slug of pack.rules ?? []) {
      if (!ruleSlugs.has(slug)) throw new Error(`Gallery pack ${pack.slug} references missing rule: ${slug}`);
    }
  }
  return manifest as GalleryManifest;
}

export async function seedGallery(repo: GalleryRepository, root: string): Promise<{ skills: number; rules: number; packs: number; disabled: number }> {
  const manifest = validateManifest(JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8')));
  const skillPaths: string[] = [];
  const rulePaths: string[] = [];
  const packPaths: string[] = [];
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
    } else if (item.type === 'rule') {
      rulePaths.push(item.path);
      await repo.upsertSeedRule({ ...common, globs: item.globs ?? [], alwaysApply: item.alwaysApply ?? true });
    } else {
      let skillSlugs = item.skills ?? [];
      let ruleSlugs = item.rules ?? [];
      let connectors: PackConnector[] = item.connectors ?? [];
      try {
        const parsed = JSON.parse(content) as { skills?: string[]; rules?: string[]; connectors?: PackConnector[] };
        if (Array.isArray(parsed.skills)) skillSlugs = parsed.skills;
        if (Array.isArray(parsed.rules)) ruleSlugs = parsed.rules;
        if (Array.isArray(parsed.connectors)) connectors = parsed.connectors;
      } catch {
        throw new Error(`Gallery pack is not valid JSON: ${item.path}`);
      }
      packPaths.push(item.path);
      await repo.upsertSeedPack({
        ...common,
        skillSlugs,
        ruleSlugs,
        connectors: connectors as Prisma.InputJsonValue,
      });
    }
  }
  const [disabledSkills, disabledRules, disabledPacks] = await Promise.all([
    repo.disableMissingSeedSkills(skillPaths),
    repo.disableMissingSeedRules(rulePaths),
    repo.disableMissingSeedPacks(packPaths),
  ]);
  return {
    skills: skillPaths.length,
    rules: rulePaths.length,
    packs: packPaths.length,
    disabled: disabledSkills.count + disabledRules.count + disabledPacks.count,
  };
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
      `[gallery-seed] upserted ${result.skills} skills, ${result.rules} rules, ${result.packs} packs; disabled ${result.disabled} removed seed items\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
