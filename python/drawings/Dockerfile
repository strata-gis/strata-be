# Separate conversion image. strata-be calls POST /convert with the PDF body
# and header x-strata-task-secret. The downloadable sheet is DWF, written in
# process from the traced polylines. DXF stays in the bundle as linework.
FROM python:3.12-slim

WORKDIR /opt/drawings
COPY pyproject.toml ./
COPY drawings ./drawings
RUN pip install --no-cache-dir ".[convert]"

ENV PORT=8080
EXPOSE 8080
CMD ["python", "-m", "drawings.server"]
