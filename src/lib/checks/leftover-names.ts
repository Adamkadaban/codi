import type { Names } from "./document-check.ts";
import type { Client } from "./verdict.ts";
import { mentions } from "./verdict.ts";

/** Keeps only names that really occur in the text, because a small model sometimes invents or mislabels them. */
export function leftoverNames(pages: string[], client: Client | null, names: Names): string[] {
  const text = pages.join("\n");
  const isClient = (name: string) =>
    client !== null &&
    [client.name, ...client.aliases].some(
      (alias) => mentions(alias, name) || mentions(name, alias),
    );
  const keep = (list: string[]) =>
    [
      ...new Set(
        list.map((name) => name.replace(/\s+/g, " ").replace(/^[\s.,;:]+|[\s.,;:]+$/g, "")),
      ),
    ].filter((name) => !/[\d@\\/_]/.test(name) && !isClient(name) && mentions(text, name) > 0);
  return [...new Set([...keep(names.people).filter(isFullName), ...keep(names.schools)])];
}

function isFullName(name: string): boolean {
  const words = name.split(/\s+/);
  return (
    words.length >= 2 &&
    words.length <= 5 &&
    words.every((word) => /^(?:\p{Lu}|(?:de|van|von|da|bin|al|el)\b)/u.test(word))
  );
}
