import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { Writable } from "node:stream";

/** A pipe, because /proc exposes a process's initial environment to anything running as the same user. */
const SECRET_FD = 3;
const STARTUP_TIMEOUT_MS = 90_000;

const APP_UID = 1000;
/** Each worker and browser gets the next one. */
const FIRST_SEPARATE_UID = 10_000;
/** What the app needs to start and stop processes of the other users. They lose it before they run anything. */
const CAPABILITIES = "+setuid,+setgid,+kill";
const AS_APP = [
  "/usr/bin/setpriv",
  `--reuid=${APP_UID}`,
  `--regid=${APP_UID}`,
  "--clear-groups",
  `--inh-caps=-all,${CAPABILITIES}`,
  `--ambient-caps=-all,${CAPABILITIES}`,
];

export interface AppOptions {
  script: string;
  port: number;
  masterSecret: Buffer;
  /** Runs the app, its workers and its browser as separate unprivileged users. Needs root. */
  separateUsers: boolean;
  onExit: (code: number | null) => void;
}

/** Starts the web app on loopback with only the variables it needs. */
export async function startApp(options: AppOptions): Promise<ChildProcess> {
  const inherited = Object.entries(process.env).filter(([name]) =>
    /^(PATH|HOME|LANG|CHROMIUM_PATH|CD_.*|IDENTITY_.*)$/.test(name),
  );
  const [command, ...args] = options.separateUsers
    ? [...AS_APP, process.execPath, options.script]
    : [process.execPath, options.script];
  const child = spawn(command, args, {
    env: {
      ...Object.fromEntries(inherited),
      HOME: "/tmp",
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      HOSTNAME: "127.0.0.1",
      PORT: String(options.port),
      REDACTION_WORKER: path.join(path.dirname(options.script), "redaction-worker.js"),
      OCR_MODELS: path.join(path.dirname(options.script), "ocr-models"),
      CHECK_WORKER: path.join(path.dirname(options.script), "check-worker.js"),
      CD_SECRET_FD: String(SECRET_FD),
      ...(options.separateUsers && {
        FIRST_SEPARATE_UID: String(FIRST_SEPARATE_UID),
        CHROMIUM_PATH: "/usr/local/bin/portal-browser",
      }),
    },
    stdio: ["ignore", "inherit", "inherit", "pipe"],
  });
  (child.stdio[SECRET_FD] as Writable).end(options.masterSecret);
  child.once("exit", options.onExit);
  await waitUntilReady(options.port);
  return child;
}

async function waitUntilReady(port: number): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (response?.ok) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error("The app did not become ready");
}
