/**
 * Logs where something unexpected happened, but not its message: the operator can read the log, and a message may
 * quote what a team uploaded or typed.
 */
export function logFailure(what: string, error: unknown): void {
  const name = error instanceof Error ? error.name : typeof error;
  const places = error instanceof Error ? placesOf(error) : [];
  console.error([`${what}: ${name}`, ...places].join("\n"));
}

/** A stack starts with the message, and a line of that can look like a place. */
function placesOf({ stack = "", message }: Error): string[] {
  const end = stack.indexOf(message);
  if (end === -1) return [];
  const lines = stack.slice(end + message.length).split("\n");
  return lines.filter((line) => /^\s+at /.test(line));
}
