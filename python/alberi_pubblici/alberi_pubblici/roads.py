from __future__ import annotations

import json
import math
from typing import Any
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .maschera import BBox, lines_from_feature_collection


def _is_local(url: str | None) -> bool:
    return not url or url.startswith("local-test://")


def load_road_lines(job: dict[str, object], bbox: BBox) -> tuple[list[list[tuple[float, float]]], bool]:
    if job.get("road_lines") is not None:
        return job["road_lines"], False  # type: ignore[return-value]
    url = str(job.get("roadsWfsUrl") or "")
    type_name = str(job.get("roadsTypeName") or "")
    if _is_local(url) or not type_name:
        return [], True
    collection = _fetch_geojson(url, {
        "service": "WFS",
        "request": "GetFeature",
        "version": "2.0.0",
        "typeNames": type_name,
        "outputFormat": "application/json",
        "srsName": "EPSG:4326",
        "bbox": f"{bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]},EPSG:4326",
        "count": "5000",
    })
    return lines_from_feature_collection(collection), False


def _fetch_geojson(url: str, params: dict[str, str]) -> dict[str, Any]:
    parsed = url.split("?")[0]
    query = urlencode(params)
    request = Request(f"{parsed}?{query}" if "?" not in url else f"{url}&{query}", headers={"Accept": "application/json"})
    with urlopen(request, timeout=60) as response:  # noqa: S310
        return json.loads(response.read().decode("utf-8"))


def lonlat_to_tile(lon: float, lat: float, zoom: int) -> tuple[int, int]:
    lat = max(min(lat, 85.05112878), -85.05112878)
    n = 2 ** zoom
    x = int((lon + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0 * n)
    return x, y
