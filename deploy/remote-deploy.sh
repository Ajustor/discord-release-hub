#!/usr/bin/env bash
# Exécuté sur le Pi par la CI : `ssh pi bash -s -- <DEPLOY_PATH> <IMAGE_TAG> <GHCR_USER>`.
# GHCR_TOKEN est défini par une ligne préfixée au script, transmise sur stdin :
# il n'apparaît jamais dans les arguments d'un processus.
set -euo pipefail
DEPLOY_PATH=$1 IMAGE_TAG=$2 GHCR_USER=$3
: "${GHCR_TOKEN:?GHCR_TOKEN manquant}"

cd "$DEPLOY_PATH"
test -f .env || { echo "❌ $DEPLOY_PATH/.env absent (voir deploy/.env.example)"; exit 1; }

# Les identifiants GHCR ne survivent pas au déploiement, même en cas d'échec.
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin
unset GHCR_TOKEN

# Le tag du commit est épinglé dans .env : un redémarrage du Pi relance la même version.
if grep -q '^IMAGE_TAG=' .env; then sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$IMAGE_TAG/" .env; else echo "IMAGE_TAG=$IMAGE_TAG" >> .env; fi
docker compose pull api web
docker compose up -d --remove-orphans

PORT=$(grep -E '^WEB_PORT=' .env | cut -d= -f2 || true)
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT:-8080}/health"; then
    echo; echo "✅ /health OK ($IMAGE_TAG)"
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 4
done
echo "❌ /health ne répond pas 200 après 2 minutes"
docker compose ps
docker compose logs --tail=80 api web
exit 1
