"""Convert a PDF sheet into DXF linework, a DWF 6 sheet, and two PNG previews.

Vector pages keep their paths. Scanned or hand-drawn pages are deskewed and
traced as polylines. Text stays as strokes. The downloadable file is DWF,
written from the same polylines as the DXF.
"""

from __future__ import annotations

import io
import json
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
import ezdxf
import fitz
import numpy as np

from drawings.dwf import write_dwf
from drawings.trace import prepare_ink, render_trace, trace_lines

MAX_PAGES = 20
PREVIEW_EDGE = 1400
PAGE_GAP = 40.0

Point = tuple[float, float]
Polyline = list[Point]


class ConversionError(Exception):
    """The PDF cannot be converted. `code` is a stable machine string."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Conversion:
    kind: str
    pages: int
    entity_count: int
    dxf: bytes
    dwf: bytes
    page_png: bytes
    drawing_png: bytes


def convert_pdf(pdf: bytes, *, max_pages: int = MAX_PAGES) -> Conversion:
    if not pdf.startswith(b"%PDF"):
        raise ConversionError("pdf_invalid", "File is not a PDF")
    try:
        document = fitz.open(stream=pdf, filetype="pdf")
    except Exception as error:
        raise ConversionError("pdf_unreadable", "PDF could not be opened") from error
    if document.page_count < 1:
        raise ConversionError("pdf_empty", "PDF has no pages")
    if document.page_count > max_pages:
        raise ConversionError("pdf_too_many_pages", f"PDF has more than {max_pages} pages")

    page_kinds: list[str] = []
    page_polylines: list[list[Polyline]] = []
    page_sizes: list[tuple[float, float]] = []
    first_page_png: bytes | None = None
    first_drawing_png: bytes | None = None

    for index in range(document.page_count):
        page = document[index]
        kind = _page_kind(page)
        page_kinds.append(kind)
        if kind == "vector":
            polylines = _vector_polylines(page)
            width, height = float(page.rect.width), float(page.rect.height)
        else:
            color = _render_page(page)
            gray = prepare_ink(color)
            pixel_lines = trace_lines(gray)
            height, width = gray.shape[:2]
            width, height = float(width), float(height)
            polylines = [[(x, height - y) for x, y in line] for line in pixel_lines]
            if index == 0:
                first_page_png = _png(cv2.cvtColor(_fit(color, PREVIEW_EDGE), cv2.COLOR_RGB2BGR))
                first_drawing_png = _png(_fit(render_trace(gray.shape, pixel_lines), PREVIEW_EDGE))
        page_polylines.append(polylines)
        page_sizes.append((width, height))
        if index == 0 and kind == "vector":
            preview = _render_page(page)
            first_page_png = _png(cv2.cvtColor(_fit(preview, PREVIEW_EDGE), cv2.COLOR_RGB2BGR))
            first_drawing_png = _png(_fit(_vector_preview(polylines, width, height), PREVIEW_EDGE))

    document.close()
    kind = "raster" if page_kinds.count("raster") >= page_kinds.count("vector") else "vector"
    dxf, entity_count = _write_dxf(page_polylines, page_sizes, kind)
    layer = "VECTOR" if kind == "vector" else "TRACE"
    dwf = write_dwf(page_polylines, page_sizes, layer=layer, source_name="sheet.pdf", page_gap=PAGE_GAP)
    if first_page_png is None or first_drawing_png is None:
        raise ConversionError("preview_failed", "Preview could not be rendered")
    return Conversion(
        kind=kind,
        pages=len(page_kinds),
        entity_count=entity_count,
        dxf=dxf,
        dwf=dwf,
        page_png=first_page_png,
        drawing_png=first_drawing_png,
    )


def convert_file(input_path: str, output_dir: str) -> dict[str, object]:
    source = Path(input_path).read_bytes()
    result = convert_pdf(source)
    destination = Path(output_dir)
    destination.mkdir(parents=True, exist_ok=True)
    (destination / "drawing.dxf").write_bytes(result.dxf)
    (destination / "drawing.dwf").write_bytes(result.dwf)
    (destination / "page.png").write_bytes(result.page_png)
    (destination / "drawing.png").write_bytes(result.drawing_png)
    summary = {
        "kind": result.kind,
        "pages": result.pages,
        "entityCount": result.entity_count,
        "dxf": "drawing.dxf",
        "dwf": "drawing.dwf",
        "pagePreview": "page.png",
        "drawingPreview": "drawing.png",
        "downloadFormat": "dwf",
    }
    (destination / "result.json").write_text(json.dumps(summary), encoding="utf-8")
    return summary


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python -m drawings INPUT.pdf OUTPUT_DIR", file=sys.stderr)
        return 2
    try:
        print(json.dumps(convert_file(argv[0], argv[1])))
    except ConversionError as error:
        print(json.dumps({"error": error.code, "message": str(error)}), file=sys.stderr)
        return 1
    return 0


def _page_kind(page: fitz.Page) -> str:
    drawings = page.get_drawings()
    items = sum(len(drawing.get("items") or []) for drawing in drawings)
    images = page.get_images()
    if images and items < 8:
        return "raster"
    if items >= 8:
        return "vector"
    return "raster" if images or items == 0 else "vector"


def _vector_polylines(page: fitz.Page) -> list[Polyline]:
    polylines: list[Polyline] = []
    for drawing in page.get_drawings():
        polylines.extend(_items_to_polylines(drawing.get("items") or []))
    return polylines


def _items_to_polylines(items: list[object]) -> list[Polyline]:
    polylines: list[Polyline] = []
    current: Polyline = []

    def flush() -> None:
        nonlocal current
        if len(current) >= 2:
            polylines.append(current)
        current = []

    for item in items:
        if not isinstance(item, tuple) or not item:
            flush()
            continue
        op = item[0]
        if op == "l" and len(item) >= 3:
            start, end = _xy(item[1]), _xy(item[2])
            if current and _near(current[-1], start):
                current.append(end)
            else:
                flush()
                current = [start, end]
        elif op == "c" and len(item) >= 4:
            controls = [_xy(item[1]), _xy(item[2]), _xy(item[3])]
            origin = current[-1] if current else controls[0]
            sampled = _bezier(origin, controls[0], controls[1], controls[2])
            if current:
                current.extend(sampled[1:])
            else:
                current = sampled
        elif op == "re" and len(item) >= 2:
            flush()
            rect = item[1]
            x0, y0, x1, y1 = float(rect.x0), float(rect.y0), float(rect.x1), float(rect.y1)
            polylines.append([(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)])
        elif op == "qu" and len(item) >= 2:
            flush()
            corners = [_xy(point) for point in item[1]]
            if len(corners) >= 2:
                if corners[0] != corners[-1]:
                    corners.append(corners[0])
                polylines.append(corners)
        else:
            flush()
    flush()
    return polylines


def _render_page(page: fitz.Page) -> np.ndarray:
    pixmap = page.get_pixmap(dpi=400, alpha=False)
    channels = pixmap.n
    image = np.frombuffer(pixmap.samples, dtype=np.uint8).reshape(pixmap.height, pixmap.width, channels)
    if channels == 1:
        image = cv2.cvtColor(image, cv2.COLOR_GRAY2RGB)
    elif channels == 4:
        image = image[:, :, :3]
    return image.copy()


def _write_dxf(
    pages: list[list[Polyline]],
    sizes: list[tuple[float, float]],
    kind: str,
) -> tuple[bytes, int]:
    document = ezdxf.new("R2018")
    layer = "VECTOR" if kind == "vector" else "TRACE"
    document.layers.add(layer)
    model = document.modelspace()
    offset_y = 0.0
    count = 0
    for polylines, (width, height) in zip(pages, sizes, strict=True):
        for polyline in polylines:
            points = [(x, y + offset_y) for x, y in polyline]
            if len(points) < 2:
                continue
            model.add_lwpolyline(points, dxfattribs={"layer": layer})
            count += 1
        offset_y += height + PAGE_GAP
        _ = width
    if count == 0:
        model.add_line((0, 0), (1, 0), dxfattribs={"layer": layer})
        count = 1
    stream = io.StringIO()
    document.write(stream)
    return stream.getvalue().encode("utf-8"), count


def _vector_preview(polylines: list[Polyline], width: float, height: float) -> np.ndarray:
    scale = 2.0
    canvas = np.full((max(1, int(height * scale)), max(1, int(width * scale)), 3), 255, np.uint8)
    for polyline in polylines:
        points = np.array(
            [[int(round(x * scale)), int(round((height - y) * scale))] for x, y in polyline],
            np.int32,
        )
        if len(points) >= 2:
            cv2.polylines(canvas, [points], False, (0, 0, 0), 2, cv2.LINE_AA)
    return canvas


def _fit(image: np.ndarray, longest: int) -> np.ndarray:
    height, width = image.shape[:2]
    edge = max(height, width)
    if edge <= longest:
        return image
    scale = longest / edge
    return cv2.resize(
        image,
        (max(1, int(width * scale)), max(1, int(height * scale))),
        interpolation=cv2.INTER_AREA,
    )


def _png(image: np.ndarray) -> bytes:
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise ConversionError("preview_failed", "Preview could not be encoded")
    return encoded.tobytes()


def _xy(value: object) -> Point:
    return (float(value.x), float(value.y))  # type: ignore[attr-defined]


def _near(left: Point, right: Point) -> bool:
    return abs(left[0] - right[0]) < 0.05 and abs(left[1] - right[1]) < 0.05


def _bezier(p0: Point, p1: Point, p2: Point, p3: Point, steps: int = 8) -> list[Point]:
    points: list[Point] = []
    for index in range(steps + 1):
        t = index / steps
        u = 1 - t
        x = (u ** 3) * p0[0] + 3 * (u ** 2) * t * p1[0] + 3 * u * (t ** 2) * p2[0] + (t ** 3) * p3[0]
        y = (u ** 3) * p0[1] + 3 * (u ** 2) * t * p1[1] + 3 * u * (t ** 2) * p2[1] + (t ** 3) * p3[1]
        points.append((x, y))
    return points
