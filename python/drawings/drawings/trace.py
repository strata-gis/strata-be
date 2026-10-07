"""Raster deskew, hatch suppression and centerline tracing."""

from __future__ import annotations

import cv2
import numpy as np

Point = tuple[float, float]
Polyline = list[Point]

MAX_TRACE_EDGE = 2400
MAX_POLYLINES = 4000


def prepare_ink(color: np.ndarray) -> np.ndarray:
    """Return a white-background gray page, deskewed, longest edge capped."""
    gray = cv2.cvtColor(color, cv2.COLOR_RGB2GRAY) if color.ndim == 3 else color
    gray = _downscale(gray, MAX_TRACE_EDGE)
    return _deskew(gray)


def trace_lines(gray: np.ndarray) -> list[Polyline]:
    """Trace wall-like strokes. Thin hatching is opened away before thinning."""
    _threshold, ink = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    kill = max(3, min(gray.shape[:2]) // 180)
    if kill % 2 == 0:
        kill += 1
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (kill, kill))
    ink = cv2.morphologyEx(ink, cv2.MORPH_OPEN, kernel)
    ink = _drop_specks(ink)
    skeleton = _skeletonize(ink)
    epsilon = max(1.5, 0.004 * max(gray.shape[:2]))
    lines = _contours_to_polylines(skeleton, epsilon)
    shortest = 0.03 * min(gray.shape[:2])
    lines = [line for line in lines if _length(line) >= shortest]
    if len(lines) > MAX_POLYLINES:
        lines = lines[:MAX_POLYLINES]
    return lines


def _length(line: Polyline) -> float:
    total = 0.0
    for start, end in zip(line, line[1:], strict=False):
        total += ((end[0] - start[0]) ** 2 + (end[1] - start[1]) ** 2) ** 0.5
    return total


def render_trace(gray_shape: tuple[int, int], lines: list[Polyline]) -> np.ndarray:
    canvas = np.full((gray_shape[0], gray_shape[1], 3), 255, np.uint8)
    for line in lines:
        pts = np.array([[int(round(x)), int(round(y))] for x, y in line], np.int32)
        if len(pts) >= 2:
            cv2.polylines(canvas, [pts], False, (0, 0, 0), 2, cv2.LINE_AA)
    return canvas


def _downscale(gray: np.ndarray, longest: int) -> np.ndarray:
    height, width = gray.shape[:2]
    edge = max(height, width)
    if edge <= longest:
        return gray
    scale = longest / edge
    return cv2.resize(gray, (max(1, int(width * scale)), max(1, int(height * scale))), interpolation=cv2.INTER_AREA)


def _deskew(gray: np.ndarray) -> np.ndarray:
    _threshold, ink = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    coords = np.column_stack(np.where(ink > 0))
    if len(coords) < 80:
        return gray
    angle = cv2.minAreaRect(coords)[-1]
    if angle < -45:
        angle = -(90 + angle)
    else:
        angle = -angle
    if abs(angle) < 0.4 or abs(angle) > 20:
        return gray
    height, width = gray.shape[:2]
    matrix = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1.0)
    return cv2.warpAffine(gray, matrix, (width, height), flags=cv2.INTER_LINEAR, borderValue=255)


def _drop_specks(ink: np.ndarray) -> np.ndarray:
    count, labels, stats, _centroids = cv2.connectedComponentsWithStats(ink, connectivity=8)
    kept = np.zeros_like(ink)
    for index in range(1, count):
        area = int(stats[index, cv2.CC_STAT_AREA])
        if area < 16:
            continue
        kept[labels == index] = 255
    return kept


def _skeletonize(ink: np.ndarray) -> np.ndarray:
    image = ink.copy()
    skeleton = np.zeros(image.shape, np.uint8)
    element = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
    guard = 0
    limit = max(image.shape) * 2
    while cv2.countNonZero(image) > 0 and guard < limit:
        eroded = cv2.erode(image, element)
        opened = cv2.dilate(eroded, element)
        skeleton = cv2.bitwise_or(skeleton, cv2.subtract(image, opened))
        image = eroded
        guard += 1
    return skeleton


def _contours_to_polylines(skeleton: np.ndarray, epsilon: float) -> list[Polyline]:
    contours, _hierarchy = cv2.findContours(skeleton, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    lines: list[Polyline] = []
    for contour in contours:
        if len(contour) < 8:
            continue
        approx = cv2.approxPolyDP(contour, epsilon, False)
        points = [(float(point[0][0]), float(point[0][1])) for point in approx]
        if len(points) >= 2:
            lines.append(points)
    return lines
