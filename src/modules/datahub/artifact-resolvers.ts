/** What the local signed-URL download route needs to serve an artifact owned by any module. */
export interface ResolvedArtifact {
  expiresAt: Date;
  contentType: string;
  /** When set, the response is a download (`Content-Disposition: attachment`) with this file name. */
  fileName?: string;
}

/** Looks up an artifact by storage path; returns null when the path belongs to another owner. */
export type ArtifactResolver = (path: string) => Promise<ResolvedArtifact | null>;

const FORMAT_CONTENT_TYPES: Record<string, string> = {
  ZIP: 'application/zip',
  GEOJSON: 'application/geo+json',
  GPKG: 'application/geopackage+sqlite3',
  JSON: 'application/json',
  HTML: 'text/html; charset=utf-8',
  MARKDOWN: 'text/markdown; charset=utf-8',
};

export function formatContentType(format: string): string {
  return FORMAT_CONTENT_TYPES[format.toUpperCase()] ?? 'application/octet-stream';
}

export async function resolveArtifact(resolvers: readonly ArtifactResolver[], path: string): Promise<ResolvedArtifact | null> {
  for (const resolve of resolvers) {
    const artifact = await resolve(path);
    if (artifact) return artifact;
  }
  return null;
}
