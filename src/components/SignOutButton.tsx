"use client";

import { useRouter } from "next/navigation";

import { callApi, forgetNewAccessKey } from "./api";

export function SignOutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="link-button"
      onClick={() => {
        forgetNewAccessKey();
        void callApi("/api/session", { method: "DELETE" }).finally(() => router.refresh());
      }}
    >
      Sign out
    </button>
  );
}
