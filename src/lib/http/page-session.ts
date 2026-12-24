import { cookies } from "next/headers";

import { isUserFacing } from "../errors.ts";
import type { TeamView } from "../submissions/service.ts";
import { getRuntime } from "./runtime.ts";
import { ACCESS_COOKIE } from "./session.ts";

export interface PageSession {
  accessKey: string;
  team: TeamView;
}

/** Resolves the signed-in team for a server-rendered page, or null when signed out. */
export async function getPageSession(): Promise<PageSession | null> {
  const accessKey = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!accessKey) return null;
  try {
    return { accessKey, team: await getRuntime().service.viewTeam(accessKey) };
  } catch (error) {
    if (isUserFacing(error) && error.status === 403) return null;
    throw error;
  }
}
