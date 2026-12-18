// usage: node e2e.js seed|check (e2e/run.sh runs both in the writer container)
//   seed:  before the exporter starts, leave one completed, one failed, one waiting and one delayed
//          job in the "e2e" queue
//   check: print what the exporter reports, then drain the queue and print the metrics again
const { Queue, QueueEvents, Worker } = require("bullmq");

const connection = { host: process.env.REDIS_HOST, port: 6379, password: process.env.REDIS_PASSWORD };
const base = process.env.EXPORTER_URL;
const queueName = "e2e";

async function work(expected) {
  const events = new QueueEvents(queueName, { connection });
  await events.waitUntilReady();
  let n = 0;
  const done = new Promise((resolve, reject) => {
    const tick = () => ++n === expected && resolve();
    events.on("completed", tick);
    events.on("failed", tick);
    setTimeout(() => reject(new Error(`worker finished ${n} of ${expected} jobs in 30 s`)), 30_000).unref();
  });
  const worker = new Worker(
    queueName,
    async (job) => {
      if (job.name === "fail") throw new Error("e2e failure");
      return { ok: true };
    },
    { connection },
  );
  await done;
  await worker.close();
  await events.close();
}

async function seed() {
  const queue = new Queue(queueName, { connection });
  await queue.add("ok", { n: 1 });
  await queue.add("fail", { n: 2 }, { attempts: 1 });
  await work(2);
  await queue.add("waiting", { n: 3 });
  await queue.add("delayed", { n: 4 }, { delay: 3600_000 });
  console.log(`seed: ${JSON.stringify(await queue.getJobCounts())}`);
  await queue.close();
}

function sessionCookie(res) {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function request(path, { cookie, method = "GET", form } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const body = await res.text();
  const location = res.headers.get("location");
  return { res, body, status: location ? `${res.status} ${location}` : `${res.status}` };
}

async function login(username, password) {
  const { res, status } = await request("/bullmq/ui/login", { method: "POST", form: { username, password } });
  return { cookie: sessionCookie(res), status };
}

function queueCounts(body) {
  return JSON.parse(body)
    .queues.map((q) => `  ${q.name} ${q.readOnlyMode ? "readOnly" : "admin"} ${JSON.stringify(q.counts)}`)
    .join("\n");
}

async function metrics(pattern) {
  const { body } = await request("/prometheus/metrics");
  return body
    .split("\n")
    .filter((line) => pattern.test(line))
    .sort()
    .map((line) => `  ${line}`)
    .join("\n");
}

// The exporter refreshes its gauges every 2 seconds, so wait for the drained counts to show.
async function waitForMetrics(pattern, expected) {
  const deadline = Date.now() + 30_000;
  let lines = await metrics(pattern);
  while (!expected.every((e) => lines.includes(e)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    lines = await metrics(pattern);
  }
  return lines;
}

const gauges = /^bullmq_(completed|failed|delayed|waiting|active)\{/;
const durationCounts = /^bullmq_[a-z_]+_duration_count\{/;

async function check() {
  const { body: health } = await request("/health");
  console.log(`health: ${health}`);
  console.log(`metric types:\n${await metrics(/^# TYPE /)}`);
  console.log(`metrics:\n${await waitForMetrics(gauges, [`bullmq_waiting{queue="${queueName}"} 1`])}`);

  console.log(`board api before login: ${(await request("/bullmq/ui/api/queues")).status}`);
  console.log(`bad password: ${(await login("user", "wrong")).status}`);
  const user = await login("user", process.env.USER_PASSWORD);
  console.log(`user login: ${user.status}`);
  console.log(`user board page: ${(await request("/bullmq/ui/", user)).status}`);
  console.log(`user queues:\n${queueCounts((await request("/bullmq/ui/api/queues", user)).body)}`);
  console.log(`user admin api: ${(await request("/bullmq/ui/admin/api/queues", user)).status}`);
  const readOnlyRetry = await request(`/bullmq/ui/api/queues/${queueName}/retry/failed`, { ...user, method: "PUT" });
  console.log(`user retry (read-only board): ${readOnlyRetry.status}`);

  const admin = await login("admin", process.env.ADMIN_PASSWORD);
  console.log(`admin login: ${admin.status}`);
  const adminRetry = await request(`/bullmq/ui/admin/api/queues/${queueName}/retry/failed`, { ...admin, method: "PUT" });
  console.log(`admin retry: ${adminRetry.status}`);
  console.log(`admin queues after retry:\n${queueCounts((await request("/bullmq/ui/admin/api/queues", admin)).body)}`);

  // The retried "fail" job fails again and the "waiting" job completes.
  await work(2);
  const drained = await waitForMetrics(new RegExp(`${gauges.source}|${durationCounts.source}`), [
    `bullmq_completed{queue="${queueName}"} 2`,
    `bullmq_completed_duration_count{queue="${queueName}"} 1`,
  ]);
  console.log(`metrics after retry and drain:\n${drained}`);
}

const modes = { seed, check };
if (!modes[process.argv[2]]) {
  console.error("usage: node e2e.js seed|check");
  process.exit(2);
}
modes[process.argv[2]]().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
