import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Queue } from "bullmq";
import { GuardedBullMQAdapter } from "../src/controllers/guardedBullMQAdapter";

const next = 1766000000000;
const legacy = { key: "ca2ebde4", name: "send-digest", every: 3600000, next };
const scheduler = {
  key: "daily",
  name: "daily",
  every: 86400000,
  iterationCount: 1,
  template: { data: { teamId: 7 } },
  next,
};
const emptyData = {
  key: "empty",
  name: "empty",
  every: 86400000,
  iterationCount: 1,
  next,
};
const limited = {
  key: "limited",
  name: "limited",
  every: 3600000,
  limit: 5,
  iterationCount: 3,
  template: { data: {} },
  next,
};

function adapter() {
  const schedulers: Record<string, object> = {
    [legacy.key]: legacy,
    daily: scheduler,
    empty: emptyData,
    limited,
  };
  const queue = {
    metaValues: { version: "bullmq:5.81.6" },
    // Like bullmq 5.81: an unregistered id containing ":" gets a legacy-shaped record with no next run.
    getJobScheduler: async (id: string) =>
      schedulers[id] ??
      (id.includes(":")
        ? { key: id, name: id.split(":")[0], id: null, next: null }
        : undefined),
    // The queued next run of each scheduler, as Job.fromId finds it.
    getJob: async (id: string) =>
      Object.values(schedulers).find(
        (s) => id === `repeat:${(s as { key: string }).key}:${next}`,
      ),
    upsertJobScheduler: mock.fn(async () => ({ id: "next" })),
    add: mock.fn(async () => ({ id: "1" })),
  };
  return { board: new GuardedBullMQAdapter(queue as unknown as Queue), queue };
}

async function refusal(promise: Promise<unknown>) {
  await assert.rejects(
    promise,
    (err: Error & { statusCode?: number }) => err.statusCode === 409,
  );
}

test("create refuses an id that already has a scheduler", async () => {
  const { board, queue } = adapter();
  await refusal(
    board.createJobScheduler("daily", "other-job", {}, { every: 60000 }),
  );
  assert.equal(queue.upsertJobScheduler.mock.callCount(), 0);
  assert.equal(
    await board.createJobScheduler("new-one", "new-one", {}, { every: 60000 }),
    "created",
  );
});

test("run now and edit refuse a legacy repeat job", async () => {
  const { board, queue } = adapter();
  await refusal(board.runJobSchedulerNow(legacy.key));
  await refusal(board.updateJobScheduler(legacy.key, { every: 7200000 }));
  assert.equal(queue.add.mock.callCount(), 0);
  assert.equal(queue.upsertJobScheduler.mock.callCount(), 0);
});

test("edit refuses a scheduler with a run limit", async () => {
  const { board, queue } = adapter();
  await refusal(
    board.updateJobScheduler("limited", { every: 7200000, limit: 5 }),
  );
  assert.equal(queue.upsertJobScheduler.mock.callCount(), 0);
});

test("run now and edit still work on job schedulers, including ones with empty data", async () => {
  const { board, queue } = adapter();
  await board.runJobSchedulerNow("daily");
  await board.runJobSchedulerNow("empty");
  assert.equal(
    await board.updateJobScheduler("daily", { every: 7200000 }),
    "updated",
  );
  assert.equal(
    await board.updateJobScheduler("empty", { every: 7200000 }),
    "updated",
  );
  assert.equal(await board.runJobSchedulerNow("missing"), "not-found");
  assert.equal(queue.add.mock.callCount(), 2);
});

test("an unregistered id containing a colon is not mistaken for a scheduler", async () => {
  const { board, queue } = adapter();
  assert.equal(
    await board.createJobScheduler(
      "billing:daily",
      "billing",
      {},
      { every: 60000 },
    ),
    "created",
  );
  assert.equal(await board.runJobSchedulerNow("billing:weekly"), "not-found");
  assert.equal(
    await board.updateJobScheduler("billing:weekly", { every: 60000 }),
    "not-found",
  );
  assert.equal(queue.upsertJobScheduler.mock.callCount(), 1);
  assert.equal(queue.add.mock.callCount(), 0);
});

test("create refuses an id that would overwrite a queued run", async () => {
  const { board, queue } = adapter();
  await refusal(
    board.createJobScheduler(
      `daily:${next}`,
      "other-job",
      {},
      { every: 60000 },
    ),
  );
  assert.equal(queue.upsertJobScheduler.mock.callCount(), 0);
});
