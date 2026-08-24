from alberi_pubblici.allometry import estimate_from_crown
from alberi_pubblici.canopy import closed_canopy_indices
from alberi_pubblici.filtro import is_significant
from alberi_pubblici.maschera import is_public
from alberi_pubblici.pipeline import run_pipeline


def test_allometry_marks_estimates():
    result = estimate_from_crown(8)
    assert result["estimate"] is True
    assert result["height_m_est"] == 8.8
    assert result["dbh_cm_est"] == 56.0


def test_filter_requires_six_metres_and_over_45cm():
    assert is_significant(6.0, 45.1) is True
    assert is_significant(5.9, 50.0) is False
    assert is_significant(7.0, 45.0) is False


def test_private_polygons_win():
    public = [((0, 0), (10, 0), (10, 10), (0, 10))]
    private = [((0, 0), (2, 0), (2, 10), (0, 10))]
    assert is_public((1, 5), public, private) is False
    assert is_public((5, 5), public, private) is True


def test_closed_canopy_excludes_overlap():
    boxes = [[0, 0, 2, 2], [0.2, 0.2, 2.2, 2.2], [10, 10, 11, 11]]
    assert closed_canopy_indices(boxes, 0.35) == {0, 1}


def test_local_test_pipeline_keeps_only_public_significant_trees():
    result = run_pipeline({"bbox": [10.4, 44.9, 10.5, 45.0], "region": "lombardia", "mode": "local-test"})
    ids = {feature["id"] for feature in result["features"]}
    assert ids == {"street-significant", "park-significant"}
    assert result["provenance"]["count"] == 2
    assert all(feature["properties"]["estimate"] is True for feature in result["features"])


def test_rejects_regions_outside_lombardy():
    try:
        run_pipeline({"bbox": [11, 44, 12, 45], "region": "toscana", "mode": "local-test"})
    except ValueError as error:
        assert "Lombardy" in str(error)
    else:
        raise AssertionError("expected ValueError")
