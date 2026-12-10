FROM node:24.23.0-alpine3.24 AS base
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.json app.ts ./
COPY bridge bridge
COPY listeners listeners
RUN pnpm build

FROM base AS deps
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:24.23.0-alpine3.24
ENV NODE_ENV=production STATE_DIRECTORY=/var/lib/slackjaw
WORKDIR /app
COPY package.json ./
COPY --from=deps /app/node_modules node_modules
COPY --from=build /app/dist dist
RUN mkdir /var/lib/slackjaw && chown node:node /var/lib/slackjaw
USER node
ENTRYPOINT ["node", "dist/app.js"]
