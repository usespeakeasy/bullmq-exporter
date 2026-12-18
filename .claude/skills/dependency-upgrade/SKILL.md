---
name: dependency-upgrade
description: Upgrade discipline for bullmq-exporter — what ships (the runtime image's `dependencies` at their locked versions, on a node alpine base), the npm cooldown and how to confirm it, the base image and Node pins, packages that move together (bullmq with ioredis and speak-api's bullmq major), checking changed versions for CVEs/GHSAs, Dependabot PRs and alerts, the evidence each bump needs against a real Redis, and the PR shape (dependencies label, release tag, cluster-services pin). Use when bumping versions, editing package.json, package-lock.json, .npmrc, .nvmrc, the Dockerfile's FROM lines, e2e/ or .github/dependabot.yml, triaging Dependabot PRs, alerts, `npm audit` or container-scan findings, or before committing any change that adds or moves a dependency version.
---

# Dependency Upgrades

The riskier the bump, the more executed evidence it needs. Release notes say what changed; they
don't say whether *our* call sites still work. Verify against the installed package.

The shared rules (the cooldown, the two tracks, Dependabot PRs, GitHub Actions pins) are in
greenhouse's
[dependency cooldown](https://github.com/usespeakeasy/greenhouse/blob/develop/agent_docs/patterns/dependency-cooldown.md).
This skill holds what's specific to this repo.

**Stack:** a Node 24 CommonJS service in TypeScript 4.9, built with `tsc` into `dist/`. At runtime:
Express 5, bullmq and ioredis (the queues), prom-client (`/prometheus/metrics`), @bull-board/api and
@bull-board/express (the dashboard), passport, passport-local, express-session and
connect-ensure-login (its login), ejs (the login page), winston and express-winston (logs). Tests
run with `node --test` through ts-node. ESLint 10 with typescript-eslint lints.

## What ships: the image

The `Dockerfile` has two stages:

- **builder** (`node:<version>`): `npm ci` with devDependencies, then `npm run build`.
- **runtime** (`node:<version>-alpine<alpine>`): `npm ci --omit=dev`, then npm and npx are deleted,
  and `dist/` and `configs/` are copied in.

So:

- **Only `dependencies` reach the image,** at their locked versions. devDependencies run in CI, the
  builder stage and checkouts. An `overrides` entry reaches the image when it moves a runtime
  package.
- **The base image's OS packages ship too,** and they are where most container-scan findings come
  from ([Base image and Node](#base-image-and-node)).
- **A merge changes nothing that runs.** A person tags `vX.Y.Z`, the release workflow pushes
  `ghcr.io/usespeakeasy/bullmq-exporter:X.Y.Z`, and a cluster-services PR moves the pin in
  `gke/shared/bullmq-exporter/bullmq-exporter.yaml` for all three clusters at once.

## Two tracks: routine and security

- **Routine, weekly.** Take what's due: `npm outdated`, Dependabot's PRs, and the open alerts that
  don't qualify for the security track. Every moved version must be past the 7-day cooldown. Split
  a heavy week by risk and family into several PRs.
- **Security, as soon as it's known.** An advisory goes on this track when it's high or critical and
  reaches what ships: a runtime `dependencies` package, the base image's OS packages, or Node
  itself. A medium one joins only when our code path is exposed. devDependencies stay routine.
  Make the smallest change that fixes it, and it isn't done until the cluster-services pin moves.
  The cooldown can give way for the fix with the OK of the engineer driving the upgrade; the PR
  records the advisory, the version and its publish time, and who approved it.

## The npm cooldown

`.npmrc` sets `min-release-age=7`: npm refuses to install anything published in the last week.
`.github/dependabot.yml` sets `cooldown.default-days: 7` for npm, docker and GitHub Actions to
match. npm learned the key in 11.10.0, and older npm prints
`npm warn Unknown project config "min-release-age"` and resolves without the guard. There's no mise
here: use Node 24's bundled npm (24.24.0 ships npm 11.21.3). CI's Node 22 job bundles npm 10, which
only warns, because it runs `npm ci` from the lockfile.

Confirm the guard by what it does. npm must refuse a version from the last seven days:

```bash
v=$(npm view @aws-sdk/client-s3 time --json | node -e '
  const t = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const cutoff = Date.now() - 7 * 864e5;
  console.log(Object.keys(t).filter((k) => /^\d/.test(k) && Date.parse(t[k]) > cutoff).pop() ?? "");')
if [ -z "$v" ]; then echo "inconclusive: nothing inside the window; probe another busy package"
elif npm install --dry-run --no-save "@aws-sdk/client-s3@$v" 2>&1 | grep -q ETARGET; then echo "guard active"
else echo "GUARD NOT CONFIRMED"; fi
```

- **Never delete `package-lock.json`** and reinstall. A full resolve re-picks every version and
  fails with `ETARGET` wherever only a version inside the window fits a range. Use `npm update` or
  `npm install <pkg>@<version>`, which keep the other locked versions.
- **Check a version's age** with `npm view <pkg> time --json`, indexed by the exact version.

## Base image and Node

The two `FROM` lines name literal tags because Dependabot can't follow `ARG`-interpolated ones.
Keep both on the same Node release, along with `e2e/writer/Dockerfile` (Dependabot's `node` group
moves all three in one PR), and keep `.nvmrc` (`24`) and CI's matrix on the same major.
Dependabot ignores Node majors: a major moves `.nvmrc`, the matrix and `@types/node` in its own PR.

- **Pick a Node release at least 7 days old.** `curl -s https://nodejs.org/dist/index.json` lists
  each release's date and whether it was a security release. The day there can be a day early, so
  check the release's own publish time when it's close.
- **Check the alpine line, not only the Node version.** docker-library stops rebuilding an alpine
  line once a newer one is out, so its OS packages go stale under a current Node tag. In SRE-3379
  (2026-12-16), `node:24.24.0-alpine3.24` still shipped openssl `3.5.9-r0` while
  `node:24.24.0-alpine3.25` had the fixed `3.5.10-r0`. For a scanner finding, compare the flagged
  package's version in each candidate tag's apk database (`lib/apk/db/installed`), and take the
  tag that has the fix. Pull from `mirror.gcr.io/library/node` when Docker Hub rate-limits.

## Install scripts

The lockfile has two packages with install scripts: `fsevents` (macOS only, through nodemon's chokidar) and
`msgpackr-extract` (bullmq's optional native msgpack, whose script loads a prebuilt
`@msgpackr-extract/*` binary and falls back to plain JS). Any other one that a bump brings needs a
decision in the PR: what it runs, and why. List them with:

```bash
node -e 'for (const [p, m] of Object.entries(require("./package-lock.json").packages))
  if (m.hasInstallScript) console.log(p.split("node_modules/").pop())' | sort -u
```

## Packages that move together

| Family | Why |
|---|---|
| `bullmq` ↔ speak-api | The exporter reads queues that speak-api writes. On 2026-12-17 speak-api ran bullmq 5.81.5 with `@taskforcesh/bullmq-pro` 7.50.0, which holds it on bullmq 5. Stay on speak-api's bullmq major; a bullmq major here needs the [evidence](#evidence) against queues that speak-api's version wrote |
| `bullmq` ↔ `ioredis` | bullmq 5 pins ioredis exactly, and `src/app.ts` hands bullmq a connection made with our own ioredis. Keep our range on bullmq's pin, so `npm ls ioredis` shows one copy. bullmq 6 makes ioredis an optional peer |
| `bullmq`'s pinned dependencies | bullmq pins all of its dependencies (`semver`, `msgpackr`, `tslib`, `cron-parser`, ioredis in 5.x) to exact versions, so `npm update` can't move them. Fix an advisory in one with an override keyed on the pinned version, within the major (`"semver@7.8.5": "7.8.6"`), and say in the PR what retires it. Don't nest it under `bullmq`: npm then marks the package `"dev": true` in `package-lock.json`, so `npm audit --omit=dev` and lockfile-based SBOMs skip it although the image ships it. Check that the lockfile entry has no `dev` flag |
| `@bull-board/api`, `@bull-board/express` | One monorepo, released together; `@bull-board/api` peers `@bull-board/ui` at its own version. Keep both on the same version, and check `npm view @bull-board/api@<version> peerDependencies` for the bullmq range |
| `typescript-eslint`, `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin` | One monorepo; move them to the same version |
| `typescript` ↔ `ts-node` | `npm run test` loads ts-node, which needs TypeScript's JS API. TypeScript 7 ships none, so it needs another test runner first, and Dependabot ignores TypeScript majors |
| `@types/node` ↔ Node 24 | It mirrors the runtime: it stays on 24 until the image moves, and Dependabot ignores its majors |
| `express`, `express-session`, `passport`, `passport-local` ↔ their `@types/*` | Move each with its types |

## Dependabot PRs and alerts

Follow greenhouse's
[Dependabot PRs](https://github.com/usespeakeasy/greenhouse/blob/develop/agent_docs/patterns/dependency-cooldown.md#dependabot-prs)
section. Here that means: check out its head, merge `origin/main` into it locally, run the checks
below, and confirm every moved version is past the cooldown. Its `cooldown` covers version updates
only, so a security PR can propose a release from inside the window. Supersede it with your own PR
when it splits a family or needs a code change. Never push to its branch, and don't close a
superseded one by hand: Dependabot closes it once `main` takes the version.

Check the open alerts whenever you batch:

```bash
gh api 'repos/usespeakeasy/bullmq-exporter/dependabot/alerts?state=open&per_page=100' --paginate \
  --jq '.[] | [.number, .security_advisory.severity, .dependency.package.name, .dependency.scope, .security_vulnerability.vulnerable_version_range, (.security_vulnerability.first_patched_version.identifier // "none")] | @tsv'
```

An alert's scope is accurate here: `runtime` ships in the image and `development` doesn't. Trace it
to its parent with `npm explain <pkg>`, then take the first fix that applies: `npm update <pkg>`,
then a parent bump, then an override within the major, and otherwise say why it can't be reached.

## Checking changed versions

Before committing a change that adds or moves a dependency version, check every changed version
for known CVEs/GHSAs:

- `npm audit --package-lock-only` must report nothing `origin/main` doesn't already report.
  `npm audit --omit=dev --package-lock-only` is what ships.
- One package version:
  `curl -fsS https://api.osv.dev/v1/query -d '{"package":{"ecosystem":"npm","name":"PACKAGE"},"version":"VERSION"}' | jq -e '[.vulns[]? | {id, aliases, summary}]'`
  (`[]` = no known advisory; an error or no output means the check didn't run).
- For a runtime package, its own repo's advisories, which reach OSV and `npm audit` only after
  GitHub reviews them: take `OWNER/REPO` from `npm view PACKAGE@VERSION repository --json` and read
  `repos/OWNER/REPO/security-advisories?state=published`. If that call can't run, say so in the PR.
- In the PR description, list the changed packages you checked and any advisory found or fixed.

## Evidence

Collect it from a tree installed with `npm ci`.

**1. Every change: what CI runs.** `npm ci`, `npm run build`, `npm run test`, `npm run lint`.

**2. The image, when the Dockerfile or a runtime package moves.** `docker build -t bx:branch .` must
succeed, and the runtime tree must load:
`docker run --rm --entrypoint node bx:branch -e 'require("bullmq"); require("prom-client")'`.
For a change meant to leave the runtime alone (the Dockerfile's install step, a devDependency),
build `main` too and compare the two images' `/app/node_modules` package lists.

**3. Runtime packages: run `e2e/run.sh`.** CI runs it on every PR. It builds the exporter image
from the checkout and starts it next to a fresh Redis and a writer, all on an internal Docker
network (`e2e/docker-compose.yml`), so nothing listens on the host and no other Redis is touched.
The writer leaves a completed, a failed, a waiting and a delayed job in one queue, the exporter
starts the way cluster-services runs it (`NODE_ENV=bull`, user 1000, read-only root filesystem),
and the writer then checks the responses. The report must match `e2e/expected.txt`:

| Package | Reaches | What the report shows |
|---|---|---|
| `bullmq`, `ioredis` | queue discovery, the gauges, the `completed` listener | `Discovered 1 queues`; `bullmq_waiting`, `bullmq_completed`, `bullmq_failed` and `bullmq_delayed` with the jobs written; a job that completes after startup adds 1 to each `bullmq_*_duration_count` |
| `prom-client` | `/prometheus/metrics` | The `# TYPE` lines and the `queue` label. cluster-services' `PodMonitoring` scrapes this path, and dashboards read these names |
| `express`, `express-winston`, `winston` | every route and the request log | `/health` answers `OK` and isn't logged; other requests are |
| `passport`, `passport-local`, `express-session`, `connect-ensure-login`, `ejs` | the login | Before login, `/bullmq/ui/api/queues` redirects to `/bullmq/ui/login`; a wrong password redirects to `?invalid=true`; `user` lands on `/bullmq/ui` and is sent back there from `/bullmq/ui/admin`; `admin` lands on `/bullmq/ui/admin` |
| `@bull-board/*` | the dashboards | `/bullmq/ui/api/queues` lists the queue with its counts; a failed-job retry answers 405 on the read-only board and 200 on the admin one, which moves the job to waiting |

A change that is meant to alter the report (a new metric, a changed redirect) regenerates it with
`e2e/run.sh --update`, and the PR explains each line of the `expected.txt` diff. The suite never
calls `/discoverQueues`: each call registers a second set of queue monitors, and completed jobs are
counted twice from then on.

The writer (`e2e/writer`) pins the bullmq that speak-api runs, so the exporter reads queues that
version wrote. Move it when speak-api's `bullmq` moves, not with Dependabot, and keep its Node
`FROM` on the exporter's release. The Redis image follows cluster-services'
`gke/shared/redis/kustomization.yaml` (8.10.3 on 2026-12-17). speak-api also writes some queues
with `@taskforcesh/bullmq-pro`, a private package the writer doesn't install.

**4. Any major.** Read the release notes, exercise the surface they say changed, and name it in the
PR.

## PR shape

- Branch from `main`, target `main`, squash-merge. CI's `Test` workflow must pass.
- Label every dependency PR `dependencies` at creation. Dependabot labels its own.
- The body has: **⚠️ Not verified** at the top, naming each thing you didn't exercise and what the
  reviewer should run instead (or one line saying everything was); a version table of every moved
  package, lockfile-only moves included; the advisories checked or fixed; the validation you ran;
  and the release steps after merge (the tag, then the cluster-services pin).
- Never claim a release-note behavior you didn't observe.
