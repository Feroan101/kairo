export class WorkerAuthAuditThrottle {
  private readonly entries = new Map<string, number>();

  constructor(
    private readonly windowMs: number = 60_000,
    private readonly maxEntries: number = 1024,
  ) {}

  shouldRecord(key: string, now: number = Date.now()): boolean {
    const lastRecorded = this.entries.get(key);
    if (lastRecorded !== undefined && now - lastRecorded < this.windowMs) {
      return false;
    }

    if (lastRecorded !== undefined) {
      this.entries.delete(key);
    }
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }

    this.entries.set(key, now);
    return true;
  }
}
