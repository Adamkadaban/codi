import { useEffect, useState, type RefObject } from "react";

export interface SeenPages {
  count: number;
  firstMissing: number | null;
}

/** Notes which pages have been on screen, to help with long files. It proves nothing and blocks nothing. */
export function useSeenPages(container: RefObject<HTMLElement | null>, total: number): SeenPages {
  const [seen, setSeen] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    const pages = [...(container.current?.children ?? [])];
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter(({ isIntersecting }) => isIntersecting);
        if (visible.length === 0) return;
        const numbers = visible.map(({ target }) => pages.indexOf(target) + 1);
        setSeen((before) => new Set([...before, ...numbers]));
      },
      { rootMargin: "-45% 0px" },
    );
    pages.forEach((page) => observer.observe(page));
    return () => observer.disconnect();
  }, [container, total]);

  const missing = Array.from({ length: total }, (_, index) => index + 1).find(
    (page) => !seen.has(page),
  );
  return { count: seen.size, firstMissing: missing ?? null };
}
