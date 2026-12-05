#!/usr/bin/env bash
# Build the site and deploy the web OJS to the server. Run from the repository root:
#   bash web-ojs/deploy/deploy.sh
# Override the target with OJS_HOST and OJS_KEY. Data in /opt/fll-ojs/data is never touched.
set -euo pipefail
# The IP, not the name: on the home LAN, OPNsense resolves *.pelorus.org to itself.
HOST="${OJS_HOST:-root@5.222.56.24}"
KEY="${OJS_KEY:-$HOME/.ssh/hetzner-ojs}"
DEST=/opt/fll-ojs

python scripts/build_web_ojs.py 2>/dev/null || .venv/Scripts/python.exe scripts/build_web_ojs.py

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/server" "$stage/site"
cp web-ojs/deploy/compose.yaml web-ojs/deploy/Caddyfile "$stage/"
cp web-ojs/server/app.py web-ojs/server/manage.py web-ojs/server/requirements.txt web-ojs/server/Dockerfile "$stage/server/"
cp -r web-ojs/dist/. "$stage/site/"

tar -C "$stage" -czf - . | ssh -i "$KEY" "$HOST" "set -e
  mkdir -p $DEST/data && chown 10001:10001 $DEST/data && chmod 700 $DEST/data
  # Empty site/ in place: Caddy bind-mounts it, and a replaced directory leaves Caddy serving the deleted one (404s).
  mkdir -p $DEST/site && find $DEST/site -mindepth 1 -delete
  rm -rf $DEST/server
  tar --no-same-owner -C $DEST -xzf -
  cd $DEST && docker compose up -d --build --remove-orphans
  docker image prune -f >/dev/null
  docker compose ps"
