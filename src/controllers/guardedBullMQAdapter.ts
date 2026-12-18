import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { Queue } from "bullmq";

type CreateArgs = Parameters<BullMQAdapter["createJobScheduler"]>;
type Repeat = Parameters<BullMQAdapter["updateJobScheduler"]>[1];

function refused(message: string): Error {
  // Bull Board's error handler answers with the error's statusCode.
  return Object.assign(new Error(message), { statusCode: 409 });
}

/**
 * Refuses the Bull Board 9.14 scheduler actions that change jobs other than the ones asked for:
 * Create replaces a scheduler with the same id, Run now and Edit drop the data of a legacy repeat
 * job (made with `Queue.add` and `repeat`, so it stores no template), and Edit restarts the run
 * count of a scheduler with a run limit.
 */
export class GuardedBullMQAdapter extends BullMQAdapter {
  private readonly bullQueue: Queue;

  constructor(
    queue: Queue,
    options?: ConstructorParameters<typeof BullMQAdapter>[1],
  ) {
    super(queue, options);
    this.bullQueue = queue;
  }

  // For an unregistered id containing ":", BullMQ returns a made-up legacy record with no next run.
  private async registered(id: string) {
    const scheduler = await this.bullQueue.getJobScheduler(id);
    return scheduler?.next != null ? scheduler : undefined;
  }

  override async createJobScheduler(...args: CreateArgs) {
    const [id] = args;
    if (await this.registered(id)) {
      throw refused(
        `A job scheduler with id "${id}" already exists in this queue`,
      );
    }
    // A scheduler's record shares job "repeat:<id>"'s Redis key, so this create would overwrite that job.
    if (await this.bullQueue.getJob(`repeat:${id}`)) {
      throw refused(
        `A job scheduler with id "${id}" would overwrite the job "repeat:${id}"`,
      );
    }
    return super.createJobScheduler(...args);
  }

  override async updateJobScheduler(id: string, repeat: Repeat) {
    const scheduler = await this.registered(id);
    if (!scheduler) {
      return "not-found" as const;
    }
    if (isLegacyRepeat(scheduler)) {
      throw refused("Editing a legacy repeat job would drop its job data");
    }
    if (scheduler.limit) {
      throw refused(
        "Editing a scheduler with a run limit would restart its run count",
      );
    }
    return super.updateJobScheduler(id, repeat);
  }

  override async runJobSchedulerNow(id: string) {
    const scheduler = await this.registered(id);
    if (!scheduler) {
      return "not-found" as const;
    }
    if (isLegacyRepeat(scheduler)) {
      throw refused(
        "Running a legacy repeat job now would add it without its job data",
      );
    }
    return super.runJobSchedulerNow(id);
  }
}

type Scheduler = NonNullable<Awaited<ReturnType<Queue["getJobScheduler"]>>>;

// Job schedulers always carry an iteration count; legacy repeat records carry neither it nor a template.
function isLegacyRepeat(scheduler: Scheduler): boolean {
  return (
    scheduler.iterationCount === undefined && scheduler.template === undefined
  );
}
