"""HTTP entry for the separate conversion container.

POST /convert with the raw PDF body and header x-strata-task-secret.
The response is one JSON header line followed by the DXF bytes, the page PNG,
the drawing PNG, and the DWF bytes, in that order. Lengths are in the header.
"""

from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from drawings.convert import ConversionError, convert_pdf

MAX_BYTES = 50 * 1024 * 1024


def encode_bundle(pdf: bytes) -> bytes:
    result = convert_pdf(pdf)
    parts = [result.dxf, result.page_png, result.drawing_png, result.dwf]
    header = {
        "kind": result.kind,
        "pages": result.pages,
        "entityCount": result.entity_count,
        "downloadFormat": "dwf",
        "lengths": [len(part) for part in parts],
    }
    return json.dumps(header).encode("utf-8") + b"\n" + b"".join(parts)


class ConvertHandler(BaseHTTPRequestHandler):
    server_version = "strata-drawings/0.1"

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/health":
            self.send_error(404)
            return
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/convert":
            self.send_error(404)
            return
        expected = os.environ.get("TASK_HANDLER_SECRET", "")
        if not expected or self.headers.get("x-strata-task-secret") != expected:
            self.send_error(401)
            return
        length = int(self.headers.get("content-length", "0"))
        if length <= 0 or length > MAX_BYTES:
            self._json(413, {"error": "pdf_too_large", "message": "PDF exceeds 50 MB"})
            return
        pdf = self.rfile.read(length)
        try:
            payload = encode_bundle(pdf)
        except ConversionError as error:
            self._json(422, {"error": error.code, "message": str(error)})
            return
        self.send_response(200)
        self.send_header("content-type", "application/vnd.strata.drawing-bundle")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _json(self, status: int, body: dict[str, str]) -> None:
        encoded = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, fmt: str, *args: object) -> None:
        return


def main() -> None:
    port = int(os.environ.get("PORT", "8080"))
    ThreadingHTTPServer(("0.0.0.0", port), ConvertHandler).serve_forever()


if __name__ == "__main__":
    main()
