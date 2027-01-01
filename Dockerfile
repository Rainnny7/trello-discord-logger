FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production DATABASE_PATH=/app/data/bot.db
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Created up front so the named volume inherits an owner the unprivileged user can write as.
RUN mkdir data && chown node:node data
USER node
VOLUME /app/data
CMD ["node", "dist/index.js"]
