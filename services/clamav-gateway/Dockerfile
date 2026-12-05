FROM node:22-alpine
WORKDIR /app
COPY server.mjs ./server.mjs
ENV NODE_ENV=production PORT=8080 CLAMD_HOST=clamav CLAMD_PORT=3310
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
