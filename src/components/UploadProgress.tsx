import { documentLabel } from "@/lib/labels";
import type { DocumentRequirement, DraftProgress } from "@/lib/types";

interface UploadProgressProps {
  progress: DraftProgress | null;
  requirements: DocumentRequirement[];
}

/** Blacks in one bar per file while its pages are read and redacted. */
export function UploadProgress({ progress, requirements }: UploadProgressProps) {
  const isReading = progress !== null && "page" in progress;
  const current = isReading
    ? requirements.findIndex((item) => documentLabel(item) === documentLabel(progress))
    : -1;
  return (
    <div className="split">
      <div>
        <h1>{isReading ? "Redacting documents" : "Uploading documents"}</h1>
        <p role="status">{describeStep(progress)} Keep this tab open.</p>
      </div>
      <ol className="uploads">
        {requirements.map((requirement, index) => {
          const isDone = isReading && index < current;
          const isCurrent = isReading && index === current;
          const share = isDone ? 1 : isCurrent ? progress.page / progress.pageCount : 0;
          return (
            <li key={documentLabel(requirement)} className={share === 0 ? "waiting" : undefined}>
              <span>{documentLabel(requirement)}</span>
              <span className="small">
                {isCurrent && `Page ${progress.page} of ${progress.pageCount}`}
                {isDone && "Done"}
              </span>
              <div className="bar">
                <span style={{ width: `${share * 100}%` }} />
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function describeStep(progress: DraftProgress | null): string {
  if (!progress) return "Authenticating with the CPTC portal.";
  if ("page" in progress) return "Rendering and redacting pages (about one second per page).";
  const { teamsAhead } = progress;
  return `${teamsAhead} ${teamsAhead === 1 ? "team is" : "teams are"} ahead in the redaction queue.`;
}
