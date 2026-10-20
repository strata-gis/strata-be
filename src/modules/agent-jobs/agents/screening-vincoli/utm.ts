// WGS84/ETRS89 geographic → UTM zone 32N (EPSG:32632), Snyder's transverse Mercator series.
// ETRS89 and WGS84 differ by well under a metre in Italy: negligible for a screening.
const A = 6_378_137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const K0 = 0.9996;
const LON0 = (9 * Math.PI) / 180;

export function toUtm32([lon, lat]: number[]): [number, number] {
  const phi = (lat! * Math.PI) / 180;
  const lambda = (lon! * Math.PI) / 180;
  const sin = Math.sin(phi);
  const cos = Math.cos(phi);
  const n = A / Math.sqrt(1 - E2 * sin * sin);
  const t = Math.tan(phi) ** 2;
  const c = EP2 * cos * cos;
  const a = cos * (lambda - LON0);
  const m = A * ((1 - E2 / 4 - (3 * E2 ** 2) / 64 - (5 * E2 ** 3) / 256) * phi
    - ((3 * E2) / 8 + (3 * E2 ** 2) / 32 + (45 * E2 ** 3) / 1024) * Math.sin(2 * phi)
    + ((15 * E2 ** 2) / 256 + (45 * E2 ** 3) / 1024) * Math.sin(4 * phi)
    - ((35 * E2 ** 3) / 3072) * Math.sin(6 * phi));
  const x = K0 * n * (a + ((1 - t + c) * a ** 3) / 6 + ((5 - 18 * t + t * t + 72 * c - 58 * EP2) * a ** 5) / 120);
  const y = K0 * (m + n * Math.tan(phi) * ((a * a) / 2 + ((5 - t + 9 * c + 4 * c * c) * a ** 4) / 24
    + ((61 - 58 * t + t * t + 600 * c - 330 * EP2) * a ** 6) / 720));
  return [x + 500_000, y];
}

/** Reprojects any GeoJSON geometry's coordinates (nested arrays of [lon, lat]). */
export function geometryToUtm32<T>(geometry: T): T {
  const walk = (value: unknown): unknown => Array.isArray(value)
    ? (typeof value[0] === 'number' ? toUtm32(value as number[]) : value.map(walk))
    : value;
  if (!geometry || typeof geometry !== 'object') return geometry;
  const g = geometry as { type?: string; coordinates?: unknown; geometries?: unknown[] };
  if (g.type === 'GeometryCollection') return { ...g, geometries: (g.geometries ?? []).map(geometryToUtm32) } as T;
  return { ...g, coordinates: walk(g.coordinates) } as T;
}

export function envelope(points: number[][], margin = 0): [number, number, number, number] {
  const xs = points.map((p) => p[0]!);
  const ys = points.map((p) => p[1]!);
  return [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin];
}
