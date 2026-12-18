# Contributor Guide for `bullmq-exporter`

`bullmq-exporter` watches the BullMQ queues in Speak's Redis. It serves Prometheus metrics at
`/prometheus/metrics` and a Bull Board dashboard at `/bullmq/ui` (read-only) and `/bullmq/ui/admin`,
behind a passport login. It is a Node 24 CommonJS service in TypeScript: Express 5, bullmq and
ioredis read the queues, @prometheus-io/client (formerly prom-client) renders the metrics, and
winston logs.

It started in 2025 as a GitHub fork of
[ron96G/bullmq-exporter](https://github.com/ron96G/bullmq-exporter), whose code hasn't changed
since 2023. Treat this repository as the source of truth: it doesn't sync from upstream, and nothing has
to stay compatible with it. GitHub still lists upstream as the parent, so a pull request opened from
a fork-aware tool can default its base to `ron96G/bullmq-exporter`. Set the base to
`usespeakeasy/bullmq-exporter` `main`.

## How it ships

1. A PR squash-merges to `main`.
2. A person pushes a `vX.Y.Z` tag on `main`; agent sessions can't push tags.
   `.github/workflows/release.yml` builds the `Dockerfile` for linux/amd64 and pushes
   `ghcr.io/usespeakeasy/bullmq-exporter:X.Y.Z` and `latest`.
3. A PR in [cluster-services](https://github.com/usespeakeasy/cluster-services) moves the tag in
   `gke/shared/bullmq-exporter/bullmq-exporter.yaml`. All three clusters (development, staging,
   production) take that shared manifest, so they move together. Nodes pull through each project's
   Artifact Registry `gh` remote, whose scans report findings as `gh/usespeakeasy/bullmq-exporter`.

Nothing that runs changes until step 3, so a fix is done when the cluster-services pin moves.

## Checks

CI (`.github/workflows/test.yml`) builds and tests on Node 22, 24 and 26, lints, runs
`pnpm audit signatures` and runs the end-to-end check. Run the same before opening a PR:

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run test
pnpm run lint
e2e/run.sh   # needs Docker with Compose
```

A ruleset on `main` makes every change a squash-merged PR with one approval and the `test` and
`e2e` checks passing, and blocks force-pushes and branch deletion. If you rename either job, update
the ruleset in the same change, or every PR waits on a check that never reports.

`mise install` sets up the Node and pnpm versions `mise.toml` pins, as in Speak's other repos;
`mise.lock` holds their checksums. pnpm's settings (the 7-day cooldown, install-script decisions,
overrides) are in `pnpm-workspace.yaml`, not `.npmrc`.

`e2e/run.sh` builds the image from the checkout and runs it against a fresh Redis and a writer
with speak-api's bullmq version, on an internal Docker network, then compares what the exporter
reports with `e2e/expected.txt`. `e2e/run.sh --update` rewrites that file when a change means to
alter the report. The writer (`e2e/writer`) is its own pnpm project, with its own
`pnpm-workspace.yaml` and lockfile, outside the exporter's install.

## Rules

- Dependency changes, the base image and Node follow
  [`.claude/skills/dependency-upgrade/SKILL.md`](.claude/skills/dependency-upgrade/SKILL.md).
- Label every dependency PR `dependencies` at creation.
- A new or moved `uses:` line in a workflow needs its `.github/workflows/actions.lock` entry: run
  `gh actions-lock` and commit the lockfile, or the `Verify actions lockfile` check fails.
