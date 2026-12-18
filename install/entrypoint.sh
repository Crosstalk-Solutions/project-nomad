#!/bin/sh

set -e

echo "Starting entrypoint script..."

# Ensure required storage directories exist (volume may be freshly mounted)
mkdir -p /app/storage/logs /app/storage/kb_uploads

# Wait for Redis to be reachable before booting anything that opens a BullMQ
# connection. `depends_on: condition: service_healthy` only gates a clean
# `up --recreate`; it is NOT re-checked on `docker compose restart` or a
# `restart: unless-stopped` bounce, so without this the app can race Docker's
# DNS (EAI_AGAIN) or dial a restarted Redis container's stale IP (ECONNREFUSED).
# This isn't load-bearing since legacy installs used a mounted entrypoint script
# that may override this script, but it's a cost-nothing check for newer installs.
# The real check is done by the application itself, but this provides a safety net.
REDIS_HOST="${REDIS_HOST:-redis}"
REDIS_PORT="${REDIS_PORT:-6379}"
echo "Waiting for Redis at ${REDIS_HOST}:${REDIS_PORT}..."
for i in $(seq 1 60); do
  if node -e "const net=require('net');const s=net.connect(Number(process.env.REDIS_PORT||6379),process.env.REDIS_HOST||'redis');let done=false;const finish=(code)=>{if(done)return;done=true;s.destroy();process.exit(code)};s.setTimeout(1000,()=>finish(1));s.on('connect',()=>finish(0));s.on('error',()=>finish(1));" 2>/dev/null; then
    echo "Redis is up and running!"
    break
  fi
  if [ "$i" -eq 60 ]; then
    echo "Timed out waiting for Redis at ${REDIS_HOST}:${REDIS_PORT}" >&2
    exit 1
  fi
  sleep 1
done

# Run AdonisJS migrations
echo "Running AdonisJS migrations..."
node ace migration:run --force

# Seed the database if needed
echo "Seeding the database..."
node ace db:seed

# Start the queue worker and the web app side by side, and supervise both (#1784).
#
# The worker runs every background job: downloads (ZIMs, maps, models, drug data)
# and Knowledge Base indexing. It used to be started with `&` and then left alone
# while the web app was exec'd as PID 1, so if the worker died (the OOM killer,
# a crash) the web app kept answering /api/health, Docker kept reporting the
# container healthy, and every job sat at "active" with nothing running it.
#
# Now this script stays as PID 1 and watches both processes. If either one
# exits, it stops the other and exits non-zero, and the compose file's
# `restart: unless-stopped` brings the whole container back, which is what a
# manual restart did for the reporter. On `docker stop` it passes SIGTERM to
# both, so the worker's graceful shutdown (commands/queue/work.ts) finally runs
# instead of the worker being killed outright.
#
# Plain POSIX sh on purpose: `wait -n` would need bash, and installs that mount a
# legacy entrypoint never run this file anyway.
echo "Starting background workers for all queues..."
node ace queue:work --all &
WORKER_PID=$!

echo "Starting AdonisJS application..."
node bin/server.js &
SERVER_PID=$!

set +e
STOPPING=0
# `kill -0` is no use here: a child that has died stays a zombie until this
# shell reaps it, and kill -0 still succeeds on a zombie. Read its state instead.
is_running() {
  [ -r "/proc/$1/status" ] && ! grep -q '^State:[[:space:]]*Z' "/proc/$1/status"
}

# SIGTERM both, then SIGKILL whatever is still up after 8 seconds. The web app's
# graceful shutdown does not always finish; Docker's own stop gives up after 10.
stop_both() {
  kill -TERM "$SERVER_PID" "$WORKER_PID" 2>/dev/null
  i=0
  while [ "$i" -lt 8 ] && { is_running "$SERVER_PID" || is_running "$WORKER_PID"; }; do
    sleep 1
    i=$((i + 1))
  done
  for pid in "$SERVER_PID" "$WORKER_PID"; do
    is_running "$pid" && kill -KILL "$pid" 2>/dev/null
  done
  wait "$SERVER_PID" 2>/dev/null
  wait "$WORKER_PID" 2>/dev/null
}

forward_stop() {
  STOPPING=1
}
trap forward_stop TERM INT

while [ "$STOPPING" -eq 0 ]; do
  if ! is_running "$WORKER_PID"; then
    wait "$WORKER_PID"
    echo "Queue worker exited (code $?). Stopping the app so the container restarts." >&2
    break
  fi
  if ! is_running "$SERVER_PID"; then
    wait "$SERVER_PID"
    echo "AdonisJS application exited (code $?). Stopping the worker so the container restarts." >&2
    break
  fi
  # Backgrounded so a SIGTERM is handled at once rather than after the sleep.
  sleep 5 &
  wait $!
done

if [ "$STOPPING" -eq 1 ]; then
  echo "Stop requested. Shutting down the app and the worker..."
  stop_both
  exit 0
fi

stop_both
exit 1
