# The cloud. Build it from the root of the repository: docker build -f cloud/Dockerfile .
FROM node:24-alpine AS build
RUN npm install --global pnpm@12.21.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY cloud/package.json cloud/
COPY site/package.json site/
RUN pnpm install --frozen-lockfile --filter '!wrongturn-site'
COPY . .
RUN pnpm build && pnpm --filter wrongturn-cloud build
RUN pnpm --filter wrongturn-cloud deploy --legacy --prod /app

FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build /app .
USER node
CMD ["node", "dist/main.js"]
