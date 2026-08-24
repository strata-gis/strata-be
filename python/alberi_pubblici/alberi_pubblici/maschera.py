from __future__ import annotations

from typing import Iterable, Sequence


BBox = tuple[float, float, float, float]
Point = tuple[float, float]
Polygon = Sequence[Point]


def point_in_ring(point: Point, ring: Polygon) -> bool:
    x, y = point
    inside = False
    j = len(ring) - 1
    for i, (xi, yi) in enumerate(ring):
        xj, yj = ring[j]
        intersects = ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 0.0) + xi)
        if intersects:
            inside = not inside
        j = i
    return inside


def is_public(point: Point, public_polygons: Iterable[Polygon], private_polygons: Iterable[Polygon]) -> bool:
    if any(point_in_ring(point, polygon) for polygon in private_polygons):
        return False
    public = list(public_polygons)
    if not public:
        return True
    return any(point_in_ring(point, polygon) for polygon in public)


def bbox_polygon(bbox: BBox) -> list[Point]:
    min_x, min_y, max_x, max_y = bbox
    return [(min_x, min_y), (max_x, min_y), (max_x, max_y), (min_x, max_y)]
