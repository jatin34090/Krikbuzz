#!/usr/bin/env bash
# Runs on the server, sent over SSH by .github/workflows/deploy.yml.
# The workflow's log is public, so this prints no address, setting or name of anything else on the server.
set -euo pipefail

app="$HOME/krikbuzz"
fail() { echo "PROBLEM: $1"; exit 1; }
value() { sed -n "s/^$1=//p" "$app/.env" | tail -1 | tr -d '\r'; }
start() { (cd "$app" && docker compose up -d --wait --wait-timeout 120 --quiet-pull); }

check() {
  [ "$(uname -m)" = x86_64 ] || fail "the image is built for x86_64, and this server is something else"
  docker info > /dev/null 2>&1 || fail "Docker is missing, or this user may not run it. For the second: sudo usermod -aG docker \$USER, then log in again"
  docker compose version > /dev/null 2>&1 || fail "the Docker Compose plugin is missing"
  [ -f "$app/.env" ] || fail "~/krikbuzz/.env does not exist yet. Create it from deploy/.env.example"
  [ "$(stat -c %a "$app/.env")" = 600 ] || fail "~/krikbuzz/.env can be read by others. Run: chmod 600 ~/krikbuzz/.env"
  for name in POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD JWT_SECRET SEED_FAN_PASSWORD SEED_ADMIN_PASSWORD; do
    [ -n "$(value $name)" ] || fail "$name is empty in ~/krikbuzz/.env"
  done
  [ "$(value JWT_SECRET | wc -c)" -gt 32 ] || fail "JWT_SECRET must be at least 32 characters"
  [ -n "$(value GROQ_API_KEY)$(value GEMINI_API_KEY)" ] || echo "Note: no AI key is set, so the AI features will use their fallbacks"
  local port; port="$(value APP_PORT)"; port="${port:-4000}"
  if (ss -ltn 2> /dev/null || true) | grep -qE ":$port " && ! docker ps --format '{{.Names}}' | grep -q '^krikbuzz-app-'; then
    fail "port $port is used by something else. Set APP_PORT to a free port in ~/krikbuzz/.env and in nginx"
  fi
  echo "The server is ready"
}

# Expects the new image as krikbuzz-app:new and the new compose file as docker-compose.yml.new.
deploy() {
  check
  local had_previous=""
  if docker image inspect krikbuzz-app:latest > /dev/null 2>&1 && [ -f "$app/docker-compose.yml" ]; then
    had_previous=yes
    docker tag krikbuzz-app:latest krikbuzz-app:previous
    cp "$app/docker-compose.yml" "$app/docker-compose.yml.previous"
  fi
  docker tag krikbuzz-app:new krikbuzz-app:latest
  docker rmi krikbuzz-app:new > /dev/null
  mv "$app/docker-compose.yml.new" "$app/docker-compose.yml"
  if ! start; then
    [ -n "$had_previous" ] || fail "it did not start. On the server, run: docker logs krikbuzz-app-1"
    echo "The new version did not start. Going back to the previous one"
    docker tag krikbuzz-app:previous krikbuzz-app:latest
    mv "$app/docker-compose.yml.previous" "$app/docker-compose.yml"
    start || fail "the previous version did not start either. On the server, run: docker logs krikbuzz-app-1"
    fail "the new version was not deployed. The previous one is running"
  fi
  rm -f "$app/docker-compose.yml.previous"
  # Only this app's old images: nothing else on the server is touched.
  docker image prune -f --filter label=app=krikbuzz > /dev/null
  echo "Deployed"
}

"$1"
