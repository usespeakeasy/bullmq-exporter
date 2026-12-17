// Writes jobs into the probe's Redis (PROBE_REDIS_PORT, PROBE_REDIS_PASSWORD) with the bullmq under
// <writer-dir>/node_modules.
// usage: node scripts/probe-jobs.js seed|drain <writer-dir> (scripts/probe.sh runs it)
//   seed:  one completed job, one failed, one waiting, one delayed (an hour out)
//   drain: a worker runs until the waiting jobs are done ("fail" jobs fail again), then stops
const path = require("path");
const [mode, dir] = process.argv.slice(2);
const { Queue, Worker, QueueEvents } = require(path.join(
  path.resolve(dir),
  "node_modules/bullmq"
));
const connection = {
  host: "127.0.0.1",
  port: Number(process.env.PROBE_REDIS_PORT),
  password: process.env.PROBE_REDIS_PASSWORD,
};

async function work(q, events, expected) {
  const done = new Promise((resolve) => {
    let n = 0;
    const tick = () => ++n === expected && resolve();
    events.on("completed", tick);
    events.on("failed", tick);
  });
  const w = new Worker(
    "probe",
    async (job) => {
      if (job.name === "fail") throw new Error("probe failure");
      return { ok: true };
    },
    { connection }
  );
  await done;
  await w.close();
}

(async () => {
  const q = new Queue("probe", { connection });
  const events = new QueueEvents("probe", { connection });
  await events.waitUntilReady();
  if (mode === "seed") {
    await q.add("ok", { n: 1 });
    await q.add("fail", { n: 2 }, { attempts: 1 });
    await work(q, events, 2);
    await q.add("waiting", { n: 3 });
    await q.add("delayed", { n: 4 }, { delay: 3600_000 });
  } else {
    await work(q, events, await q.getWaitingCount());
  }
  console.log(mode, JSON.stringify(await q.getJobCounts()));
  await events.close();
  await q.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
