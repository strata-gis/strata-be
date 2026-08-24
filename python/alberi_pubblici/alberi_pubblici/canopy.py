from __future__ import annotations

from typing import Sequence


def _iou(left: Sequence[float], right: Sequence[float]) -> float:
    ax1, ay1, ax2, ay2 = left
    bx1, by1, bx2, by2 = right
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    inter = (ix2 - ix1) * (iy2 - iy1)
    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    union = area_a + area_b - inter
    return inter / union if union else 0.0


def closed_canopy_indices(boxes: Sequence[Sequence[float]], threshold: float) -> set[int]:
    excluded: set[int] = set()
    for i, box in enumerate(boxes):
        for j in range(i + 1, len(boxes)):
            if _iou(box, boxes[j]) >= threshold:
                excluded.add(i)
                excluded.add(j)
    return excluded
