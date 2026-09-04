from __future__ import annotations

from math import cos, radians, sqrt
from typing import Any, Iterable, Sequence

from .config import ROAD_BUFFER_M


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


def _rings_from_geometry(geometry: dict[str, Any]) -> list[list[Point]]:
    kind = geometry.get("type")
    coordinates = geometry.get("coordinates")
    if not kind or coordinates is None:
        return []
    if kind == "Polygon":
        return [[(float(x), float(y)) for x, y in ring] for ring in coordinates]
    if kind == "MultiPolygon":
        rings: list[list[Point]] = []
        for polygon in coordinates:
            rings.extend([(float(x), float(y)) for x, y in ring] for ring in polygon)
        return rings
    return []


def rings_from_feature_collection(collection: dict[str, Any]) -> list[list[Point]]:
    rings: list[list[Point]] = []
    for feature in collection.get("features") or []:
        geometry = feature.get("geometry") if isinstance(feature, dict) else None
        if isinstance(geometry, dict):
            rings.extend(_rings_from_geometry(geometry))
    return rings


def lines_from_feature_collection(collection: dict[str, Any]) -> list[list[Point]]:
    lines: list[list[Point]] = []
    for feature in collection.get("features") or []:
        geometry = feature.get("geometry") if isinstance(feature, dict) else None
        if not isinstance(geometry, dict):
            continue
        kind = geometry.get("type")
        coordinates = geometry.get("coordinates")
        if kind == "LineString" and coordinates:
            lines.append([(float(x), float(y)) for x, y in coordinates])
        elif kind == "MultiLineString" and coordinates:
            for line in coordinates:
                lines.append([(float(x), float(y)) for x, y in line])
    return lines


def _point_to_segment_m(point: Point, start: Point, end: Point) -> float:
    lat0 = radians((point[1] + start[1] + end[1]) / 3.0)
    meters_per_deg_lat = 110_574.0
    meters_per_deg_lon = 111_320.0 * cos(lat0)
    px = point[0] * meters_per_deg_lon
    py = point[1] * meters_per_deg_lat
    ax = start[0] * meters_per_deg_lon
    ay = start[1] * meters_per_deg_lat
    bx = end[0] * meters_per_deg_lon
    by = end[1] * meters_per_deg_lat
    dx, dy = bx - ax, by - ay
    length2 = dx * dx + dy * dy
    if length2 == 0:
        return sqrt((px - ax) ** 2 + (py - ay) ** 2)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length2))
    return sqrt((px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2)


def point_near_roads(point: Point, lines: Iterable[Sequence[Point]], buffer_m: float = ROAD_BUFFER_M) -> bool:
    for line in lines:
        for index in range(len(line) - 1):
            if _point_to_segment_m(point, line[index], line[index + 1]) <= buffer_m:
                return True
    return False
