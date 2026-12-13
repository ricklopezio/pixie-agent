FROM node:24-bookworm-slim
COPY --from=ghcr.io/astral-sh/uv:0.9.7 /uv /usr/local/bin/uv
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates python3 && rm -rf /var/lib/apt/lists/*
ENV UV_PYTHON_INSTALL_DIR=/opt/python UV_PYTHON=3.12
RUN uv python install 3.12
WORKDIR /app
COPY . .
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLIC_KEY
ARG VITE_PIXIE_API_URL
RUN npm ci && npm run build && cd workers/jev && uv sync --frozen --no-dev
ENV NODE_ENV=production GATEWAY_HOST=0.0.0.0 GATEWAY_DATA_DIR=/var/data/pixie GATEWAY_ALLOW_LOOPBACK=0
CMD ["node", "scripts/start-runtime.mjs"]
