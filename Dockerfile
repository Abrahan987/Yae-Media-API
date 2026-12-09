FROM node:24-bookworm-slim
ARG YTDLP_VERSION=2026.11.23
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates ffmpeg fonts-liberation2 python3-venv tini \
 && python3 -m venv /opt/media \
 && /opt/media/bin/pip install --no-cache-dir "yt-dlp[default]==${YTDLP_VERSION}" \
 && rm -rf /var/lib/apt/lists/*
ENV PATH="/opt/media/bin:${PATH}" NODE_ENV=production PORT=10000
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node server.js media.js youtube-session.js social-download.js social-urls.js status.js savetube.js prexzy.js jere.js provider-routing.js catalog.js brat.js reactions.js reactions.json emoji-mix.js public-tools.js search-youtube.js nsfw.js nsfw-catalog.json ./
COPY --chown=node:node tracks/ ./tracks/
COPY --chown=node:node reaction-clips/ ./reaction-clips/
COPY --chown=node:node public/ ./public/
USER node
EXPOSE 10000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
