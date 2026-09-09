import type { Prisma } from '../../generated/prisma/index.js';

export interface SourceFilters {
  territory?: string;
  kinds?: string[];
  bbox?: number[];
  trustedOnly?: boolean;
  discovery?: boolean;
  sourcesOnly?: boolean;
  datasetTerms?: string[];
  scopedEndpointIds?: string[];
  queryKeys?: string[];
}

export function sourceQuery(query: string, filters: SourceFilters = {}) {
  const terms = query.split(/\s+/u).map((v) => v.trim()).filter((v) => v.length >= 2);
  const datasetTerms = filters.datasetTerms?.filter((t) => t.length >= 3) ?? terms;
  const recordMatch: Prisma.CatalogRecordWhereInput = datasetTerms.length ? {
    OR: datasetTerms.flatMap((term) => [
      { title: { contains: term, mode: 'insensitive' as const } },
      { description: { contains: term, mode: 'insensitive' as const } },
      { keywords: { has: term.toLowerCase() } },
    ]),
  } : {};
  const territory: Prisma.DataSourceWhereInput = filters.territory ? { OR: [
    { territory: { contains: filters.territory, mode: 'insensitive' } },
    { territory: { in: ['Italia', 'Italy', 'Europe', 'Europa', 'Global', 'World'], mode: 'insensitive' } },
  ] } : {};
  const where: Prisma.DataSourceWhereInput = {
    enabled: true,
    ...(filters.trustedOnly ? { trustLevel: { in: ['OFFICIAL', 'CURATED'] } } : {}),
    ...(filters.kinds?.length ? { kind: { in: filters.kinds } } : {}),
    AND: [territory, ...(filters.discovery || !terms.length ? [] : [{ OR: [
      ...terms.flatMap((term) => [
        { name: { contains: term, mode: 'insensitive' as const } },
        { territory: { contains: term, mode: 'insensitive' as const } },
        { kind: { contains: term, mode: 'insensitive' as const } },
      ]),
      { catalogRecords: { some: recordMatch } },
    ] }])],
  };
  return { where, recordMatch: filters.discovery && !filters.datasetTerms?.length ? {} : recordMatch };
}
