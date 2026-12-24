import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";

import { ServerWarning } from "@/components/ServerWarning";
import { SiteNav } from "@/components/SiteNav";
import { ThemeButton } from "@/components/ThemeButton";
import { getPageSession } from "@/lib/http/page-session";
import { getRuntime } from "@/lib/http/runtime";
import { REPOSITORY, THEME_COOKIE } from "@/lib/site";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Codi", template: "%s | Codi" },
  description:
    "Shared archive for CPTC Globals teams to exchange redacted reports, presentations, and scoring feedback.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

/** Every page depends on the request: the session, and the per-request CSP nonce. */
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { service } = getRuntime();
  const [session, problem, progress, theme] = await Promise.all([
    getPageSession(),
    service.findProblem(),
    service.progress(),
    cookies().then((jar) => jar.get(THEME_COOKIE)?.value),
  ]);
  const isDark = theme === "dark";
  return (
    <html lang="en" data-theme={isDark ? "dark" : undefined}>
      <body suppressHydrationWarning>
        <ServerWarning />
        <header className="site-header">
          <Link href="/" className="site-name">
            Codi
          </Link>
          <SiteNav
            hasDraft={Boolean(session?.team.draft)}
            canRead={progress.isReleased || Boolean(session?.team.submittedAt)}
          />
        </header>
        <main>
          {problem ? (
            <p role="alert" className="error">
              {problem}
            </p>
          ) : (
            children
          )}
        </main>
        <footer className="site-footer">
          <span>Not affiliated with CPTC</span>
          <a href={REPOSITORY}>Source code</a>
          <ThemeButton isDark={isDark} />
        </footer>
      </body>
    </html>
  );
}
