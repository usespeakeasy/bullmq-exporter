// Counts failed logins per username. Behind WARP every request comes from the cloudflared host,
// so a per-IP limit would lock everyone out together.
export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  isLocked(username: string): boolean {
    return this.recent(username).length >= this.maxFailures;
  }

  recordFailure(username: string) {
    this.failures.set(username, [...this.recent(username), this.now()]);
  }

  reset(username: string) {
    this.failures.delete(username);
  }

  private recent(username: string): number[] {
    const since = this.now() - this.windowMs;
    return (this.failures.get(username) ?? []).filter((t) => t > since);
  }
}
