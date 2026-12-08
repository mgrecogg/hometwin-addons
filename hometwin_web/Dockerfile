# Multi-architettura (amd64, arm64, arm/v7): il server usa solo la libreria
# standard di Python, quindi basta l'immagine ufficiale, niente pip.
FROM python:3.12-alpine

WORKDIR /app
COPY server.py /app/server.py
COPY static /app/static

ENV HOMETWIN_WEB_DATA=/data \
    HOMETWIN_WEB_OPTIONS=/data/options.json \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

LABEL io.hass.type="addon" io.hass.name="HomeTwin Web"

CMD ["python3", "-u", "/app/server.py"]
