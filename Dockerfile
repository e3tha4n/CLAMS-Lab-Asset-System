FROM python:3.14.10-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY index.html auth.html asset-records.html server.py schema.sql ./
COPY static/ ./static/

RUN groupadd --system --gid 10001 clams \
    && useradd --system --uid 10001 --gid clams --home-dir /nonexistent --shell /usr/sbin/nologin clams \
    && mkdir -p /app/data \
    && chown 10001:10001 /app/data

USER 10001:10001

EXPOSE 8080

CMD ["python", "server.py"]
