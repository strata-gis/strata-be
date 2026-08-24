from __future__ import annotations

from .allometry import estimate_from_crown
from .canopy import closed_canopy_indices
from .config import (
    ADE_DATASET,
    ALLOMETRY_CITATION,
    ALLOWED_REGIONS,
    CLOSED_CANOPY_IOU,
    MIN_DBH_CM,
    MIN_HEIGHT_M,
)
from .detection import detect_crowns
from .export import feature_collection, point_feature
from .filtro import is_significant
from .maschera import BBox, bbox_polygon, is_public


def _validate(bbox: list[float], region: str) -> BBox:
    if region not in ALLOWED_REGIONS:
        raise ValueError(f"region {region!r} is outside v1 scope (Lombardy only)")
    if len(bbox) != 4 or bbox[0] >= bbox[2] or bbox[1] >= bbox[3]:
        raise ValueError("bbox must be [minX,minY,maxX,maxY]")
    return (bbox[0], bbox[1], bbox[2], bbox[3])


def _local_masks(bbox: BBox) -> tuple[list[list[tuple[float, float]]], list[list[tuple[float, float]]]]:
    min_x, min_y, max_x, max_y = bbox
    width = max_x - min_x
    private = [(min_x, min_y), (min_x + width * 0.2, min_y), (min_x + width * 0.2, max_y), (min_x, max_y)]
    return [bbox_polygon(bbox)], [private]


def _crown_box(x: float, y: float, crown_m: float, bbox: BBox) -> list[float]:
    # Local-test degrees-as-meters proxy so overlapping synthetics share a box.
    span = (bbox[2] - bbox[0]) * 0.02 * (crown_m / 8.0)
    return [x - span, y - span, x + span, y + span]


def run_pipeline(job: dict[str, object]) -> dict[str, object]:
    bbox = _validate(list(job["bbox"]), str(job["region"]))  # type: ignore[arg-type]
    mode = str(job.get("mode") or "local-test")
    region = str(job["region"])
    public_polygons, private_polygons = _local_masks(bbox)
    detections = detect_crowns(bbox, mode)
    boxes = [_crown_box(float(item["x"]), float(item["y"]), float(item["crown_m"]), bbox) for item in detections]
    closed = closed_canopy_indices(boxes, CLOSED_CANOPY_IOU)
    features: list[dict[str, object]] = []
    for index, item in enumerate(detections):
        point = (float(item["x"]), float(item["y"]))
        if not is_public(point, public_polygons, private_polygons):
            continue
        if index in closed:
            continue
        estimated = estimate_from_crown(float(item["crown_m"]))
        if not is_significant(float(estimated["height_m_est"]), float(estimated["dbh_cm_est"])):
            continue
        properties = {
            **estimated,
            "context": item["context_hint"],
            "closed_canopy": False,
            "confidence": 0.6,
            "region": region,
        }
        features.append(point_feature(str(item["id"]), point[0], point[1], properties))
    return feature_collection(
        features,
        {
            "region": region,
            "cadastreDataset": ADE_DATASET[region],
            "minHeightM": MIN_HEIGHT_M,
            "minDbhCm": MIN_DBH_CM,
            "allometry": ALLOMETRY_CITATION,
            "mode": mode,
            "count": len(features),
        },
    )
