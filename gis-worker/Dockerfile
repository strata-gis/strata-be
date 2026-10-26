FROM qgis/qgis:3.44.15-trixie

ENV PYTHONUNBUFFERED=1 \
    QT_QPA_PLATFORM=offscreen \
    STRATA_WORKER_PORT=8080

WORKDIR /worker
COPY worker.py /worker/worker.py

RUN useradd --create-home --uid 10001 strata-worker \
    && mkdir -p /scratch /artifacts \
    && chown -R strata-worker:strata-worker /worker /scratch /artifacts

USER 10001:10001
VOLUME ["/artifacts"]
EXPOSE 8080
ENTRYPOINT ["python3", "/worker/worker.py"]
