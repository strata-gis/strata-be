"""DWF 6 ePlot package written from the same polylines as the DXF.

The package is the ASCII prefix ``(DWF V06.00)`` plus a ZIP. The graphics stream
uses the 16-bit relative polyline opcode verified against a published sheet:
one count byte (0–254) and signed little-endian deltas. Longer runs are split
so the extended count form is never required. No DWF toolkit, ODA, or LibreDWG.
"""

from __future__ import annotations

import io
import struct
import time
import zipfile
from xml.sax.saxutils import escape

Point = tuple[int, int]
Polyline = list[Point]

_PREFIX = b"(DWF V06.00)"
_MAX_COUNT = 254
_INT16 = 32_767
_SECTION = "com.autodesk.dwf.ePlot_sheet"


def write_dwf(
    pages: list[list[list[tuple[float, float]]]],
    sizes: list[tuple[float, float]],
    *,
    layer: str,
    source_name: str,
    page_gap: float,
) -> bytes:
    """Stack pages the same way the DXF does and wrap them as one ePlot sheet."""
    absolute: list[Polyline] = []
    offset_y = 0
    width = 1
    for polylines, (page_width, page_height) in zip(pages, sizes, strict=True):
        width = max(width, int(round(page_width)))
        for polyline in polylines:
            points = [(int(round(x)), int(round(y + offset_y))) for x, y in polyline]
            points = _drop_repeats(points)
            if len(points) >= 2:
                absolute.append(points)
        offset_y += int(round(page_height)) + int(round(page_gap))
    height = max(1, offset_y - int(round(page_gap)))
    if not absolute:
        absolute = [[(0, 0), (1, 0)]]
    stream = _w2d(absolute, width, height, layer, source_name)
    return _package(stream, width, height, layer, source_name)


def read_polylines(payload: bytes) -> list[Polyline]:
    """Return absolute polylines from a package this module wrote."""
    if not payload.startswith(_PREFIX):
        raise ValueError("missing DWF prefix")
    archive = zipfile.ZipFile(io.BytesIO(payload[len(_PREFIX):]))
    w2d_name = next(name for name in archive.namelist() if name.endswith(".w2d"))
    return _read_w2d(archive.read(w2d_name))


def _drop_repeats(points: Polyline) -> Polyline:
    kept: Polyline = []
    for point in points:
        if not kept or kept[-1] != point:
            kept.append(point)
    return kept


def _split_segment(start: Point, end: Point) -> list[Point]:
    dx = end[0] - start[0]
    dy = end[1] - start[1]
    steps = max(1, -(-abs(dx) // _INT16), -(-abs(dy) // _INT16))
    return [
        (start[0] + round(dx * step / steps), start[1] + round(dy * step / steps))
        for step in range(1, steps + 1)
    ]


def _expand(points: Polyline) -> Polyline:
    expanded = [points[0]]
    for point in points[1:]:
        expanded.extend(_split_segment(expanded[-1], point))
    return expanded


def _quote(value: str) -> str:
    cleaned = "".join(char for char in value if char not in "'()\r\n")
    return f"'{cleaned or 'sheet'}'"


def _w2d(polylines: list[Polyline], width: int, height: int, layer: str, source_name: str) -> bytes:
    stamp = int(time.time())
    # Layer names in a published sheet are bare words: (Layer 1 Text)
    header = (
        "(W2D V06.00)"
        "(Creator 'Strata')"
        f"(Created {stamp} '' '{{strata}}')"
        f"(Modified {stamp} '' '{{strata}}')"
        f"(SourceFilename {_quote(source_name)})"
        "(Units 'inches' ((72 0 0 0)(0 72 0 0)(0 0 1 0)(0 0 0 1)))"
        f"(NamedView 0,0 {width},{height} INITIAL)"
        f"(View 0,0 {width},{height})"
        f"(Layer 1 {''.join(char for char in layer if char.isalnum()) or 'TRACE'})"
    )
    body = bytearray(header.encode("ascii"))
    cursor = (0, 0)
    for polyline in polylines:
        expanded = _expand(polyline)
        start = 0
        while start < len(expanded):
            end = min(len(expanded), start + _MAX_COUNT)
            cursor = _write_polyline(body, cursor, expanded[start:end])
            if end == len(expanded):
                break
            start = end - 1
    body.extend(b"(EndOfDWF)\r\n")
    return bytes(body)


def _write_polyline(body: bytearray, cursor: Point, points: Polyline) -> Point:
    body.append(0x10)
    body.append(len(points))
    x, y = cursor
    for point in points:
        dx = point[0] - x
        dy = point[1] - y
        body.extend(struct.pack("<hh", dx, dy))
        x, y = point
    return (x, y)


def _read_w2d(payload: bytes) -> list[Polyline]:
    polylines: list[Polyline] = []
    cursor = (0, 0)
    index = 0
    while index < len(payload):
        if payload[index] in (9, 10, 13, 32):
            index += 1
            continue
        if payload[index] == ord("("):
            index = _skip_ascii(payload, index)
            continue
        if payload[index] == 0x10:
            count = payload[index + 1]
            index += 2
            deltas = struct.unpack_from("<" + "h" * (count * 2), payload, index)
            index += count * 4
            x, y = cursor
            points: Polyline = []
            for step in range(0, len(deltas), 2):
                x += deltas[step]
                y += deltas[step + 1]
                points.append((x, y))
            cursor = (x, y)
            if len(points) >= 2:
                polylines.append(points)
            continue
        raise ValueError(f"unexpected W2D opcode at {index}")
    return polylines


def _skip_ascii(payload: bytes, index: int) -> int:
    index += 1
    depth = 1
    quote: int | None = None
    while index < len(payload) and depth:
        char = payload[index]
        if quote is not None:
            if char == quote:
                quote = None
            index += 1
            continue
        if char in (ord("'"), ord('"')):
            quote = char
            index += 1
            continue
        if char == ord("("):
            depth += 1
        elif char == ord(")"):
            depth -= 1
        index += 1
    return index


def _package(stream: bytes, width: int, height: int, layer: str, source_name: str) -> bytes:
    graphic = f"{_SECTION}\\sheet.w2d"
    descriptor_name = f"{_SECTION}\\descriptor.xml"
    inches_w = max(width, 1) / 72
    inches_h = max(height, 1) / 72
    safe_name = escape(source_name)
    safe_layer = escape(layer)
    manifest = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<dwf:Manifest xmlns:dwf="DWF-Manifest:6.0" version="6.0">'
        "<dwf:Interfaces>"
        '<dwf:Interface objectId="strata-eplot" name="ePlot" href="http://www.autodesk.com/viewers"/>'
        "</dwf:Interfaces>"
        "<dwf:Properties>"
        '<dwf:Property name="SourceProductVendor" value="Strata"/>'
        '<dwf:Property name="SourceProductName" value="Strata"/>'
        '<dwf:Property name="SourceProductVersion" value="1"/>'
        "</dwf:Properties>"
        "<dwf:Sections>"
        f'<dwf:Section type="com.autodesk.dwf.ePlot" name="{_SECTION}" title="{safe_layer}">'
        f'<dwf:Source provider="Strata" dwf:href="{safe_name}"/>'
        "<dwf:Toc>"
        f'<dwf:Resource dwf:role="2d streaming graphics" dwf:mime="application/x-w2d" dwf:href="{graphic}"/>'
        f'<dwf:Resource dwf:role="descriptor" dwf:mime="text/xml" dwf:href="{descriptor_name}"/>'
        "</dwf:Toc></dwf:Section></dwf:Sections></dwf:Manifest>"
    )
    transform = "0.013888888888888888 0 0 0 0 0.013888888888888888 0 0 0 0 1 0 0 0 0 1"
    descriptor = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<ePlot:Page xmlns:ePlot="DWF-ePlot:1.2" version="1.2" plotOrder="1" '
        f'name="{safe_layer}" color="255 255 255">'
        "<ePlot:Properties>"
        f'<ePlot:Property name="File Name" value="{safe_name}"/>'
        '<ePlot:Property name="Creator" value="Strata"/>'
        "</ePlot:Properties>"
        f'<ePlot:Paper show="true" units="in" width="{inches_w}" height="{inches_h}" color="255 255 255"/>'
        "<ePlot:Resources>"
        '<ePlot:GraphicResource role="2d streaming graphics" mime="application/x-w2d" '
        f'href="{graphic}" title="sheet.w2d" transform="{transform}"/>'
        f'<ePlot:Resource role="descriptor" mime="text/xml" href="{descriptor_name}" title="descriptor.xml"/>'
        "</ePlot:Resources></ePlot:Page>"
    )
    blob = io.BytesIO()
    with zipfile.ZipFile(blob, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.xml", manifest)
        archive.writestr(descriptor_name, descriptor)
        archive.writestr(graphic, stream)
    return _PREFIX + blob.getvalue()
