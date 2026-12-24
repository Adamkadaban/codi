const CHECK_INTERVAL_MS = 15_000;

/** Calls `onIdle` once nobody has used the site for `idleMinutes`; 0 disables it. */
export class IdleTimer {
  private lastActivity = Date.now();
  private active = 0;
  private readonly timer: NodeJS.Timeout | null;

  constructor(idleMinutes: number, onIdle: () => void, checkIntervalMs = CHECK_INTERVAL_MS) {
    if (idleMinutes === 0) {
      this.timer = null;
      return;
    }
    this.timer = setInterval(() => {
      if (this.active > 0 || Date.now() - this.lastActivity < idleMinutes * 60_000) return;
      this.stop();
      onIdle();
    }, checkIntervalMs);
  }

  /** Marks a request as in progress; call the returned function when it ends. */
  begin(): () => void {
    this.active += 1;
    this.lastActivity = Date.now();
    return () => {
      this.active -= 1;
      this.lastActivity = Date.now();
    };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
