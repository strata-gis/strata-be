from __future__ import annotations

from .allometry import estimate_from_crown
from .cadastre import load_cadastre_masks
from .canopy import closed_canopy_indices
from .config import ADE_DATASET, ALLOWED_REGIONS, CLOSED_CANOPY_IOU
from .detection import detect_crowns
from .export import feature_collection, point_feature
from .filtro import is_significant
from .maschera import BBox, is_public, point_near_roads
from .ortho import fetch_ortho
from .quality import build_quality
from .roads import load_road_lines


def _validate(bbox: list[float], region: str) -> BBox:
    if region not in ALLOWED_REGIONS:
        raise ValueError(f"region {region!r} is outside v1 scope")
    if len(bbox) != 4 or bbox[0] >= bbox[2] or bbox[1] >= bbox[3]:
        raise ValueError("bbox must be [minX,minY,maxX,maxY]")
    return (bbox[0], bbox[1], bbox[2], bbox[3])


def _crown_box(x: float, y: float, crown_m: float, bbox: BBox) -> list[float]:
    span = (bbox[2] - bbox[0]) * 0.02 * (crown_m / 8.0)
    return [x - span, y - span, x + span, y + span]


def _context_for(point: tuple[float, float], hint: str, road_lines: list, context_incomplete: bool) -> str:
    if road_lines:
        return "street_row" if point_near_roads(point, road_lines) else "park"
    if context_incomplete:
        return "public" if hint not in {"street_row", "park"} else hint
    return str(hint)


def run_pipeline(job: dict[str, object]) -> dict[str, object]:
    bbox = _validate(list(job["bbox"]), str(job["region"]))  # type: ignore[arg-type]
    mode = str(job.get("mode") or "local-test")
    region = str(job["region"])
    public_polygons, private_polygons, cadastre_source = load_cadastre_masks(job, bbox)
    road_lines, context_incomplete = load_road_lines(job, bbox)
    ortho = fetch_ortho(job, bbox)
    detections = detect_crowns(bbox, mode, ortho)
    boxes = [_crown_box(float(item["x"]), float(item["y"]), float(item["crown_m"]), bbox) for item in detections]
    closed = closed_canopy_indices(boxes, CLOSED_CANOPY_IOU)
    features: list[dict[str, object]] = []
    counts = {"detected": len(detections), "privateExcluded": 0, "closedCanopyExcluded": 0, "belowThreshold": 0, "kept": 0}
    for index, item in enumerate(detections):
        point = (float(item["x"]), float(item["y"]))
        if not is_public(point, public_polygons, private_polygons):
            counts["privateExcluded"] += 1
            continue
        if index in closed:
            counts["closedCanopyExcluded"] += 1
            continue
        estimated = estimate_from_crown(float(item["crown_m"]))
        if not is_significant(float(estimated["height_m_est"]), float(estimated["dbh_cm_est"])):
            counts["belowThreshold"] += 1
            continue
        counts["kept"] += 1
        score = float(item.get("score") or 0.6)
        properties = {
            **estimated,
            "context": _context_for(point, str(item["context_hint"]), road_lines, context_incomplete),
            "closed_canopy": False,
            "confidence": score,
            "confidence_kind": "placeholder" if mode != "live" else "deepforest_score",
            "region": region,
        }
        features.append(point_feature(str(item["id"]), point[0], point[1], properties))
    quality = build_quality(job, counts=counts, ortho=ortho, context_incomplete=context_incomplete)
    return feature_collection(
        features,
        {
            "region": region,
            "cadastreDataset": ADE_DATASET.get(region, cadastre_source),
            "cadastreUrl": job.get("cadastreUrl") or cadastre_source,
            "minHeightM": 6,
            "minDbhCm": 45,
            "allometry": quality["allometry"]["citation"],
            "mode": mode,
            "count": len(features),
            "quality": quality,
        },
    )
