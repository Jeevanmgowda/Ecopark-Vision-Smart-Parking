FROM node:24-bookworm-slim AS ui
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.13-slim-bookworm AS media
WORKDIR /app
COPY deploy/media.py deploy/pklot.sha256 ./
RUN python media.py photos
COPY uploads/ uploads/
COPY models/ models/
RUN python media.py models

FROM python:3.13-slim-bookworm
WORKDIR /app
ENV ECOPARK_RUNTIME_DIR=/tmp/eco ECOPARK_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
COPY requirements.txt ./
COPY backend/requirements.txt backend/requirements.txt
RUN sed -i 's/^opencv-python>/opencv-python-headless>/' requirements.txt && pip install --no-cache-dir --no-compile -r requirements.txt -r backend/requirements.txt
COPY --from=ui /usr/local/bin/node /usr/local/bin/node
COPY --from=ui /build/frontend/dist frontend/dist/
COPY frontend/src/parking/ frontend/src/parking/
COPY backend/*.py backend/
COPY ecopark/*.py ecopark/
COPY config/lot.json config/
COPY config/layouts/ config/layouts/
COPY --from=media /app/models models/
COPY --from=media /app/uploads uploads/
COPY --from=media /app/data data/
RUN test -s "$ECOPARK_CA_BUNDLE" && node --version && python -c "import backend.local; from ecopark.ai_model import OccupancyForecaster, SlotClassifiers; assert OccupancyForecaster().models and set(SlotClassifiers('models/camera_real').available) == {'hog_svm', 'cnn'}"
EXPOSE 80
CMD ["python","-m","backend.container"]
