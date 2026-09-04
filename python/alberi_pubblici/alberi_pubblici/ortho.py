from __future__ import annotations

import math
import tempfile
from pathlib import Path
from typing import Any
from urllib.request import urlopen

from .config import MIN_ORTHO_COVERAGE_PCT, TARGET_GSD_CM
from .maschera import BBox
from .roads import lonlat_to_tile


def _is_local(url: str | None) -> bool:
    return not url or url.startswith("local-test://")


def _gsd_cm_for_zoom(lat: float, zoom: int) -> float:
    meters = 156543.03392 * math.cos(math.radians(lat)) / (2 ** zoom)
    return meters * 100.0


def zoom_for_gsd(lat: float, target_cm: float = TARGET_GSD_CM) -> int:
    for zoom in range(12, 20):
        if _gsd_cm_for_zoom(lat, zoom) <= target_cm:
            return zoom
    return 19


def fetch_ortho(job: dict[str, object], bbox: BBox) -> dict[str, Any]:
    url = str(job.get("orthoUrl") or "")
    protocol = str(job.get("orthoProtocol") or "XYZ")
    imagery_class = str(job.get("imageryClass") or "basemap_fallback")
    if _is_local(url):
        mode = str(job.get("mode") or "local-test")
        return {
            "path": None,
            "gsdCm": TARGET_GSD_CM,
            "coveragePct": 100.0,
            "source": url or "local-test://ortho",
            "attribution": "local-test",
            "imageryClass": "synthetic" if mode != "live" else (imagery_class if imagery_class != "synthetic" else "basemap_fallback"),
            "date": None,
        }

    mid_lat = (bbox[1] + bbox[3]) / 2
    zoom = zoom_for_gsd(mid_lat)
    gsd_cm = _gsd_cm_for_zoom(mid_lat, zoom)
    path = _download_xyz_mosaic(url, bbox, zoom) if protocol == "XYZ" else None
    coverage = 100.0 if path else 0.0
    if coverage < MIN_ORTHO_COVERAGE_PCT:
        raise RuntimeError(f"Orthophoto coverage {coverage:.1f}% is below {MIN_ORTHO_COVERAGE_PCT}%")
    if gsd_cm > TARGET_GSD_CM:
        raise RuntimeError(f"Orthophoto GSD {gsd_cm:.1f} cm exceeds the {TARGET_GSD_CM} cm cap")
    return {
        "path": str(path) if path else None,
        "gsdCm": round(gsd_cm, 1),
        "coveragePct": coverage,
        "source": url,
        "attribution": "Esri, Maxar, Earthstar Geographics, and the GIS User Community" if "arcgisonline" in url else url,
        "imageryClass": imagery_class,
        "date": None,
    }


def _download_xyz_mosaic(template: str, bbox: BBox, zoom: int) -> Path:
    min_x, min_y, max_x, max_y = bbox
    x0, y1 = lonlat_to_tile(min_x, max_y, zoom)
    x1, y0 = lonlat_to_tile(max_x, min_y, zoom)
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    try:
        from PIL import Image
    except ImportError as error:
        raise RuntimeError("Pillow is required to mosaic XYZ orthophoto tiles") from error

    tile_size = 256
    width = (x1 - x0 + 1) * tile_size
    height = (y1 - y0 + 1) * tile_size
    mosaic = Image.new("RGB", (width, height))
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            tile_url = template.replace("{z}", str(zoom)).replace("{x}", str(x)).replace("{y}", str(y))
            with urlopen(tile_url, timeout=30) as response:  # noqa: S310
                from io import BytesIO
                tile = Image.open(BytesIO(response.read())).convert("RGB")
            mosaic.paste(tile, ((x - x0) * tile_size, (y - y0) * tile_size))
    output = Path(tempfile.mkstemp(suffix=".png")[1])
    mosaic.save(output)
    return output
