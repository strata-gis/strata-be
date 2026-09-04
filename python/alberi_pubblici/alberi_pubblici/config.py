"""Domain thresholds for Italian public-tree detection.

Height and DBH in v1 are crown-diameter estimates, not field measurements.
Linear crown proxies follow the urban-tree allometry framing in McPherson &
Peper (2012), Arboriculture & Urban Forestry 38(5): 172–180.
"""

from __future__ import annotations

ALLOWED_REGIONS = (
    "valle-aosta",
    "piemonte",
    "liguria",
    "lombardia",
    "trentino-alto-adige",
    "veneto",
    "friuli-venezia-giulia",
    "emilia-romagna",
    "toscana",
    "umbria",
    "marche",
    "lazio",
    "abruzzo",
    "molise",
    "campania",
    "puglia",
    "basilicata",
    "calabria",
    "sicilia",
    "sardegna",
)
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
PIPELINE_VERSION = "trees.public_detect.v2"
MIN_ORTHO_COVERAGE_PCT = 80.0
TARGET_GSD_CM = 50.0
DEEPFOREST_CHECKPOINT = "weecology/DeepForest-tree"
QUALITY_LIMITS = [
    "height_m_est and dbh_cm_est are crown allometry, not field or LiDAR measurements",
    "species is not predicted",
    "Copernicus 30 m imagery is out of scope for street-scale detection",
    "false positives occur on large dark circular objects such as domes",
    "cadastral parcels may be misaligned with the current street layout",
    "basemap fallback imagery is less reliable than official regional orthophotos in dense centres",
    "some cadastral provinces may be missing from the AdE extract",
]
ADE_DATASET = {
    "valle-aosta": "VALLE-AOSTA.zip",
    "piemonte": "PIEMONTE.zip",
    "liguria": "LIGURIA.zip",
    "lombardia": "LOMBARDIA.zip",
    "trentino-alto-adige": "ITALIA.zip",
    "veneto": "VENETO.zip",
    "friuli-venezia-giulia": "FRIULI-VENEZIA-GIULIA.zip",
    "emilia-romagna": "EMILIA-ROMAGNA.zip",
    "toscana": "TOSCANA.zip",
    "umbria": "UMBRIA.zip",
    "marche": "MARCHE.zip",
    "lazio": "LAZIO.zip",
    "abruzzo": "ABRUZZO.zip",
    "molise": "MOLISE.zip",
    "campania": "CAMPANIA.zip",
    "puglia": "PUGLIA.zip",
    "basilicata": "BASILICATA.zip",
    "calabria": "CALABRIA.zip",
    "sicilia": "SICILIA.zip",
    "sardegna": "SARDEGNA.zip",
}
