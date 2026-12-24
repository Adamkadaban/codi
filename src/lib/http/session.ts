import type { NextRequest, NextResponse } from "next/server";

export const ACCESS_COOKIE =
  process.env.NODE_ENV === "production" ? "__Host-cd-access" : "cd-access";
const MAX_AGE_SECONDS = 120 * 24 * 60 * 60;

export function readAccessKey(request: NextRequest): string | null {
  return request.cookies.get(ACCESS_COOKIE)?.value ?? null;
}

export function setAccessKey(response: NextResponse, accessKey: string): NextResponse {
  response.cookies.set(ACCESS_COOKIE, accessKey, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
  return response;
}

export function clearAccessKey(response: NextResponse): NextResponse {
  return setAccessKey(response, "");
}
