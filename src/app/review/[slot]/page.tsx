import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { FileEditor } from "@/components/FileEditor";
import { getPageSession } from "@/lib/http/page-session";
import { slotOf } from "@/lib/labels";

export const metadata: Metadata = { title: "Review document" };

export default async function FilePage({ params }: { params: Promise<{ slot: string }> }) {
  const [session, { slot }] = await Promise.all([getPageSession(), params]);
  const draft = session?.team.draft;
  if (!draft) redirect("/review");
  const index = draft.findIndex((document) => slotOf(document) === slot);
  if (index === -1) notFound();

  const inTurn = [...draft.slice(index + 1), ...draft.slice(0, index)];
  const next = inTurn.find(({ isReviewed }) => !isReviewed);
  return (
    <FileEditor
      key={draft[index].id}
      file={draft[index]}
      nextHref={next ? `/review/${slotOf(next)}` : "/review"}
    />
  );
}
