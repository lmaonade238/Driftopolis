# Driftropolis multiplayer server.
# In the portfolio stack the nginx proxy serves the static game files itself,
# so this image only needs server.js + its dependencies. The static handler
# inside server.js is a standalone-dev fallback only.
FROM node:22-alpine
WORKDIR /srv/app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
USER node
EXPOSE 8787
CMD ["node", "server.js"]