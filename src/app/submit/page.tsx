import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { SubmitForm } from "@/components/SubmitForm";
import { getPageSession } from "@/lib/http/page-session";
import { getRuntime } from "@/lib/http/runtime";

export const metadata: Metadata = { title: "Upload" };

export default async function SubmitPage() {
  const session = await getPageSession();
  if (session?.team.submittedAt) redirect("/library");
  if (session?.team.draft) redirect("/review");
  return <SubmitForm requirements={getRuntime().competition.documents} />;
}
