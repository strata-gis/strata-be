from __future__ import annotations

from .config import MIN_DBH_CM, MIN_HEIGHT_M


def is_significant(height_m_est: float, dbh_cm_est: float) -> bool:
    return height_m_est >= MIN_HEIGHT_M and dbh_cm_est > MIN_DBH_CM
