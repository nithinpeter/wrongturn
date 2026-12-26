# The self-hosted server. Build it from the root of the repository:
#   docker build -f packages/server/Dockerfile -t wrongturn-server .
FROM node:24-alpine AS build
RUN npm install --global pnpm@12.21.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
RUN pnpm install --frozen-lockfile --filter wrongturn --filter wrongturn-server
COPY packages/core packages/core
COPY packages/server packages/server
RUN pnpm --filter wrongturn build && pnpm --filter wrongturn-server build
RUN pnpm --filter wrongturn-server deploy --legacy --prod /app

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app .
USER node
EXPOSE 4747
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4747)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
