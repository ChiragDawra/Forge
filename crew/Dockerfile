# Forge Crew relay: a small WebSocket router that also serves the phone page. It never sees passcodes, keys or task contents.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY vite.web.config.ts LICENSE THIRD-PARTY-NOTICES.txt ./
RUN npx tsc -p tsconfig.json && npm run build:web

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
COPY --from=build /app/out/web ./out/web
COPY LICENSE THIRD-PARTY-NOTICES.txt ./
USER node
EXPOSE 7420
CMD ["node", "dist/cli.js", "relay"]
