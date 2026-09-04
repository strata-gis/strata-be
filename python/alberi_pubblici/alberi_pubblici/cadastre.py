from __future__ import annotations

import json
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .maschera import BBox, Polygon, bbox_polygon, rings_from_feature_collection


def _is_local(url: str | None) -> bool:
    return not url or url.startswith("local-test://")


def _local_masks(bbox: BBox) -> tuple[list[list[tuple[float, float]]], list[list[tuple[float, float]]]]:
    min_x, min_y, max_x, max_y = bbox
    width = max_x - min_x
    private = [(min_x, min_y), (min_x + width * 0.2, min_y), (min_x + width * 0.2, max_y), (min_x, max_y)]
    return [bbox_polygon(bbox)], [private]


def _fetch_geojson(url: str, params: dict[str, str]) -> dict[str, object]:
    parsed = url.split("?")[0]
    query = urlencode(params)
    request = Request(f"{parsed}?{query}" if "?" not in url else f"{url}&{query}", headers={"Accept": "application/json"})
    with urlopen(request, timeout=60) as response:  # noqa: S310 — worker fetches curated WFS URLs
        return json.loads(response.read().decode("utf-8"))


def load_cadastre_masks(job: dict[str, object], bbox: BBox) -> tuple[list[Polygon], list[Polygon], str]:
    if job.get("private_polygons") is not None:
        public = job.get("public_polygons") or [bbox_polygon(bbox)]
        private = job["private_polygons"]
        return public, private, "job-polygons"  # type: ignore[return-value]

    wfs_url = str(job.get("cadastreWfsUrl") or "")
    zip_url = str(job.get("cadastreUrl") or "")
    type_name = str(job.get("cadastreWfsTypeName") or "CP.CadastralParcel")
    if _is_local(wfs_url) and _is_local(zip_url):
        public, private = _local_masks(bbox)
        source = wfs_url or zip_url or "local-test://cadastre"
        return public, private, source

    if wfs_url and not _is_local(wfs_url):
        collection = _fetch_geojson(wfs_url, {
            "service": "WFS",
            "request": "GetFeature",
            "version": "2.0.0",
            "typeNames": type_name,
            "outputFormat": "application/json",
            "srsName": "EPSG:4326",
            "bbox": f"{bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]},EPSG:4326",
            "count": "5000",
        })
        private = rings_from_feature_collection(collection)
        return [bbox_polygon(bbox)], private, wfs_url

    if zip_url and not _is_local(zip_url):
        raise RuntimeError("Regional cadastral zip clipping is not used per job; provide a WFS bbox extract")
    public, private = _local_masks(bbox)
    return public, private, zip_url or "local-test://cadastre"
