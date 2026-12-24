import Link from "next/link";

import { ReleaseProgress } from "@/components/ReleaseProgress";
import { getPageSession } from "@/lib/http/page-session";
import { getRuntime } from "@/lib/http/runtime";

export default async function Home() {
  const { competition, service } = getRuntime();
  const [progress, session] = await Promise.all([service.progress(), getPageSession()]);
  const canRead = progress.isReleased || Boolean(session?.team.submittedAt);

  const fetchesFeedback = competition.documents.some(({ source }) => source === "portal");

  return (
    <div className="home">
      <div>
        <h1>Share CPTC reports and feedback across Globals teams</h1>
        <p>
          Upload your team&apos;s reports and presentation slides, review the automatic PII
          redactions, and submit. Teams that have submitted can read each other&apos;s documents
          immediately; once every Globals team on the roster submits, the archive becomes public.
        </p>
        <div className="actions">
          {canRead ? (
            <Link href="/library" className="button">
              View library
            </Link>
          ) : session?.team.draft ? (
            <Link href="/review" className="button">
              Continue reviewing draft
            </Link>
          ) : (
            <>
              <Link href="/submit" className="button">
                Upload documents
              </Link>
              <Link href="/library">Sign in</Link>
            </>
          )}
        </div>

        <section className="section">
          <h2>How it works</h2>
          <ol className="steps">
            <li>
              <strong>Authenticate with your CPTC portal login.</strong> The server verifies your
              team against the season roster
              {fetchesFeedback && " and downloads your scoring feedback"}.
            </li>
            <li>
              <strong>Review redacted pages.</strong> Emails, phone numbers, SSNs, and any names you
              list are redacted automatically from text and embedded images. Inspect each rendered
              page and add manual redactions where needed.
            </li>
            <li>
              <strong>Confirm submission.</strong> Submitted documents are attributed to your team
              and cannot be withdrawn.
            </li>
          </ol>
        </section>

        <section className="section">
          <h2>Remote attestation</h2>
          <p>
            The server runs inside an AMD SEV-SNP confidential container whose memory the host
            operator cannot read. A hardware-signed report covers the container image and TLS key.{" "}
            <Link href="/verify">Verify the server</Link> before entering portal credentials.
          </p>
        </section>
      </div>
      <ReleaseProgress progress={progress} />
    </div>
  );
}
