import { NextResponse } from "next/server";

import { isUserFacing } from "../errors.ts";
import { logFailure } from "../log.ts";

/** Runs a route handler, turning expected failures into JSON and hiding everything else. */
export async function respond(handler: () => Promise<Response>): Promise<Response> {
  try {
    const response = await handler();
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    const { message, status } = describe(error);
    const headers = { "Cache-Control": "no-store" };
    return NextResponse.json({ error: message }, { status, headers });
  }
}

/** Azure drops connections that are silent for four minutes. */
const KEEP_ALIVE_MS = 20_000;

/**
 * Answers a request that takes minutes with one JSON object per line: any number of `progress` lines, then
 * the result or an `error`. The signal aborts when the visitor leaves.
 */
export function respondWithProgress<Progress>(
  handler: (onProgress: (progress: Progress) => void, signal: AbortSignal) => Promise<object>,
): Response {
  const encoder = new TextEncoder();
  const visitor = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let latest: object = { progress: null };
      const send = (line: object) => {
        if (!visitor.signal.aborted)
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      };
      timer = setInterval(() => send(latest), KEEP_ALIVE_MS);
      try {
        send(
          await handler((progress) => {
            latest = { progress };
            send(latest);
          }, visitor.signal),
        );
      } catch (error) {
        if (!visitor.signal.aborted) send({ error: describe(error).message });
      }
      clearInterval(timer);
      if (!visitor.signal.aborted) controller.close();
    },
    cancel() {
      visitor.abort();
      clearInterval(timer);
    },
  });
  // Compression would hold lines back until there are enough of them.
  const headers = {
    "Content-Type": "application/x-ndjson",
    "Cache-Control": "no-store, no-transform",
  };
  return new Response(body, { headers });
}

function describe(error: unknown): { message: string; status: number } {
  if (isUserFacing(error)) return error;
  logFailure("Unexpected error", error);
  return { message: "Something went wrong on our side.", status: 500 };
}
