FROM node:24.11.1-alpine
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./backend/
RUN npm ci --omit=dev --prefix backend --no-audit --no-fund
COPY monitoring/exporter/collectors.js monitoring/exporter/server.js ./monitoring/exporter/
USER node
ENV MONITOR_EXPORTER_PORT=9469
CMD ["node", "monitoring/exporter/server.js"]
