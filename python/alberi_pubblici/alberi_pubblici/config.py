"""Domain thresholds for Lombardy public-tree detection.

Height and DBH in v1 are crown-diameter estimates, not field measurements.
Linear crown proxies follow the urban-tree allometry framing in McPherson &
Peper (2012), Arboriculture & Urban Forestry 38(5): 172–180.
"""

from __future__ import annotations

ALLOWED_REGIONS = ("lombardia",)
MIN_HEIGHT_M = 6.0
MIN_DBH_CM = 45.0
DBH_CM_PER_CROWN_M = 7.0
HEIGHT_M_PER_CROWN_M = 1.1
CLOSED_CANOPY_IOU = 0.35
ROAD_BUFFER_M = 1.0
ALLOMETRY_METHOD = "crown_allometry"
ALLOMETRY_CITATION = (
    "McPherson EG, Peper PJ (2012) Urban tree growth modeling. "
    "Arboriculture & Urban Forestry 38(5): 172-180. Linear crown proxy; estimate only."
)
ADE_DATASET = {
    "lombardia": "LOMBARDIA.zip",
}
