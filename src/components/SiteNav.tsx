"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Shows only where this visitor can go: nobody reads the library before submitting. */
export function SiteNav({ hasDraft, canRead }: { hasDraft: boolean; canRead: boolean }) {
  const pathname = usePathname();
  const isNew = !hasDraft && !canRead;
  const links = [
    ...(hasDraft ? [{ href: "/review", label: "Draft" }] : []),
    ...(canRead ? [{ href: "/library", label: "Library" }] : []),
    ...(isNew ? [{ href: "/submit", label: "Upload" }] : []),
    ...(isNew ? [{ href: "/library", label: "Sign in" }] : []),
    { href: "/verify", label: "Verify" },
  ];
  return (
    <nav aria-label="Main">
      {links.map(({ href, label }) => (
        <Link key={href} href={href} aria-current={pathname.startsWith(href) ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
