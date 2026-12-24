import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ReviewDraft } from "@/components/ReviewDraft";
import { TeamKey } from "@/components/TeamKey";
import { getPageSession } from "@/lib/http/page-session";
import { getRuntime } from "@/lib/http/runtime";

export const metadata: Metadata = { title: "Review draft" };

export default async function ReviewPage() {
  const session = await getPageSession();
  if (!session) redirect("/submit");
  if (!session.team.draft) redirect("/library");

  const { competition, service } = getRuntime();
  const { submittedCount, teamCount } = await service.progress();
  return (
    <>
      <h1>{session.team.teamName}&apos;s draft</h1>
      <p>
        This draft is visible only to your team. Review every document before submitting; progress
        is saved automatically.
      </p>
      <TeamKey />
      <ReviewDraft
        documents={session.team.draft}
        requirements={competition.documents}
        isLastTeam={submittedCount === teamCount - 1}
      />
    </>
  );
}
