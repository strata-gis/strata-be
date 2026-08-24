from __future__ import annotations

from .config import (
    ALLOMETRY_CITATION,
    ALLOMETRY_METHOD,
    DBH_CM_PER_CROWN_M,
    HEIGHT_M_PER_CROWN_M,
)


def estimate_from_crown(crown_m: float) -> dict[str, float | str | bool]:
    if crown_m <= 0:
        raise ValueError("crown_m must be positive")
    return {
        "crown_m": crown_m,
        "height_m_est": round(crown_m * HEIGHT_M_PER_CROWN_M, 2),
        "dbh_cm_est": round(crown_m * DBH_CM_PER_CROWN_M, 2),
        "method": ALLOMETRY_METHOD,
        "estimate": True,
        "citation": ALLOMETRY_CITATION,
    }
