#!/usr/bin/env bash
# The end-to-end check: a fresh Redis, the exporter image built from this checkout, and a writer
# with speak-api's bullmq version, all on an internal Docker network (docker-compose.yml). The
# report must match expected.txt.
# usage: e2e/run.sh [--no-build] [--update]
#   --no-build  use the images already tagged bullmq-exporter:e2e and bullmq-exporter-e2e-writer:e2e
#   --update    write the report to expected.txt instead of comparing
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
build=1
update=0
for arg in "$@"; do
  case $arg in
    --no-build) build=0 ;;
    --update) update=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

project="bullmq-exporter-e2e-$$"
compose() { docker compose -f "$here/docker-compose.yml" -p "$project" "$@"; }
report=$(mktemp)
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- report so far" >&2
    cat "$report" >&2 || true
    echo "--- exporter log" >&2
    compose logs --no-color exporter >&2 || true
  fi
  compose --profile writer down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -f "$report"
  exit "$status"
}
trap cleanup EXIT

[ "$build" -eq 1 ] && compose --profile writer build

compose up --detach --wait redis
compose run --rm writer seed >>"$report"
compose up --detach --wait exporter
compose run --rm writer check >>"$report"

log=$(compose logs --no-color --no-log-prefix exporter)
{
  echo "log: $(grep -o 'Discovered [0-9]* queues' <<<"$log" | sort | uniq -c | xargs)"
  echo "log lines naming /health: $(grep -c '/health' <<<"$log" || true)"
  echo "log lines naming /bullmq/ui/api/queues: $(grep -c '/bullmq/ui/api/queues' <<<"$log" || true)"
} >>"$report"

if [ "$update" -eq 1 ]; then
  cp "$report" "$here/expected.txt"
  echo "wrote $here/expected.txt"
else
  diff -u "$here/expected.txt" "$report"
  echo "e2e: report matches expected.txt"
fi
