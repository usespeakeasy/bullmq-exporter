#!/usr/bin/env bash
# Runs the exporter against a throwaway local Redis and prints a report of what it served:
# gauges, the login and both boards, a retry from the admin board, duration metrics, request logs.
# Diff the report from main against the branch's.
#
# usage: scripts/probe.sh [image] [writer]
#   image   run this image (host network) instead of `node dist/server.js` (run `npm run build` first)
#   writer  directory whose node_modules/bullmq writes the jobs, e.g. a speak-api checkout;
#           defaults to this checkout
# Needs redis-server, redis-cli and curl. Redis listens on 127.0.0.1 only, both services take free
# ports, and every password is random, so nothing already running is touched.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(dirname "$here")
image=${1:-}; writer=$(cd "${2:-$repo}" && pwd)
work=$(mktemp -d); jar_user=$work/user.jar; jar_admin=$work/admin.jar
free_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
secret() { node -e 'console.log(require("crypto").randomBytes(18).toString("base64url"))'; }
redis_port=$(free_port); http_port=$(free_port)
PROBE_REDIS_PORT=$redis_port; PROBE_REDIS_PASSWORD=$(secret); REDISCLI_AUTH=$PROBE_REDIS_PASSWORD
export PROBE_REDIS_PORT PROBE_REDIS_PASSWORD REDISCLI_AUTH  # probe-jobs.js and redis-cli read these
user_pw=$(secret); admin_pw=$(secret)
base=http://127.0.0.1:$http_port

# The exporter reads ./configs/config-$NODE_ENV.json, so it runs from $work with its own config.
mkdir "$work/configs"
cat >"$work/configs/config-probe.json" <<JSON
{
  "redis": { "host": "127.0.0.1:$redis_port/", "username": "default", "password": "$PROBE_REDIS_PASSWORD", "ssl": false, "database": 0 },
  "cookieSecret": "$(secret)",
  "cookieMaxAge": "1h",
  "users": [
    { "username": "admin", "password": "$admin_pw", "role": "admin" },
    { "username": "user", "password": "$user_pw", "role": "user" }
  ]
}
JSON

cleanup() {
  [ -n "${exp_pid:-}" ] && kill "$exp_pid" 2>/dev/null || true
  [ -n "${cid:-}" ] && docker rm -f "$cid" >/dev/null 2>&1 || true
  [ -n "${redis_pid:-}" ] && kill "$redis_pid" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
redis-server --bind 127.0.0.1 --port "$redis_port" --requirepass "$PROBE_REDIS_PASSWORD" --save '' \
  --appendonly no --dir "$work" >"$work/redis.log" 2>&1 & redis_pid=$!
# Only this Redis knows the random password, so a PONG means it's ours.
for _ in $(seq 50); do
  kill -0 "$redis_pid" 2>/dev/null || { cat "$work/redis.log" >&2; echo "redis-server exited" >&2; exit 1; }
  [ "$(redis-cli -p "$redis_port" ping 2>/dev/null)" = PONG ] && break
  sleep 0.1
done
[ "$(redis-cli -p "$redis_port" ping 2>/dev/null)" = PONG ] || { echo "redis-server did not start" >&2; exit 1; }

node "$here/probe-jobs.js" seed "$writer"

if [ -n "$image" ]; then
  cid=$(docker run -d --network host -e NODE_ENV=probe -e HTTP_PORT="$http_port" \
    -v "$work/configs/config-probe.json:/app/configs/config-probe.json:ro" "$image")
else
  # REDIS_* in the environment would override the config (src/config.ts), so drop them.
  (cd "$work" && exec env -u REDIS_HOST -u REDIS_USERNAME -u REDIS_PASSWORD -u REDIS_SSL \
    -u REDIS_DATABASE NODE_ENV=probe HTTP_PORT="$http_port" node "$repo/dist/server.js" \
    >"$work/exporter.log" 2>&1) &
  exp_pid=$!
fi
for _ in $(seq 100); do curl -fsS "$base/health" >/dev/null 2>&1 && break; sleep 0.2; done
sleep 3  # first gauge refresh

code() { curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$@" | sed "s#$base##"; }
counts() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);
  for(const q of j.queues)console.log(q.name,q.readOnlyMode?"readOnly":"admin",JSON.stringify(q.counts))})'; }

echo "health: $(curl -fsS "$base/health")"
echo "metrics:"
curl -fsS "$base/prometheus/metrics" | grep -E '^bullmq_(completed|failed|delayed|waiting|active)\{' | sort
echo "metric types:"
curl -fsS "$base/prometheus/metrics" | grep '^# TYPE' | sort
echo "board api before login: $(code "$base/bullmq/ui/api/queues")"
echo "bad password: $(code -X POST -d username=user -d password=wrong "$base/bullmq/ui/login")"
echo "user login: $(code -c "$jar_user" -X POST -d username=user -d password="$user_pw" "$base/bullmq/ui/login")"
echo "user board page: $(code -b "$jar_user" "$base/bullmq/ui/")"
echo "user queues:"; curl -fsS -b "$jar_user" "$base/bullmq/ui/api/queues" | counts
echo "user admin api: $(code -b "$jar_user" "$base/bullmq/ui/admin/api/queues")"
echo "user retry (read-only board): $(code -b "$jar_user" -X PUT "$base/bullmq/ui/api/queues/probe/retry/failed")"
echo "admin login: $(code -c "$jar_admin" -X POST -d username=admin -d password="$admin_pw" "$base/bullmq/ui/login")"
echo "admin retry: $(code -b "$jar_admin" -X PUT "$base/bullmq/ui/admin/api/queues/probe/retry/failed")"
echo "admin queues after retry:"; curl -fsS -b "$jar_admin" "$base/bullmq/ui/admin/api/queues" | counts
node "$here/probe-jobs.js" drain "$writer"
sleep 3  # the exporter refreshes its gauges every 2 seconds
echo "metrics after retry and drain:"
curl -fsS "$base/prometheus/metrics" | grep -E '^bullmq_(completed|failed|delayed|waiting|active)\{|^bullmq_[a-z_]+_duration_count' | sort
# Last: each call registers a second set of queue monitors, so later duration counts would double.
echo "discoverQueues: $(curl -fsS "$base/discoverQueues")"
[ -n "$image" ] && docker logs "$cid" >"$work/exporter.log" 2>&1
echo "log: $(grep -o 'Discovered [0-9]* queues' "$work/exporter.log" | sort | uniq -c | xargs)"
echo "log lines naming /health: $(grep -c '/health' "$work/exporter.log" || true)"
echo "log lines naming /prometheus/metrics: $(grep -c '/prometheus/metrics' "$work/exporter.log" || true)"
