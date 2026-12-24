# Node 24 : version LTS maintenue jusqu'en avril 2028.
FROM node:24-alpine
# Nom gardé par les anciennes versions de l'image après une reconstruction (page Nettoyage : « ancienne version de dockage »).
LABEL org.opencontainers.image.title="dockage"
# Derniers correctifs de sécurité d'Alpine, même s'ils sont plus récents que l'image node:24-alpine.
# su-exec : lâcher les droits root au démarrage ; tzdata : heure locale (TZ) pour les mises à jour de la nuit.
# docker-cli-compose : binaire standalone Compose v2 (/usr/libexec/docker/cli-plugins/docker-compose), sans docker-cli ni shell.
RUN apk upgrade --no-cache && apk add --no-cache su-exec tzdata docker-cli-compose
WORKDIR /app
COPY package.json package-lock.json ./
ENV NODE_ENV=production
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
COPY server.js ./
COPY src ./src
COPY public ./public
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 755 /usr/local/bin/entrypoint.sh && mkdir data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["entrypoint.sh"]
CMD ["node","server.js"]
