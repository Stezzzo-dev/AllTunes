# syntax=docker/dockerfile:1

# 1. Build the React/Vite website and PWA shell.
FROM node:22-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Optional at build time. Render passes service environment variables as
# Docker build args. When empty, Flask fills the URL placeholders per request
# from the SITE_URL environment variable or the incoming host name.
ARG SITE_URL=""
RUN npm run build

# 2. Serve the build, Flask API, and audio relay from one origin with Gunicorn.
FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    FRONTEND_DIST=/app/frontend/dist
WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt
COPY backend/ backend/
COPY --from=frontend-build /app/frontend/dist frontend/dist
WORKDIR /app/backend
EXPOSE 8000
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:${PORT} --worker-class gthread --workers 1 --threads 8 --timeout 120 --access-logfile - --error-logfile - app:app"]
