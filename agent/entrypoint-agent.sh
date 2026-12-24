#!/bin/sh
# Démarre en root uniquement pour :
#  - donner /app/data à PUID:PGID (0700) ;
#  - lire le groupe propriétaire de la prise Docker (/var/run/docker.sock).
# Puis l'agent tourne sous PUID avec ce groupe, sans privilèges root.
set -e
PUID=${PUID:-1000}
PGID=${PGID:-1000}
SOCK=${DOCKER_SOCKET:-/var/run/docker.sock}

case "$PUID" in ''|*[!0-9]*) echo "PUID invalide" >&2; exit 1 ;; esac
case "$PGID" in ''|*[!0-9]*) echo "PGID invalide" >&2; exit 1 ;; esac

if [ "$(id -u)" = 0 ]; then
  if [ -L /app/data ]; then echo "ERREUR : /app/data ne doit pas être un lien symbolique." >&2; exit 1; fi
  mkdir -p /app/data
  if [ "$(stat -c %u:%g /app/data)" != "$PUID:$PGID" ]; then
    chown -Rh "$PUID:$PGID" /app/data
  fi
  chmod 700 /app/data
  if [ -S "$SOCK" ]; then
    GID=$(stat -c %g "$SOCK")
  else
    echo "ATTENTION : $SOCK absent. Ajoutez - /var/run/docker.sock:/var/run/docker.sock dans les volumes." >&2
    GID=$PGID
  fi
  exec su-exec "$PUID:$GID" node /app/agent/agent.js
fi

exec node /app/agent/agent.js
