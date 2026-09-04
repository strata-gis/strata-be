from __future__ import annotations

from .config import (
    ALLOMETRY_CITATION,
    CLOSED_CANOPY_IOU,
    DBH_CM_PER_CROWN_M,
    DEEPFOREST_CHECKPOINT,
    HEIGHT_M_PER_CROWN_M,
    MIN_DBH_CM,
    MIN_HEIGHT_M,
    PIPELINE_VERSION,
    QUALITY_LIMITS,
    ROAD_BUFFER_M,
)


def build_quality(job: dict[str, object], *, counts: dict[str, int], ortho: dict[str, object], context_incomplete: bool) -> dict[str, object]:
    mode = str(job.get("mode") or "local-test")
    region = str(job["region"])
    requested = job.get("requestedRegion")
    inferred = bool(job.get("regionInferred", True))
    return {
        "precisionClass": "method_declared",
        "confidenceKind": "placeholder" if mode == "local-test" else "deepforest_score",
        "imageryClass": ortho.get("imageryClass") or ("synthetic" if mode == "local-test" else "basemap_fallback"),
        "region": {
            "slug": region,
            "method": "centroid_in_istat_polygon",
            "inferred": inferred,
            "requested": requested,
            "mismatch": bool(requested and requested != region),
        },
        "model": {
            "name": "deepforest",
            "version": "1.x" if mode == "live" else "unwired-local-test",
            "checkpoint": DEEPFOREST_CHECKPOINT if mode == "live" else "none",
        },
        "imagery": {
            "source": ortho.get("source"),
            "attribution": ortho.get("attribution"),
            "gsdCm": ortho.get("gsdCm"),
            "coveragePct": ortho.get("coveragePct"),
            "date": ortho.get("date"),
        },
        "filters": {
            "minHeightM": MIN_HEIGHT_M,
            "minDbhCm": MIN_DBH_CM,
            "closedCanopyIou": CLOSED_CANOPY_IOU,
            "roadBufferM": ROAD_BUFFER_M,
        },
        "counts": counts,
        "allometry": {
            "heightFactor": HEIGHT_M_PER_CROWN_M,
            "dbhFactor": DBH_CM_PER_CROWN_M,
            "citation": ALLOMETRY_CITATION,
            "estimate": True,
        },
        "limits": list(QUALITY_LIMITS),
        "contextIncomplete": context_incomplete,
        "pipelineVersion": PIPELINE_VERSION,
    }
