import { readFile, readdir } from "node:fs/promises";

const MAX_USERS = 50_000;
const MAX_ATTEMPTS = 50;
const PAUSE_MS = 20;
let startedCount = 0;

/**
 * Picks a user for a process that handles hostile files or web pages, which is only possible in the container.
 * Whoever takes it over still can't read the memory of the app, which holds the storage key, or of another team's
 * process. Null elsewhere.
 */
export function newUser(): number | null {
  const first = Number(process.env.FIRST_SEPARATE_UID);
  return first ? first + (startedCount++ % MAX_USERS) : null;
}

/** Ends whatever a user has left running. The app does this itself, because those processes could stop a helper. */
export async function endProcessesOf(uid: number): Promise<void> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const left = await processesOf(uid);
    if (left.length === 0) return;
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has ended in the meantime.
      }
    }
    await new Promise((done) => setTimeout(done, PAUSE_MS));
  }
  console.error("A process could not be ended");
}

async function processesOf(uid: number): Promise<number[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const found = await Promise.all(
    pids.map(async (pid) => {
      const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
      const isEnded = /^State:\s+[ZX]/m.test(status);
      return !isEnded && status.match(/^Uid:\s+(\d+)/m)?.[1] === String(uid) ? Number(pid) : 0;
    }),
  );
  return found.filter(Boolean);
}
