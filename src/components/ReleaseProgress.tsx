import type { Progress } from "@/lib/submissions/service";

/** Displays overall roster submission progress without revealing which teams have submitted. */
export function ReleaseProgress({ progress }: { progress: Progress }) {
  const { submittedCount, teamCount, isReleased } = progress;
  const share = teamCount > 0 ? submittedCount / teamCount : 0;
  return (
    <section className="roster" aria-label="Submission progress">
      <h2>
        {isReleased
          ? "All teams have submitted"
          : `${submittedCount} of ${teamCount} teams submitted`}
      </h2>
      {/* An SVG, because the security policy blocks style attributes in HTML from the server. */}
      <svg className="bar" aria-hidden="true">
        <rect width={`${share * 100}%`} height="100%" />
      </svg>
      <p className="muted small">
        {isReleased
          ? "All submissions are publicly accessible."
          : "Documents remain restricted to participating teams until every rostered team submits."}
      </p>
    </section>
  );
}
