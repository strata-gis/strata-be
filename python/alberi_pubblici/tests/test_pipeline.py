from alberi_pubblici.allometry import estimate_from_crown
from alberi_pubblici.canopy import closed_canopy_indices
from alberi_pubblici.eval import evaluate
from alberi_pubblici.filtro import is_significant
from alberi_pubblici.maschera import is_public, point_near_roads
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
    assert result["provenance"]["quality"]["counts"]["kept"] == 2
    assert result["provenance"]["quality"]["counts"]["detected"] == 6
    assert result["provenance"]["quality"]["confidenceKind"] == "placeholder"
    assert all(feature["properties"]["estimate"] is True for feature in result["features"])


def test_rejects_regions_outside_italy():
    try:
        run_pipeline({"bbox": [11, 44, 12, 45], "region": "narnia", "mode": "local-test"})
    except ValueError as error:
        assert "narnia" in str(error)
    else:
        raise AssertionError("expected ValueError")


def test_cadastre_url_is_recorded_and_job_polygons_mask():
    result = run_pipeline({
        "bbox": [10.4, 44.9, 10.5, 45.0],
        "region": "lombardia",
        "mode": "local-test",
        "cadastreUrl": "local-test://ade-lombardia-zip",
        "public_polygons": [[(10.4, 44.9), (10.5, 44.9), (10.5, 45.0), (10.4, 45.0)]],
        "private_polygons": [[(10.4, 44.9), (10.42, 44.9), (10.42, 45.0), (10.4, 45.0)]],
    })
    assert result["provenance"]["cadastreUrl"] == "local-test://ade-lombardia-zip"
    ids = {feature["id"] for feature in result["features"]}
    assert "private" not in ids
    assert result["provenance"]["quality"]["counts"]["privateExcluded"] >= 1


def test_live_local_urls_use_deepforest_score_kind():
    result = run_pipeline({
        "bbox": [9.15, 45.44, 9.22, 45.50],
        "region": "lombardia",
        "mode": "live",
        "cadastreUrl": "local-test://ade",
        "orthoUrl": "local-test://ortho",
        "imageryClass": "basemap_fallback",
    })
    assert result["provenance"]["cadastreUrl"] == "local-test://ade"
    assert result["provenance"]["quality"]["confidenceKind"] == "deepforest_score"
    assert result["features"][0]["properties"]["confidence"] == 0.84


def test_road_buffer_marks_street_row():
    point = (0.0, 0.0)
    line = [(0.0, 0.0), (0.001, 0.0)]
    assert point_near_roads(point, [line], buffer_m=2.0) is True
    assert point_near_roads((10.0, 10.0), [line], buffer_m=2.0) is False


def test_eval_matching_counts_true_positives():
    predicted = {"features": [{"geometry": {"coordinates": [9.0, 45.0]}}]}
    truth = {"features": [{"geometry": {"coordinates": [9.00001, 45.0]}}, {"geometry": {"coordinates": [10.0, 45.0]}}]}
    report = evaluate(predicted, truth, radius_m=3.0)
    assert report["truePositive"] == 1
    assert report["falseNegative"] == 1
    assert report["precision"] == 1.0
