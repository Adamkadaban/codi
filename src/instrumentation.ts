/** Completes submissions and releases that a restart interrupted. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production") return;
  const { getRuntime } = await import("@/lib/http/runtime");
  await getRuntime()
    .service.settle()
    .catch((error: unknown) => {
      // The site must still start; pages show what is wrong, and it is tried again later.
      console.error(
        "Could not finish pending work:",
        error instanceof Error ? error.message : "unknown",
      );
    });
}
