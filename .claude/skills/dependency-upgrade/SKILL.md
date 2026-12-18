---
name: dependency-upgrade
description: Upgrade discipline for bullmq-exporter — what ships (the runtime image's `dependencies` at their locked versions, on a node alpine base), the pnpm cooldown and how to confirm it, the mise pins for Node and pnpm, the base image, packages that move together (bullmq with ioredis and speak-api's bullmq major), checking changed versions for CVEs/GHSAs, Dependabot PRs and alerts, the evidence each bump needs against a real Redis, and the PR shape (dependencies label, release tag, cluster-services pin). Use when bumping versions, editing package.json, pnpm-lock.yaml, pnpm-workspace.yaml, mise.toml, mise.lock, .npmrc, the Dockerfile's FROM lines, e2e/ or .github/dependabot.yml, triaging Dependabot PRs, alerts, `pnpm audit` or container-scan findings, or before committing any change that adds or moves a dependency version.
---

# Dependency Upgrades

The riskier the bump, the more executed evidence it needs. Release notes say what changed; they
don't say whether *our* call sites still work. Verify against the installed package.

The shared rules (the cooldown, the two tracks, Dependabot PRs, GitHub Actions pins) are in
greenhouse's
[dependency cooldown](https://github.com/usespeakeasy/greenhouse/blob/develop/agent_docs/patterns/dependency-cooldown.md).
This skill holds what's specific to this repo.

**Stack:** a Node 24 CommonJS service in TypeScript 7, built with `tsc` into `dist/`. At runtime:
Express 5, bullmq and ioredis (the queues), @prometheus-io/client (`/prometheus/metrics`; it was
prom-client until 0.16.0), @bull-board/api and @bull-board/express (the dashboard), passport,
passport-local, express-session and connect-ensure-login (its login), ejs (the login page), winston
and express-winston (logs). Tests run with `node --test` through ts-node. ESLint 10 with
typescript-eslint lints.

## What ships: the image

The `Dockerfile` has three stages. The first two install pnpm with `scripts/install-pnpm.mjs`
([pnpm and its cooldown](#pnpm-and-its-cooldown)):

- **builder** (`node:<version>`): `pnpm install --frozen-lockfile` with devDependencies, then
  `pnpm run build`.
- **deps** (`node:<version>-alpine<alpine>`): `pnpm install --frozen-lockfile --prod`, on the
  runtime's Alpine, so pnpm picks optional platform packages for the OS and libc that run them.
- **runtime** (the same alpine tag): npm and npx are deleted, and `node_modules` from deps, `dist/`
  and `configs/` are copied in. pnpm never reaches it.

So:

- **Only `dependencies` reach the image,** at their locked versions. devDependencies run in CI, the
  builder stage and checkouts. An `overrides` entry in `pnpm-workspace.yaml` reaches the image when
  it moves a runtime package.
- **The base image's OS packages ship too,** and they are where most container-scan findings come
  from ([Base image and Node](#base-image-and-node)).
- **A merge changes nothing that runs.** A person tags `vX.Y.Z`, the release workflow pushes
  `ghcr.io/usespeakeasy/bullmq-exporter:X.Y.Z`, and a cluster-services PR moves the pin in
  `gke/shared/bullmq-exporter/bullmq-exporter.yaml` for all three clusters at once.

## Two tracks: routine and security

- **Routine, weekly.** Take what's due: `pnpm outdated`, Dependabot's PRs, and the open alerts that
  don't qualify for the security track. Every moved version must be past the 7-day cooldown. Split
  a heavy week by risk and family into several PRs.
- **Security, as soon as it's known.** An advisory goes on this track when it's high or critical and
  reaches what ships: a runtime `dependencies` package, the base image's OS packages, or Node
  itself. A medium one joins only when our code path is exposed. devDependencies stay routine.
  Make the smallest change that fixes it, and it isn't done until the cluster-services pin moves.
  The cooldown can give way for the fix with the OK of the engineer driving the upgrade; the PR
  records the advisory, the version and its publish time, and who approved it.

## pnpm and its cooldown

`mise.toml` pins Node and pnpm to exact versions, as in Speak's other repos, and `mise.lock` records
the sha256 of each platform's download. `mise install` refuses a download that doesn't match.
`engines.pnpm` (`>=12.0.0`) in `package.json` makes an older pnpm refuse to run in the checkout.
CI gets both tools from `jdx/mise-action`, which installs from `mise.lock` only (`--locked`). The
matrix job tests Node 22, 24 and 26, which the lock doesn't hold, so it takes Node from
`actions/setup-node` and sets `MISE_ENABLE_TOOLS: pnpm`.

The Dockerfiles have no mise. The exporter's builder and deps stages, and the e2e writer's image,
run `scripts/install-pnpm.mjs`, which downloads the pnpm release tarball `mise.lock` names for the
stage's platform (glibc or musl), checks it against the lock's sha256, and copies the `pnpm` binary
onto the path. Nothing from pnpm runs before that check. `npm install -g pnpm` would check only the registry's own integrity, and
would run pnpm's install scripts first.

pnpm reads only auth, registry and proxy settings from `.npmrc`. Its own settings are in
`pnpm-workspace.yaml`:

- `minimumReleaseAge: 10080` (minutes, 7 days): pnpm refuses to resolve anything published in the
  last week. `.github/dependabot.yml` sets `cooldown.default-days: 7` for npm, docker and GitHub
  Actions to match.
- `allowBuilds` decides which install scripts run ([Install scripts](#install-scripts)).
- `overrides` holds the forced versions ([Packages that move together](#packages-that-move-together)).

`.npmrc` stays for a stray `npm install`: `ignore-scripts`, npm's own `min-release-age=7`, and
`package-lock=false`.

Confirm the guard by what it does. pnpm must refuse a version from the last seven days:

```bash
v=$(npm view @aws-sdk/client-s3 time --json | node -e '
  const t = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const cutoff = Date.now() - 7 * 864e5;
  console.log(Object.keys(t).filter((k) => /^\d/.test(k) && Date.parse(t[k]) > cutoff).pop() ?? "");')
d=$(mktemp -d) && cp pnpm-workspace.yaml "$d" && echo '{"name":"probe","private":true}' > "$d/package.json"
if [ -z "$v" ]; then echo "inconclusive: nothing inside the window; probe another busy package"
elif (cd "$d" && pnpm add --lockfile-only "@aws-sdk/client-s3@$v" 2>&1) | grep -q ERR_PNPM_NO_MATURE_MATCHING_VERSION; then echo "guard active"
else echo "GUARD NOT CONFIRMED"; fi
```

- **Never delete `pnpm-lock.yaml`** and reinstall. A full resolve re-picks every version and fails
  with `ERR_PNPM_NO_MATURE_MATCHING_VERSION` wherever only a version inside the window fits a
  range. Use `pnpm update <pkg>` or `pnpm add <pkg>@<version>`, which keep the other locked
  versions.
- **Check a version's age** with `npm view <pkg> time --json`, indexed by the exact version.

### Moving pnpm or Node in mise

Take a release at least 7 days old with no advisories (for pnpm, OSV and the npm bulk API, as in
[Checking changed versions](#checking-changed-versions)). Change the version in `mise.toml`, then
run `mise lock`, which rewrites `mise.lock` with every platform's checksum. Commit both files;
`test/pins.test.ts` fails when they disagree. For pnpm, check the release's `engines.node` against
CI's matrix (Node 22, 24 and 26), and read its changelog for settings that moved or changed
defaults.

A cloud session can't run `mise lock`: it reads pnpm's releases through GitHub's API and mise's own
version service, which those sessions don't reach. There, write the entries by hand in the same
shape:

- **Node:** the checksums are in `https://nodejs.org/dist/v<version>/SHASUMS256.txt`. The musl
  builds are on `unofficial-builds.nodejs.org`; copy those from another Speak repo's `mise.lock` on
  the same version, or leave them out (no one here runs mise on Alpine).
- **pnpm:** download each `pnpm-<platform>.tar.gz` (and `pnpm-win32-x64.zip`) from
  `https://github.com/pnpm/pnpm/releases/download/v<version>/` and hash it with `sha256sum`. The
  binary inside must match the one in `@pnpm/exe.<platform>` on npm
  (`npm pack @pnpm/exe.linux-x64@<version>`), which checks the download against the registry.
- **Prove it:** `MISE_LOCKED=1 mise install` in the checkout installs only from the lock and fails
  on a wrong checksum.

## Base image and Node

The three `FROM` lines name literal tags because Dependabot can't follow `ARG`-interpolated ones.
Keep them on `mise.toml`'s Node release, along with `e2e/writer/Dockerfile`; `test/pins.test.ts`
fails when any of them differs. Dependabot's `node` group moves all four tags in one PR but can't
move mise, so that PR fails the test. Supersede it with your own PR that moves the tags,
`mise.toml` and `mise.lock` together ([Moving pnpm or Node in mise](#moving-pnpm-or-node-in-mise)).
Keep CI's matrix on the same major. Dependabot ignores Node majors: a major moves `mise.toml`,
`mise.lock`, the matrix and `@types/node` in its own PR.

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

pnpm runs a dependency's install script only when `allowBuilds` in `pnpm-workspace.yaml` sets it to
`true`, and an install fails on a script it has no decision for. Two packages have one, both set to
`false`: `fsevents` (macOS only, through nodemon's chokidar) and `msgpackr-extract` (bullmq's
optional native msgpack, whose script is a fallback build; the prebuilt `@msgpackr-extract/*`
binary loads without it). Any other one that a bump brings needs a decision in the PR: what it
runs, and why. `pnpm ignored-builds` lists the packages whose scripts were skipped.

## Packages that move together

| Family | Why |
|---|---|
| `bullmq` ↔ speak-api | The exporter reads queues that speak-api writes. On 2026-12-17 speak-api ran bullmq 5.81.5 with `@taskforcesh/bullmq-pro` 7.50.0, which holds it on bullmq 5. Stay on speak-api's bullmq major; a bullmq major here needs the [evidence](#evidence) against queues that speak-api's version wrote |
| `bullmq` ↔ `ioredis` | bullmq 5 pins ioredis exactly, and `src/app.ts` hands bullmq a connection made with our own ioredis. Keep our range on bullmq's pin, so `pnpm why ioredis` shows one copy. bullmq 6 makes ioredis an optional peer |
| `bullmq`'s pinned dependencies | bullmq pins all of its dependencies (`semver`, `msgpackr`, `tslib`, `cron-parser`, ioredis in 5.x) to exact versions, so `pnpm update` can't move them. Fix an advisory in one with an entry under `overrides` in `pnpm-workspace.yaml` keyed on the pinned version, within the major (`semver@7.8.5: 7.8.6`), and say in the PR what retires it (bullmq moving its pin past the fix). `pnpm why <pkg> --prod` must then show only the fixed version |
| `@bull-board/api`, `@bull-board/express` | One monorepo, released together; `@bull-board/api` peers `@bull-board/ui` at its own version. Keep both on the same version, and check `npm view @bull-board/api@<version> peerDependencies` for the bullmq range. `@bull-board/express` brings its own `ejs` for the board's page, separate from ours for the login page, so an `ejs` alert can name either copy (`pnpm why ejs --prod`). Both boards use `GuardedBullMQAdapter` (`src/controllers/guardedBullMQAdapter.ts`), which refuses scheduler actions that would change jobs other than the one asked for; on an upgrade, read the new `BullMQAdapter`'s write methods and guard any new one that does the same |
| `typescript-eslint`, `@typescript-eslint/parser`, `@typescript-eslint/eslint-plugin` | One monorepo; move them to the same version |
| `@typescript/native` ↔ `typescript` | Two aliases. `@typescript/native` is TypeScript 7 (`npm:typescript@^7`) and gives `tsc`, which builds. `typescript` is `npm:@typescript/typescript6@^6`, TypeScript 6's JS API under the name ts-node and typescript-eslint load, with a `tsc6` bin; TypeScript 7 ships no JS API. Dependabot skips `npm:` aliases, so move both by hand from `pnpm outdated`. Drop the TypeScript 6 alias once ts-node is gone and typescript-eslint's `typescript` peer admits 7.1 or later |
| `@types/node` ↔ Node 24 | It mirrors the runtime: it stays on 24 until the image moves, and Dependabot ignores its majors |
| `express`, `express-session`, `passport`, `passport-local` ↔ their `@types/*` | Move each with its types |

## Dependabot PRs and alerts

Follow greenhouse's
[Dependabot PRs](https://github.com/usespeakeasy/greenhouse/blob/develop/agent_docs/patterns/dependency-cooldown.md#dependabot-prs)
section. Here that means: check out its head, merge `origin/main` into it locally, run the checks
below, and confirm every moved version is past the cooldown. Dependabot's `npm` ecosystem updates
`pnpm-lock.yaml`, and CI's frozen install fails if it no longer matches `package.json`. Its
`cooldown` covers version updates
only, so a security PR can propose a release from inside the window. Supersede it with your own PR
when it splits a family or needs a code change. Never push to its branch, and don't close a
superseded one by hand: Dependabot closes it once `main` takes the version.

Check the open alerts whenever you batch:

```bash
gh api 'repos/usespeakeasy/bullmq-exporter/dependabot/alerts?state=open&per_page=100' --paginate \
  --jq '.[] | [.number, .security_advisory.severity, .dependency.package.name, .dependency.scope, .security_vulnerability.vulnerable_version_range, (.security_vulnerability.first_patched_version.identifier // "none")] | @tsv'
```

An alert's scope is accurate here: `runtime` ships in the image and `development` doesn't. Trace it
to its parent with `pnpm why <pkg>`, then take the first fix that applies: `pnpm update <pkg>`,
then a parent bump, then an override within the major, and otherwise say why it can't be reached.

## Checking changed versions

Before committing a change that adds or moves a dependency version, check every changed version
for known CVEs/GHSAs:

- `pnpm audit` must report nothing `origin/main` doesn't already report. `pnpm audit --prod` is
  what ships.
- One package version:
  `curl -fsS https://api.osv.dev/v1/query -d '{"package":{"ecosystem":"npm","name":"PACKAGE"},"version":"VERSION"}' | jq -e '[.vulns[]? | {id, aliases, summary}]'`
  (`[]` = no known advisory; an error or no output means the check didn't run).
- For a runtime package, its own repo's advisories, which reach OSV and `pnpm audit` only after
  GitHub reviews them: take `OWNER/REPO` from `npm view PACKAGE@VERSION repository --json` and read
  `repos/OWNER/REPO/security-advisories?state=published`. If that call can't run, say so in the PR.
- In the PR description, list the changed packages you checked and any advisory found or fixed.

## Evidence

Collect it from a tree installed with `pnpm install --frozen-lockfile`.

**1. Every change: what CI runs.** `pnpm install --frozen-lockfile`, `pnpm run build`,
`pnpm run test`, `pnpm run lint`, `pnpm audit signatures`.

**2. The image, when the Dockerfile or a runtime package moves.** `docker build -t bx:branch .` must
succeed, and the runtime tree must load:
`docker run --rm --entrypoint node bx:branch -e 'require("bullmq"); require("@prometheus-io/client")'`.
For a change meant to leave the runtime alone (the Dockerfile's install step, a devDependency),
build `main` too and compare the two images' package lists (`ls /app/node_modules/.pnpm`).

**3. Runtime packages: run `e2e/run.sh`.** CI runs it on every PR. It builds the exporter image
from the checkout and starts it next to a fresh Redis and a writer, all on an internal Docker
network (`e2e/docker-compose.yml`), so nothing listens on the host and no other Redis is touched.
The writer leaves a completed, a failed, a waiting and a delayed job in one queue, the exporter
starts the way cluster-services runs it (`NODE_ENV=bull`, user 1000, read-only root filesystem),
and the writer then checks the responses. The report must match `e2e/expected.txt`:

| Package | Reaches | What the report shows |
|---|---|---|
| `bullmq`, `ioredis` | queue discovery, the gauges, the `completed` listener | `Discovered 1 queues`; `bullmq_waiting`, `bullmq_completed`, `bullmq_failed` and `bullmq_delayed` with the jobs written; a job that completes after startup adds 1 to each `bullmq_*_duration_count` |
| `@prometheus-io/client` | `/prometheus/metrics` | The `# TYPE` lines and the `queue` label. cluster-services' `PodMonitoring` scrapes this path, and dashboards read these names |
| `express`, `express-winston`, `winston` | every route and the request log | `/health` answers `OK` and isn't logged; other requests are |
| `passport`, `passport-local`, `express-session`, `connect-ensure-login`, `ejs` | the login | Before login, `/bullmq/ui/api/queues` redirects to `/bullmq/ui/login`; a wrong password redirects to `?invalid=true`; `user` lands on `/bullmq/ui` and is sent back there from `/bullmq/ui/admin`; `admin` lands on `/bullmq/ui/admin` |
| `@bull-board/*` | the dashboards | `/bullmq/ui/api/queues` lists the queue with its counts; a failed-job retry answers 405 on the read-only board and 200 on the admin one, which moves the job to waiting; on the admin board, Run now on a legacy repeat job (`Queue.add` with `repeat`) answers 409 and keeps its data |

A change that is meant to alter the report (a new metric, a changed redirect) regenerates it with
`e2e/run.sh --update`, and the PR explains each line of the `expected.txt` diff. The suite never
calls `/discoverQueues`: each call registers a second set of queue monitors, and completed jobs are
counted twice from then on.

The writer (`e2e/writer`) pins the bullmq that speak-api runs, so the exporter reads queues that
version wrote. Move it when speak-api's `bullmq` moves, not with Dependabot, and keep its Node
`FROM` on the exporter's release. It is its own pnpm project, outside the exporter's install and
Dependabot's version updates: its own `pnpm-lock.yaml`, and a `pnpm-workspace.yaml` with the root's
cooldown and override and the `allowBuilds` decisions for its own packages. Change a cooldown or an
override in both files. Move the writer's bullmq with
`pnpm --dir e2e/writer add --save-exact bullmq@<version>`. Its image installs pnpm with
`scripts/install-pnpm.mjs`, like the exporter's (`docker-compose.yml` passes the repository root as
the `repo` build context). The Redis image follows cluster-services'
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
