import type { Bbox } from '../../../datahub/spatial.js';

// WGS84 ellipsoid.
const A = 6_378_137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const E = Math.sqrt(E2);
const B = A * (1 - F);
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** Exact area of a latitude/longitude quadrangle on the ellipsoid (authalic-latitude integral). */
export function quadrangleAreaM2([west, south, east, north]: Bbox): number {
  const term = (phi: number) => {
    const s = Math.sin(phi);
    return s / (1 - E2 * s * s) + (1 / (2 * E)) * Math.log((1 + E * s) / (1 - E * s));
  };
  return ((B * B * rad(east - west)) / 2) * (term(rad(north)) - term(rad(south)));
}

/** Meridian arc length between two latitudes (Simpson integration of the meridian radius). */
export function meridianArcM(south: number, north: number, steps = 64): number {
  const radius = (phi: number) => (A * (1 - E2)) / Math.pow(1 - E2 * Math.sin(phi) ** 2, 1.5);
  const a = rad(south);
  const h = (rad(north) - a) / steps;
  let sum = radius(a) + radius(rad(north));
  for (let i = 1; i < steps; i += 1) sum += radius(a + i * h) * (i % 2 ? 4 : 2);
  return (sum * h) / 3;
}

/** Length of a parallel arc spanning `deltaLon` degrees at `lat`. */
export function parallelArcM(lat: number, deltaLon: number): number {
  const phi = rad(lat);
  return (rad(deltaLon) * A * Math.cos(phi)) / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
}

export function measureBbox(bbox: Bbox): { areaKm2: number; perimeterKm: number } {
  const [west, south, east, north] = bbox;
  const perimeter = 2 * meridianArcM(south, north) + parallelArcM(south, east - west) + parallelArcM(north, east - west);
  return { areaKm2: Math.round(quadrangleAreaM2(bbox) / 1000) / 1000, perimeterKm: Math.round(perimeter) / 1000 };
}
