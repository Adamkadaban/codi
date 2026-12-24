import type { DocumentRequirement, SlotId } from "./types.ts";

const STAGES = { regional: "Regional", globals: "Globals" } as const;
const TYPES = {
  report: "report",
  presentation: "presentation",
  "scoring-feedback": "feedback",
} as const;

export function documentLabel({
  stage,
  type,
}: Pick<DocumentRequirement, "stage" | "type">): string {
  return `${STAGES[stage]} ${TYPES[type]}`;
}

/** Identifies a kind of document, in forms and addresses. */
export function slotOf({ stage, type }: Pick<DocumentRequirement, "stage" | "type">): SlotId {
  return `${stage}-${type}`;
}

export function fileSize(bytes: number): string {
  const megabytes = bytes / 1024 / 1024;
  return megabytes >= 0.95 ? `${megabytes.toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}
