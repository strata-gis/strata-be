from __future__ import annotations

from typing import Any


def feature_collection(features: list[dict[str, Any]], provenance: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "FeatureCollection",
        "features": features,
        "provenance": provenance,
    }


def point_feature(tree_id: str, x: float, y: float, properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "Feature",
        "id": tree_id,
        "geometry": {"type": "Point", "coordinates": [x, y]},
        "properties": properties,
    }
