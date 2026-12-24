"use client";

import { useState } from "react";

import { THEME_COOKIE } from "@/lib/site";

const YEAR_SECONDS = 365 * 24 * 60 * 60;

export function ThemeButton({ isDark }: { isDark: boolean }) {
  const [dark, setDark] = useState(isDark);

  function toggle() {
    const theme = dark ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=${YEAR_SECONDS}; samesite=strict`;
    setDark(!dark);
  }

  return (
    <button type="button" className="link-button" onClick={toggle}>
      {dark ? "Light mode" : "Dark mode"}
    </button>
  );
}
