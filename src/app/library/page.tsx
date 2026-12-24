import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { SignInForm } from "@/components/SignInForm";
import { SignOutButton } from "@/components/SignOutButton";
import { TeamKey } from "@/components/TeamKey";
import { getPageSession } from "@/lib/http/page-session";
import { getRuntime } from "@/lib/http/runtime";
import { documentLabel, fileSize } from "@/lib/labels";
import type { TeamDocuments } from "@/lib/submissions/service";
import type { DocumentRequirement } from "@/lib/types";

export const metadata: Metadata = { title: "Library" };

interface LibraryPageProps {
  searchParams: Promise<{ submitted?: string }>;
}

export default async function LibraryPage({ searchParams }: LibraryPageProps) {
  const { competition, service } = getRuntime();
  const [progress, session] = await Promise.all([service.progress(), getPageSession()]);

  if (session?.team.draft) redirect("/review");
  if (!session && !progress.isReleased) {
    return (
      <div className="split">
        <div>
          <h1>Sign in</h1>
          <p>
            Access your team&apos;s draft or view shared documents. If your team has not uploaded
            yet, start at <Link href="/submit">Upload</Link>.
          </p>
        </div>
        <SignInForm />
      </div>
    );
  }

  const teams = await service.listDocuments(session?.accessKey ?? null);
  const hasJustSubmitted = session && (await searchParams).submitted !== undefined;
  return (
    <>
      <h1>Library</h1>
      {hasJustSubmitted && (
        <p role="status">
          <strong>Submission recorded.</strong>{" "}
          {progress.isReleased
            ? "All teams have now submitted, so the archive is public."
            : "You now have access to submissions from other participating teams."}
        </p>
      )}
      <p className="muted">
        {progress.isReleased
          ? "All rostered teams have submitted. All documents are publicly accessible."
          : `${progress.submittedCount} of ${progress.teamCount} teams submitted. Documents become public once all ${progress.teamCount} teams have submitted.`}
      </p>
      {session && (
        <p>
          Signed in as {session.team.teamName}. <SignOutButton />
        </p>
      )}
      {session && <TeamKey />}
      <div className="section">
        <DocumentTable teams={teams} requirements={competition.documents} />
      </div>
    </>
  );
}

function DocumentTable({
  teams,
  requirements,
}: {
  teams: TeamDocuments[];
  requirements: DocumentRequirement[];
}) {
  return (
    <table className="stacked">
      <thead>
        <tr>
          <th scope="col">Team</th>
          {requirements.map((requirement) => (
            <th key={documentLabel(requirement)} scope="col">
              {documentLabel(requirement)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {teams.map(({ teamName, isOwn, documents }) => (
          <tr key={teamName}>
            <th scope="row">
              {teamName}
              {isOwn && <span className="note">Your team</span>}
            </th>
            {requirements.map((requirement) => {
              const label = documentLabel(requirement);
              const document = documents.find((item) => documentLabel(item) === label)!;
              return (
                <td key={label} data-label={label}>
                  <span>
                    <a href={`/api/documents/${document.id}`} target="_blank" rel="noreferrer">
                      View
                      <span className="visually-hidden">
                        {" "}
                        {teamName} {label}
                      </span>
                    </a>
                    <span className="note">{fileSize(document.sizeBytes)}</span>
                    {document.check?.verdict === "unsure" && (
                      <span className="note">Validation warning</span>
                    )}
                  </span>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
