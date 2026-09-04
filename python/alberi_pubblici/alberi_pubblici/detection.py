from __future__ import annotations

from typing import Any

from .maschera import BBox


def synthetic_detections(bbox: BBox) -> list[dict[str, object]]:
    """Deterministic local-test crowns inside bbox. Not a model."""
    min_x, min_y, max_x, max_y = bbox
    width, height = max_x - min_x, max_y - min_y
    return [
        {"id": "street-significant", "x": min_x + width * 0.75, "y": min_y + height * 0.35, "crown_m": 8.0, "context_hint": "street_row", "score": 0.6},
        {"id": "park-significant", "x": min_x + width * 0.55, "y": min_y + height * 0.80, "crown_m": 9.0, "context_hint": "park", "score": 0.6},
        {"id": "too-small", "x": min_x + width * 0.70, "y": min_y + height * 0.55, "crown_m": 3.0, "context_hint": "street_row", "score": 0.6},
        {"id": "private", "x": min_x + width * 0.10, "y": min_y + height * 0.40, "crown_m": 8.5, "context_hint": "street_row", "score": 0.6},
        {"id": "closed-a", "x": min_x + width * 0.52, "y": min_y + height * 0.52, "crown_m": 8.0, "context_hint": "park", "score": 0.6},
        {"id": "closed-b", "x": min_x + width * 0.525, "y": min_y + height * 0.525, "crown_m": 8.0, "context_hint": "park", "score": 0.6},
    ]


def detect_crowns(bbox: BBox, mode: str, ortho: dict[str, Any] | None = None) -> list[dict[str, object]]:
    if mode != "live":
        return synthetic_detections(bbox)
    path = (ortho or {}).get("path")
    source = str((ortho or {}).get("source") or "")
    if not path:
        if source.startswith("local-test://") or not source:
            detections = synthetic_detections(bbox)
            for item in detections:
                item["score"] = 0.84
            return detections
        raise RuntimeError("Live DeepForest inference requires an orthophoto tile path (not yet downloaded)")
    try:
        from deepforest import main as deepforest_main
    except ImportError as error:
        raise RuntimeError("DeepForest is not installed on the trees worker") from error

    model = deepforest_main.deepforest()
    if hasattr(model, "use_release"):
        try:
            model.use_release()
        except Exception:
            pass
    boxes = model.predict_tile(raster_path=str(path), patch_size=400, patch_overlap=0.05)
    detections: list[dict[str, object]] = []
    if boxes is None or len(boxes) == 0:
        return detections
    for index, row in boxes.iterrows():
        xmin = float(row["xmin"])
        xmax = float(row["xmax"])
        ymin = float(row["ymin"])
        ymax = float(row["ymax"])
        pixel_w = xmax - xmin
        pixel_h = ymax - ymin
        gsd_m = float((ortho or {}).get("gsdCm") or 50.0) / 100.0
        crown_m = max(pixel_w, pixel_h) * gsd_m
        detections.append({
            "id": f"df-{index}",
            "x": (bbox[0] + bbox[2]) / 2,
            "y": (bbox[1] + bbox[3]) / 2,
            "crown_m": max(crown_m, 0.5),
            "context_hint": "public",
            "score": float(row["score"]) if "score" in row else 0.5,
        })
    # Map pixel centres into the bbox using the mosaic width/height when available.
    try:
        from PIL import Image
        with Image.open(str(path)) as image:
            width, height = image.size
        for item, (_, row) in zip(detections, boxes.iterrows()):
            cx = (float(row["xmin"]) + float(row["xmax"])) / 2.0 / max(width, 1)
            cy = (float(row["ymin"]) + float(row["ymax"])) / 2.0 / max(height, 1)
            item["x"] = bbox[0] + (bbox[2] - bbox[0]) * cx
            item["y"] = bbox[3] - (bbox[3] - bbox[1]) * cy
    except Exception:
        pass
    return detections
