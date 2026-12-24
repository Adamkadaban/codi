import { fork, spawn } from "node:child_process";
import path from "node:path";

/** Set from outside, because on Linux a process can only lower the priority of threads it already has. */
const LOW_PRIORITY = ["/usr/bin/nice", "-n", "19"];

const MAX_WORKER_USERS = 50_000;
let startedCount = 0;

/**
 * Makes each worker a user of its own, which is only possible in the container. Whoever takes over a worker with a
 * hostile file still can't read the memory of the app, which holds the storage key, or of other teams' workers.
 */
function newWorkerUser(): string[] | null {
  const firstUid = Number(process.env.FIRST_WORKER_UID);
  if (!firstUid) return null;
  const uid = firstUid + (startedCount++ % MAX_WORKER_USERS);
  const drop = ["--clear-groups", "--inh-caps=-all", "--ambient-caps=-all", "--no-new-privs"];
  return ["/usr/bin/setpriv", `--reuid=${uid}`, `--regid=${uid}`, ...drop];
}

/** Ends whatever a worker may have left running. As its user, this can't reach any other process. */
async function endAllOf([command, ...user]: string[]): Promise<void> {
  const ending = spawn(command, [...user, "/bin/sh", "-c", "kill -9 -1"], {
    env: { NODE_ENV: process.env.NODE_ENV }, // not ours, which what is left could read
    stdio: "ignore",
  });
  await new Promise((done) => ending.once("close", done).once("error", done));
}

export interface WorkerScript {
  /** Set in the production image, where each worker is one bundled file. */
  environmentVariable: string;
  developmentPath: string;
  /** Yields the CPU to everything else. */
  lowPriority?: boolean;
}

type Message<Response> = { progress: number[] } | { response: Response };

/**
 * Sends one request to a fresh process and returns its one response, or null if it crashed, ran out of
 * time or was aborted. The process gets nothing but the request and `environment`, and never outlives the call.
 */
export async function runInWorker<Request extends object, Response>(
  script: WorkerScript,
  request: Request,
  timeoutMs: number,
  {
    environment = {},
    onProgress = () => undefined,
    signal,
  }: {
    environment?: Record<string, string>;
    onProgress?: (...progress: number[]) => void;
    signal?: AbortSignal;
  } = {},
): Promise<Response | null> {
  const file =
    process.env[script.environmentVariable] ??
    path.join(/* turbopackIgnore: true */ process.cwd(), script.developmentPath);
  const user = newWorkerUser();
  const [execPath, ...execArgv] = [
    ...(user ?? []),
    ...(script.lowPriority ? LOW_PRIORITY : []),
    process.execPath,
  ];
  const worker = fork(/* turbopackIgnore: true */ file, {
    serialization: "advanced",
    env: { ...environment, NODE_ENV: process.env.NODE_ENV },
    execPath,
    execArgv,
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Response | null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      worker.on("message", (message: Message<Response>) => {
        if ("response" in message) resolve(message.response);
        else onProgress(...message.progress);
      });
      worker.once("error", () => resolve(null));
      worker.once("exit", () => resolve(null));
      signal?.addEventListener("abort", () => resolve(null), { once: true });
      worker.send(request, (error) => error && resolve(null));
    });
  } finally {
    clearTimeout(timer);
    worker.kill("SIGKILL");
    if (user) await endAllOf(user);
  }
}

/** Answers the one request a worker process is started for. */
export function serveOnce<Request, Response>(
  handle: (request: Request, report: (...progress: number[]) => void) => Promise<Response>,
): void {
  process.once("message", (request: Request) => {
    const send = (message: Message<Response>) => process.send!(message);
    void handle(request, (...progress) => send({ progress })).then((response) =>
      send({ response }),
    );
  });
}
