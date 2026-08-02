/**
 * Sync SKILL.md files from datasets/skills into strata/docs/gallery and merge manifest.json.
 * Preserves existing gallery items that are not managed by this sync (e.g. urban-green-nbs, rules).
 *
 * Usage: npx tsx scripts/sync-gallery-skills-from-datasets.ts
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BE_ROOT = resolve(__dirname, '..');
const DATASETS = join(BE_ROOT, 'datasets', 'skills');
const GALLERY_ROOT = resolve(BE_ROOT, '../strata/docs/gallery');
const MANIFEST_PATH = join(GALLERY_ROOT, 'manifest.json');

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
  trustLevel: 'CURATED' | 'VERIFIED';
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

interface PackConfig {
  id: string;
  /** Relative to datasets/skills */
  root: string;
  /** Subdir under pack root that contains skill folders, or null if SKILL.md is at pack root */
  skillsDir: string | null;
  category: string;
  packTag: string;
  license: string;
  attribution: string;
  source: GallerySource;
  extraTags?: string[];
}

const ABHINAV_ATTR = 'Copyright (c) 2026 Abhinav Bhardwaj. Released under the MIT License. Full plugin (references and scripts) available at the linked GitHub repository.';

const PACKS: PackConfig[] = [
  {
    id: 'architects',
    root: 'Skills-Architects-main',
    skillsDir: 'skills',
    category: 'architecture',
    packTag: 'architecture',
    license: 'MIT',
    attribution: ABHINAV_ATTR,
    source: {
      kind: 'github',
      url: 'https://github.com/Abhinavbwj/Skills-Architects',
      title: 'Architect Skills (Abhinav Bhardwaj)',
      author: 'Abhinav Bhardwaj',
      year: 2026,
    },
  },
  {
    id: 'urban-design',
    root: 'Urban-Design-Skills-Claude-main',
    skillsDir: 'skills',
    category: 'urban-design',
    packTag: 'urban-design',
    license: 'MIT',
    attribution: ABHINAV_ATTR,
    source: {
      kind: 'github',
      url: 'https://github.com/Abhinavbwj/Urban-Design-Skills-Claude',
      title: 'Urban Design Skills (Abhinav Bhardwaj)',
      author: 'Abhinav Bhardwaj',
      year: 2026,
    },
  },
  {
    id: 'computational-design',
    root: 'Claude-skills-for-Computational-Designers-main',
    skillsDir: 'skills',
    category: 'computational-design',
    packTag: 'computational-design',
    license: 'MIT',
    attribution: ABHINAV_ATTR,
    source: {
      kind: 'github',
      url: 'https://github.com/Abhinavbwj/Claude-skills-for-Computational-Designers',
      title: 'Computational Design Skills (Abhinav Bhardwaj)',
      author: 'Abhinav Bhardwaj',
      year: 2026,
    },
  },
  {
    id: 'country-italy',
    root: 'skills-urbanistica-country-italy',
    skillsDir: null,
    category: 'italy-planning',
    packTag: 'italy',
    license: 'CC-BY-4.0',
    attribution: 'Skill originale del progetto Strata; verificare sempre le fonti ufficiali citate nel corpo della skill.',
    source: {
      kind: 'github',
      url: 'https://github.com/francemazzi/strata',
      title: 'Strata GIS — country-italy',
      author: 'Strata GIS team',
      year: 2026,
    },
    extraTags: ['italy', 'country', 'regulatory'],
  },
  {
    id: 'region-lombardia',
    root: 'skills-urbanistica-region-lombardia',
    skillsDir: null,
    category: 'italy-planning',
    packTag: 'italy',
    license: 'CC-BY-4.0',
    attribution: 'Skill originale del progetto Strata; verificare sempre le fonti ufficiali regionali citate nel corpo della skill.',
    source: {
      kind: 'github',
      url: 'https://github.com/francemazzi/strata',
      title: 'Strata GIS — region-lombardia',
      author: 'Strata GIS team',
      year: 2026,
    },
    extraTags: ['italy', 'lombardia', 'region', 'regulatory'],
  },
];

/** Slugs managed by this sync — used to replace previous synced entries while preserving others. */
const MANAGED_SLUGS = new Set<string>();

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function parseFrontmatter(content: string): { name?: string; description?: string } {
  if (!content.startsWith('---\n') && !content.startsWith('---\r\n')) return {};
  const end = content.indexOf('\n---', 3);
  if (end < 0) return {};
  const block = content.slice(4, end).replace(/\r\n/g, '\n');
  const result: { name?: string; description?: string } = {};
  const lines = block.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const nameMatch = line.match(/^name:\s*(.+)$/);
    if (nameMatch) {
      result.name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
      i += 1;
      continue;
    }
    if (line.match(/^description:\s*>\s*$/)) {
      const parts: string[] = [];
      i += 1;
      while (i < lines.length && (lines[i].startsWith('  ') || lines[i].startsWith('\t') || lines[i] === '')) {
        parts.push(lines[i].replace(/^\s{2}/, '').replace(/^\t/, ''));
        i += 1;
      }
      result.description = parts.join(' ').replace(/\s+/g, ' ').trim();
      continue;
    }
    const descInline = line.match(/^description:\s*(.+)$/);
    if (descInline) {
      result.description = descInline[1].trim().replace(/^['"]|['"]$/g, '');
      i += 1;
      continue;
    }
    i += 1;
  }
  return result;
}

function titleFromH1(content: string): string | undefined {
  const match = content.match(/^#\s+(.+)$/m);
  return match?.[1]?.trim();
}

function humanizeSlug(slug: string): string {
  return slug
    .split('-')
    .map((part) => (part.length <= 3 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}

function truncateDescription(value: string, max = 2000): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1).trimEnd()}…`;
}

function tagsFor(slug: string, pack: PackConfig): string[] {
  const tags = new Set<string>([pack.packTag, ...(pack.extraTags ?? [])]);
  for (const part of slug.split('-')) {
    if (part.length >= 3) tags.add(part.toLowerCase());
  }
  if (slug.startsWith('country-')) tags.add('country');
  return [...tags].slice(0, 32);
}

async function listSkillFiles(pack: PackConfig): Promise<Array<{ slugHint: string; absolutePath: string }>> {
  const packRoot = join(DATASETS, pack.root);
  if (pack.skillsDir === null) {
    return [{ slugHint: pack.id, absolutePath: join(packRoot, 'SKILL.md') }];
  }
  const skillsRoot = join(packRoot, pack.skillsDir);
  const entries = await readdir(skillsRoot, { withFileTypes: true });
  const out: Array<{ slugHint: string; absolutePath: string }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    out.push({ slugHint: entry.name, absolutePath: join(skillsRoot, entry.name, 'SKILL.md') });
  }
  return out.sort((a, b) => a.slugHint.localeCompare(b.slugHint));
}

async function main(): Promise<void> {
  const existing: GalleryManifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  if (existing.version !== 1 || !Array.isArray(existing.items)) {
    throw new Error('Unsupported gallery manifest');
  }

  const synced: ManifestEntry[] = [];

  for (const pack of PACKS) {
    const files = await listSkillFiles(pack);
    for (const file of files) {
      const content = await readFile(file.absolutePath, 'utf8');
      const fm = parseFrontmatter(content);
      const slug = (fm.name ?? file.slugHint).trim();
      if (!/^[a-z0-9][a-z0-9-_]*$/.test(slug)) {
        throw new Error(`Invalid gallery slug from ${file.absolutePath}: ${slug}`);
      }
      if (MANAGED_SLUGS.has(slug) || synced.some((item) => item.slug === slug)) {
        throw new Error(`Duplicate skill slug across packs: ${slug}`);
      }
      MANAGED_SLUGS.add(slug);

      const name = titleFromH1(content) ?? humanizeSlug(slug);
      const description = truncateDescription(
        fm.description ?? `Gallery skill ${slug} from ${pack.source.title}.`,
      );
      const relativePath = `skills/${slug}/SKILL.md`;
      const dest = join(GALLERY_ROOT, relativePath);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(file.absolutePath, dest);

      synced.push({
        type: 'skill',
        slug,
        name,
        description,
        category: pack.category,
        tags: tagsFor(slug, pack),
        source: pack.source,
        license: pack.license,
        attribution: pack.attribution,
        trustLevel: 'CURATED',
        enabled: true,
        path: relativePath,
        sha256: sha256(content),
      });
    }
  }

  const preserved = existing.items.filter(
    (item) => !(item.type === 'skill' && MANAGED_SLUGS.has(item.slug)),
  );

  // Drop preserved skills whose path was overwritten by sync under a different slug policy — keep only
  // items that are not in the synced path set for managed content replacement by slug.
  const syncedPaths = new Set(synced.map((item) => item.path));
  const preservedClean = preserved.filter((item) => {
    if (item.type !== 'skill') return true;
    // If a preserved skill shares a path with a synced skill, drop it (sync wins).
    if (syncedPaths.has(item.path)) return false;
    return true;
  });

  const merged: GalleryManifest = {
    version: 1,
    items: [...preservedClean, ...synced].sort((a, b) => {
      if (a.type !== b.type) return a.type === 'rule' ? -1 : 1;
      return a.slug.localeCompare(b.slug);
    }),
  };

  await writeFile(MANIFEST_PATH, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  console.log(
    JSON.stringify(
      {
        syncedSkills: synced.length,
        preservedItems: preservedClean.length,
        totalItems: merged.items.length,
        galleryRoot: GALLERY_ROOT,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
