import { fork } from "node:child_process";
import path from "node:path";

/** Set from outside, because on Linux a process can only lower the priority of threads it already has. */
const LOW_PRIORITY = { execPath: "/usr/bin/nice", execArgv: ["-n", "19", process.execPath] };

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
  const worker = fork(/* turbopackIgnore: true */ file, {
    serialization: "advanced",
    env: { ...environment, NODE_ENV: process.env.NODE_ENV },
    ...(script.lowPriority ? LOW_PRIORITY : { execArgv: [] }),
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
