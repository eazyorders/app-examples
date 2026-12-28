# The product landing builder, the docs' example app. Build:
#   docker build -t landing-builder .
# Node 22 as the starter asks (package.json engines).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
# The sources; .dockerignore leaves out the tests, data and secrets.
COPY . .
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
# The server reads eo.app.json (scopes and paths) from its working folder,
# serves public/ next to dist/, and reads its sections' templates from
# sections/.
COPY eo.app.json ./
COPY public ./public
COPY sections ./sections
# The stores' tokens and settings: .data/ in the working folder.
RUN mkdir -p /app/.data && chown node:node /app/.data
USER node
VOLUME /app/.data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT}/" >/dev/null || exit 1
CMD ["node", "dist/main.js"]
