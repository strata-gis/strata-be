from __future__ import annotations

import json
import sys

from .pipeline import run_pipeline


def main() -> int:
    job = json.load(sys.stdin)
    json.dump(run_pipeline(job), sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
