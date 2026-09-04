"""Optional local evaluation against a private ground-truth GeoJSON.

Set TREES_GT_PATH to a FeatureCollection of points. Predicted features are read
from stdin. Never commit municipal censuses; this module is off the product path.
"""

from __future__ import annotations

import json
import math
import os
import sys


def _distance_m(left: list[float], right: list[float]) -> float:
    lat = math.radians((left[1] + right[1]) / 2)
    dx = (left[0] - right[0]) * 111_320 * math.cos(lat)
    dy = (left[1] - right[1]) * 110_574
    return math.hypot(dx, dy)


def evaluate(predicted: dict, truth: dict, radius_m: float = 3.0) -> dict[str, float | int]:
    pred_pts = [feature["geometry"]["coordinates"] for feature in predicted.get("features", [])]
    truth_pts = [feature["geometry"]["coordinates"] for feature in truth.get("features", [])]
    matched_truth: set[int] = set()
    true_positive = 0
    for pred in pred_pts:
        for index, truth_pt in enumerate(truth_pts):
            if index in matched_truth:
                continue
            if _distance_m(pred, truth_pt) <= radius_m:
                matched_truth.add(index)
                true_positive += 1
                break
    false_positive = len(pred_pts) - true_positive
    false_negative = len(truth_pts) - len(matched_truth)
    precision = true_positive / (true_positive + false_positive) if (true_positive + false_positive) else 0.0
    recall = true_positive / (true_positive + false_negative) if (true_positive + false_negative) else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) else 0.0
    return {
        "truePositive": true_positive,
        "falsePositive": false_positive,
        "falseNegative": false_negative,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "radiusM": radius_m,
        "predicted": len(pred_pts),
        "truth": len(truth_pts),
    }


def main() -> int:
    path = os.environ.get("TREES_GT_PATH")
    if not path:
        print("TREES_GT_PATH is not set; skip empirical evaluation", file=sys.stderr)
        return 2
    predicted = json.load(sys.stdin)
    with open(path, encoding="utf-8") as handle:
        truth = json.load(handle)
    json.dump(evaluate(predicted, truth), sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
