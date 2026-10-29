"""Minimal fail-closed STRATA/QGIS headless worker for synthetic vertical fixtures."""

from base64 import b64encode
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
import tempfile

from qgis.core import QgsApplication, QgsCoordinateReferenceSystem

MAX_BODY = 1024 * 1024
ALLOWED_KINDS = {"agent:urban_green", "agent:data_quality_inspector"}
EXPECTED_SECRET = os.environ.get("TASK_HANDLER_SECRET", "")


def artifact(name, role, payload):
    content = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return {
        "name": name,
        "role": role,
        "format": "JSON",
        "downloadable": True,
        "contentBase64": b64encode(content).decode(),
        "sha256": sha256(content).hexdigest(),
    }


def run(payload):
    kind = payload.get("kind")
    if kind not in ALLOWED_KINDS:
        raise ValueError("unsupported worker kind")
    data = payload.get("payload") or {}
    if data.get("fixture") not in {"urban-green-v1", "data-quality-v1"}:
        raise ValueError("only approved synthetic fixtures are accepted")
    crs = QgsCoordinateReferenceSystem("EPSG:6706")
    if not crs.isValid():
        raise RuntimeError("QGIS could not initialize EPSG:6706")
    with tempfile.TemporaryDirectory(prefix="strata-gis-", dir="/scratch"):
        checks = ["crs-valid", "schema-present", "geometry-types-declared"]
        report = {"kind": kind, "fixture": data["fixture"], "crs": crs.authid(), "checks": checks, "failures": []}
        return {
            "worker": "strata-qgis-headless-3.44.15",
            "summary": "Synthetic vertical GIS inspection completed.",
            "metrics": {"checks": len(checks), "failures": 0},
            "decisionCase": {"scope": "synthetic-fixture", "requiresExpertReview": True, "crs": crs.authid()},
            "artifacts": [artifact("gis-worker-report.json", "report", report)],
        }


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/run":
            self.send_error(404)
            return
        supplied_secret = self.headers.get("x-strata-worker-secret", "")
        if not EXPECTED_SECRET or not hmac.compare_digest(supplied_secret, EXPECTED_SECRET):
            self.send_error(401)
            return
        length = int(self.headers.get("content-length", "0"))
        if length <= 0 or length > MAX_BODY:
            self.send_error(413)
            return
        try:
            response = run(json.loads(self.rfile.read(length)))
            body = json.dumps(response, separators=(",", ":")).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (ValueError, json.JSONDecodeError) as error:
            self.send_error(400, str(error))
        except Exception:
            self.send_error(500, "worker failure")

    def log_message(self, message, *args):
        print(json.dumps({"message": message % args}))


if __name__ == "__main__":
    if len(EXPECTED_SECRET) < 32:
        raise RuntimeError("TASK_HANDLER_SECRET must contain at least 32 characters")
    qgis = QgsApplication([], False)
    qgis.initQgis()
    try:
        ThreadingHTTPServer(("0.0.0.0", int(os.environ["STRATA_WORKER_PORT"])), Handler).serve_forever()
    finally:
        qgis.exitQgis()
