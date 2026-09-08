import type { Bbox } from './connectors/wfs.connector.js';
export type { Bbox } from './connectors/wfs.connector.js';

export function asBbox(value: unknown): Bbox | undefined {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) return;
  const [west, south, east, north] = value as Bbox;
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) return;
  return [west, south, east, north];
}

export function intersects(left: Bbox, right: Bbox): boolean {
  return left[0] <= right[2] && left[2] >= right[0] && left[1] <= right[3] && left[3] >= right[1];
}

export function covers(outer: Bbox, inner: Bbox): boolean {
  return outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
}
