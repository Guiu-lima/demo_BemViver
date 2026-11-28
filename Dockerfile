FROM node:22-alpine

ENV NODE_ENV=development \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_FILE=/data/db.json

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .
RUN chmod +x docker-entrypoint.sh && mkdir -p /data && chown -R node:node /data /app

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/saude || exit 1

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "servidor/server.js"]
