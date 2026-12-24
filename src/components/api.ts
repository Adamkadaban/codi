import type { DocumentMetadata, DraftProgress } from "@/lib/types";

const DROPPED = "The connection dropped. Check your network and try again.";
const SIGN_IN_ATTEMPTS = 4;
const FAILED = "Something went wrong. Try again.";

/** Calls the API and returns its body, throwing an Error with a message fit for display. */
export async function callApi<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(path, init).catch(() => {
    throw new Error(DROPPED);
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? FAILED);
  return body;
}

interface UploadLine {
  progress?: DraftProgress | null;
  accessKey?: string;
  error?: string;
}

/** Uploads a draft, remembers its new access key, and signs in with it. */
export async function uploadDraft(
  form: FormData,
  onProgress: (progress: DraftProgress) => void,
): Promise<void> {
  const { accessKey } = await upload("/api/submission", form, onProgress);
  if (!accessKey) throw new Error(FAILED);
  rememberNewAccessKey(accessKey); // first, because the old key has already stopped working
  await signIn(accessKey);
}

/** `hash` names the version to replace, so that a teammate's newer one isn't lost. */
export async function replaceFile(
  { id, sha256 }: DocumentMetadata,
  file: File,
  onProgress: (progress: DraftProgress) => void,
): Promise<void> {
  const form = new FormData();
  form.set("file", file);
  form.set("hash", sha256);
  await upload(`/api/submission/files/${id}`, form, onProgress);
}

/** Sends files and follows the progress lines of the answer until the last one, which is the result. */
async function upload(
  path: string,
  form: FormData,
  onProgress: (progress: DraftProgress) => void,
): Promise<UploadLine> {
  const response = await fetch(path, { method: "POST", body: form }).catch(() => {
    throw new Error(DROPPED);
  });
  if (!response.ok || !response.body) {
    const { error } = (await response.json().catch(() => ({}))) as UploadLine;
    throw new Error(error ?? FAILED);
  }
  for await (const line of readLines(response.body)) {
    if (line.error) throw new Error(line.error);
    if (line.progress) onProgress(line.progress);
    if (!("progress" in line)) return line;
  }
  throw new Error(DROPPED);
}

async function signIn(accessKey: string): Promise<void> {
  const body = JSON.stringify({ accessKey });
  for (let attempt = 1; ; attempt++) {
    try {
      await callApi("/api/session", { method: "POST", body });
      return;
    } catch {
      if (attempt === SIGN_IN_ATTEMPTS) {
        throw new Error(
          `Your files are saved, but signing in failed. Choose "Sign in" and enter this team key: ${accessKey}`,
        );
      }
      await new Promise((done) => setTimeout(done, attempt * 1000));
    }
  }
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<UploadLine> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read().catch(() => {
      throw new Error(DROPPED);
    });
    if (done) return;
    const lines = (text + decoder.decode(value, { stream: true })).split("\n");
    text = lines.pop()!;
    for (const line of lines) yield JSON.parse(line) as UploadLine;
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : FAILED;
}

const ACCESS_KEY_SLOT = "new-access-key";

export function rememberNewAccessKey(accessKey: string): void {
  sessionStorage.setItem(ACCESS_KEY_SLOT, accessKey);
}

export function readNewAccessKey(): string | null {
  return sessionStorage.getItem(ACCESS_KEY_SLOT);
}

export function forgetNewAccessKey(): void {
  sessionStorage.removeItem(ACCESS_KEY_SLOT);
}
