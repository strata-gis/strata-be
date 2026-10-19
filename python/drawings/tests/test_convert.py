"""Spike: a vector sheet and a rotated hand-style scan both become DXF plus previews."""

from __future__ import annotations

import io
import json
from pathlib import Path

import cv2
import ezdxf
import fitz
import numpy as np
import pytest

from drawings.convert import convert_file, convert_pdf
from drawings.dwf import read_polylines, write_dwf

PNG = b"\x89PNG\r\n\x1a\n"


def _vector_pdf() -> bytes:
    document = fitz.open()
    page = document.new_page(width=420, height=300)
    shape = page.new_shape()
    shape.draw_line(fitz.Point(30, 40), fitz.Point(360, 40))
    shape.draw_line(fitz.Point(30, 40), fitz.Point(30, 240))
    shape.draw_rect(fitz.Rect(80, 70, 250, 200))
    shape.draw_line(fitz.Point(80, 200), fitz.Point(250, 70))
    shape.finish(color=(0, 0, 0), width=1.2)
    shape.commit()
    payload = document.tobytes()
    document.close()
    return payload


def _scanned_pdf() -> bytes:
    image = np.full((700, 900, 3), 255, np.uint8)
    cv2.rectangle(image, (70, 80), (620, 520), (0, 0, 0), 8)
    cv2.line(image, (70, 280), (620, 280), (0, 0, 0), 6)
    cv2.line(image, (300, 80), (300, 520), (0, 0, 0), 6)
    for row in range(540, 660, 3):
        cv2.line(image, (640, row), (860, row), (80, 80, 80), 1)
    matrix = cv2.getRotationMatrix2D((450, 350), 3.0, 1.0)
    image = cv2.warpAffine(image, matrix, (900, 700), borderValue=(255, 255, 255))
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    document = fitz.open()
    page = document.new_page(width=900, height=700)
    page.insert_image(page.rect, stream=encoded.tobytes())
    payload = document.tobytes()
    document.close()
    return payload


def _assert_dxf(payload: bytes, layer: str) -> int:
    assert b"AC1032" in payload
    document = ezdxf.read(io.StringIO(payload.decode("utf-8")))
    entities = list(document.modelspace())
    assert entities
    assert all(entity.dxf.layer == layer for entity in entities)
    return len(entities)


def _assert_png(payload: bytes) -> None:
    assert payload.startswith(PNG)
    image = cv2.imdecode(np.frombuffer(payload, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    assert image is not None
    assert int(image.min()) < 250


def test_vector_pdf_becomes_dxf_with_previews() -> None:
    result = convert_pdf(_vector_pdf())
    assert result.kind == "vector"
    assert result.pages == 1
    assert result.entity_count >= 2
    _assert_dxf(result.dxf, "VECTOR")
    _assert_png(result.page_png)
    _assert_png(result.drawing_png)
    assert result.dwf.startswith(b"(DWF V06.00)")
    assert read_polylines(result.dwf)


def test_scanned_sheet_is_traced() -> None:
    result = convert_pdf(_scanned_pdf())
    assert result.kind == "raster"
    assert result.pages == 1
    assert 1 <= result.entity_count <= 80
    _assert_dxf(result.dxf, "TRACE")
    _assert_png(result.page_png)
    _assert_png(result.drawing_png)


def test_cli_writes_the_spike_artifacts(tmp_path: Path) -> None:
    source = tmp_path / "sheet.pdf"
    source.write_bytes(_vector_pdf())
    output = tmp_path / "out"
    summary = convert_file(str(source), str(output))
    assert summary["downloadFormat"] == "dwf"
    written = json.loads((output / "result.json").read_text(encoding="utf-8"))
    assert written["kind"] == "vector"
    assert (output / "drawing.dxf").stat().st_size > 200
    assert (output / "drawing.dwf").read_bytes().startswith(b"(DWF V06.00)")
    assert (output / "page.png").read_bytes().startswith(PNG)
    assert (output / "drawing.png").read_bytes().startswith(PNG)


def test_dwf_round_trips_points_including_a_split_polyline() -> None:
    square = [[(0.0, 0.0), (100.0, 0.0), (100.0, 40.0), (0.0, 40.0), (0.0, 0.0)]]
    long = [[(float(index), 0.0) for index in range(300)]]
    payload = write_dwf([square, long], [(120.0, 80.0), (300.0, 10.0)], layer="VECTOR", source_name="sheet.pdf", page_gap=40)
    polylines = read_polylines(payload)
    assert polylines[0] == [(0, 0), (100, 0), (100, 40), (0, 40), (0, 0)]
    flat = [point for line in polylines[1:] for point in line]
    unique = [flat[0]]
    for point in flat[1:]:
        if point != unique[-1]:
            unique.append(point)
    assert unique[0] == (0, 120)
    assert unique[-1] == (299, 120)
    assert len(unique) == 300


def test_dataset_sheet_becomes_a_dwf() -> None:
    sample = Path(__file__).resolve().parents[4] / "strata-fe" / "dataset" / "schede" / "scheda 704.pdf"
    result = convert_pdf(sample.read_bytes())
    assert result.dwf.startswith(b"(DWF V06.00)")
    assert any(len(line) >= 2 for line in read_polylines(result.dwf))


def test_too_many_pages_is_rejected() -> None:
    document = fitz.open()
    for _index in range(3):
        document.new_page(width=100, height=100)
    payload = document.tobytes()
    document.close()
    with pytest.raises(Exception, match="more than 2 pages"):
        convert_pdf(payload, max_pages=2)
