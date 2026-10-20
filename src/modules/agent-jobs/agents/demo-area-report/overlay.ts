import { administrativeIndex, type PlaceIndex } from '../../../discovery/discovery.aoi.js';
import { intersects, type Bbox } from '../../../datahub/spatial.js';
import { quadrangleAreaM2 } from './measure.js';

export interface MunicipalityEvidence {
  id: string;
  code: string;
  name: string;
  province: string;
  region: string;
  /** Share of the area covered by the municipality's envelope (an approximation, not its polygon). */
  overlapPct: number;
  bbox: Bbox;
}

const MAX_MUNICIPALITIES = 20;

function intersection(left: Bbox, right: Bbox): Bbox {
  return [Math.max(left[0], right[0]), Math.max(left[1], right[1]), Math.min(left[2], right[2]), Math.min(left[3], right[3])];
}

/** ISTAT municipalities whose envelopes intersect the area, ranked by covered share. */
export function municipalitiesInBbox(bbox: Bbox, index: PlaceIndex = administrativeIndex()) {
  const total = quadrangleAreaM2(bbox);
  const ranked = index.places
    .filter((place) => intersects(place.bbox, bbox))
    .map((place) => {
      const overlap = intersection(place.bbox, bbox);
      const share = overlap[0] < overlap[2] && overlap[1] < overlap[3] ? quadrangleAreaM2(overlap) / total : 0;
      return { place, overlapPct: Math.round(share * 1000) / 10 };
    })
    .filter((item) => item.overlapPct > 0)
    .sort((left, right) => right.overlapPct - left.overlapPct || left.place.code.localeCompare(right.place.code));
  const items: MunicipalityEvidence[] = ranked.slice(0, MAX_MUNICIPALITIES).map(({ place, overlapPct }, i) => ({
    id: `E${i + 1}`, code: place.code, name: place.name, province: place.province, region: place.region, overlapPct, bbox: place.bbox,
  }));
  return { items, total: ranked.length, index: { version: index.version, sourceUrl: index.sourceUrl, sourceSha256: index.sourceSha256 } };
}
