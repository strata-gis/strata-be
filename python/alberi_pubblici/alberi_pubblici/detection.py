from __future__ import annotations

from .maschera import BBox


def synthetic_detections(bbox: BBox) -> list[dict[str, object]]:
    """Deterministic local-test crowns inside bbox. Not a model."""
    min_x, min_y, max_x, max_y = bbox
    width, height = max_x - min_x, max_y - min_y
    return [
        {"id": "street-significant", "x": min_x + width * 0.75, "y": min_y + height * 0.35, "crown_m": 8.0, "context_hint": "street_row"},
        {"id": "park-significant", "x": min_x + width * 0.55, "y": min_y + height * 0.80, "crown_m": 9.0, "context_hint": "park"},
        {"id": "too-small", "x": min_x + width * 0.70, "y": min_y + height * 0.55, "crown_m": 3.0, "context_hint": "street_row"},
        {"id": "private", "x": min_x + width * 0.10, "y": min_y + height * 0.40, "crown_m": 8.5, "context_hint": "street_row"},
        {"id": "closed-a", "x": min_x + width * 0.52, "y": min_y + height * 0.52, "crown_m": 8.0, "context_hint": "park"},
        {"id": "closed-b", "x": min_x + width * 0.525, "y": min_y + height * 0.525, "crown_m": 8.0, "context_hint": "park"},
    ]


def detect_crowns(bbox: BBox, mode: str) -> list[dict[str, object]]:
    if mode == "local-test":
        return synthetic_detections(bbox)
    try:
        import deepforest  # noqa: F401
    except ImportError as error:
        raise RuntimeError("DeepForest is not installed on the trees worker") from error
    raise RuntimeError("Live DeepForest inference requires an orthophoto tile path (not yet wired)")
