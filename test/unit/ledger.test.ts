import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "@/lib/config";
import { KeyVaultLedger } from "@/lib/ledger/key-vault-store";
import { LocalLedger } from "@/lib/ledger/local-store";
import type { LedgerRecord, LedgerStore } from "@/lib/ledger/store";
import { SubmissionLedger } from "@/lib/ledger/submission-ledger";
import type { ManagedIdentity } from "@/lib/storage/managed-identity";
import { LocalStorage } from "@/lib/storage/local";
import { SubmissionService } from "@/lib/submissions/service";

import { makePdf } from "../support/documents";
import { fakeRedactor } from "../support/redactor";

const REFUSAL = /does not match the submission ledger/;

let root: string;
let pdf: Buffer;

/** Starts the same approved code, with the same key and the same ledger, on some copy of the storage. */
function start(storage: string, ledger: LedgerStore = new LocalLedger(root)): SubmissionService {
  return new SubmissionService({
    config: loadConfig("demo"),
    portal: async ({ username }) => ({
      teamNames: [`Team ${username}`],
      feedback: [
        { stage: "regional", data: pdf },
        { stage: "globals", data: pdf },
      ],
    }),
    redactor: fakeRedactor,
    checker: async () => ({ verdict: "ok", reason: "", names: [] }),
    storage: new LocalStorage(path.join(root, storage)),
    ledger,
    draftLog: (teamId) => new LocalLedger(root, `draft-${teamId}`),
    master: Buffer.alloc(32, 1),
  });
}

async function draft(service: SubmissionService, username: string) {
  const { accessKey } = await service.createDraft({
    credentials: { username, password: "x" },
    uploads: { "regional-report": pdf, "globals-report": pdf, "globals-presentation": pdf },
    terms: [],
  });
  const documents = await vi.waitFor(async () => {
    const team = await service.viewTeam(accessKey);
    expect(team.draft!.every(({ check }) => check)).toBe(true);
    return team.draft;
  });
  for (const { id, sha256 } of documents!) {
    await service.markReviewed(accessKey, id, sha256, true);
  }
  const confirm = (target = service) =>
    target.confirmDraft(accessKey, {
      hashes: documents!.map(({ sha256 }) => sha256),
      expectsRelease: true,
    });
  return { accessKey, confirm };
}

async function submit(service: SubmissionService, username: string): Promise<string> {
  const { accessKey, confirm } = await draft(service, username);
  await confirm();
  return accessKey;
}

const copyStorage = (from: string, to: string) =>
  cp(path.join(root, from), path.join(root, to), { recursive: true });

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "cd-ledger-"));
  pdf ??= await makePdf("Report", ["Findings"]);
});

afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));

describe("a second copy of the site", () => {
  it("cannot be used to read early without the real site finding out", async () => {
    const real = start("real");
    const alpha = await submit(real, "Alpha");
    await copyStorage("real", "copy");

    const copy = start("copy");
    const operator = await submit(copy, "Beta");
    await expect(copy.listDocuments(operator)).resolves.toHaveLength(2);

    const realAfterRestart = start("real");
    await expect(realAfterRestart.listDocuments(alpha)).rejects.toThrow(REFUSAL);
    expect(await realAfterRestart.findProblem()).toMatch(REFUSAL);
    await expect(draft(realAfterRestart, "Gamma")).rejects.toThrow(REFUSAL);
  });

  it("is noticed by a site that is already running, within a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const real = start("real");
      const alpha = await submit(real, "Alpha");
      await copyStorage("real", "copy");
      await submit(start("copy"), "Beta");
      vi.advanceTimersByTime(61_000);
      await expect(real.listDocuments(alpha)).rejects.toThrow(REFUSAL);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops working itself once the real site moves on", async () => {
    const real = start("real");
    await submit(real, "Alpha");
    await copyStorage("real", "copy");
    await submit(real, "Beta");
    await expect(draft(start("copy"), "Gamma")).rejects.toThrow(REFUSAL);
  });

  it("is refused when old storage is put back under a running site", async () => {
    const real = start("real");
    const alpha = await submit(real, "Alpha");
    await copyStorage("real", "backup");
    await submit(real, "Beta");
    await rm(path.join(root, "real"), { recursive: true });
    await copyStorage("backup", "real");
    await expect(real.listDocuments(alpha)).rejects.toThrow(REFUSAL);
  });

  it("cannot swap in different documents for a team that already submitted", async () => {
    const real = start("real");
    await copyStorage("real", "copy").catch(() => undefined);
    const first = await draft(real, "Alpha");
    await first.confirm();
    pdf = await makePdf("Report", ["Something else"]);
    await expect(submit(start("copy"), "Alpha")).rejects.toThrow(REFUSAL);
  });
});

describe("interrupted submissions", () => {
  it("unlock nothing until the ledger has them, then finish by themselves", async () => {
    const working = start("real");
    const alpha = await submit(working, "Alpha");
    const beta = await draft(working, "Beta");

    const offline = new LocalLedger(root);
    offline.append = () => Promise.reject(new Error("vault outage"));
    const unlucky = start("real", offline);
    await expect(beta.confirm(unlucky)).rejects.toThrow("vault outage");
    await expect(unlucky.listDocuments(beta.accessKey)).rejects.toThrow("vault outage");
    expect((await unlucky.progress()).submittedCount).toBe(1);

    const restarted = start("real");
    await restarted.settle();
    expect((await restarted.progress()).submittedCount).toBe(2);
    await expect(restarted.listDocuments(alpha)).resolves.toHaveLength(2);
  });

  it("do not raise a false alarm while other teams are reading", async () => {
    const service = start("real");
    const alpha = await submit(service, "Alpha");
    const { confirm } = await draft(service, "Beta");
    const reads = Array.from({ length: 20 }, () => service.listDocuments(alpha));
    await expect(Promise.all([confirm(), ...reads])).resolves.toBeDefined();
  });

  it("do not raise a false alarm when a slow answer arrives after a newer one", async () => {
    const store = new LocalLedger(root);
    const read = store.read.bind(store);
    store.read = async () => {
      store.read = read;
      const outdated = await read();
      await new Promise((done) => setTimeout(done, 200));
      return outdated;
    };
    const ledger = new SubmissionLedger(store, Buffer.alloc(32, 1));
    await Promise.all([ledger.record("alpha", []), ledger.record("beta", [])]);
    expect(ledger.has("alpha") && ledger.has("beta")).toBe(true);
  });
});

describe("interference with the ledger", () => {
  const ledgerFile = () => path.join(root, "ledger.jsonl");
  const tamper = async (change: (records: LedgerRecord[]) => LedgerRecord[]) => {
    const lines = (await readFile(ledgerFile(), "utf8")).split("\n").filter(Boolean);
    const records = change(lines.map((line) => JSON.parse(line) as LedgerRecord));
    await writeFile(ledgerFile(), records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  };

  it.each<[string, (records: LedgerRecord[]) => LedgerRecord[]]>([
    [
      "disabled",
      (records) => records.map((record) => ({ ...record, enabled: false, value: null })),
    ],
    ["forged", (records) => [...records, { id: "x", enabled: true, value: "Zm9yZ2Vk" }]],
    ["erased", () => []],
  ])("is refused when records are %s", async (_how, change) => {
    const alpha = await submit(start("real"), "Alpha");
    await tamper(change);
    await expect(start("real").listDocuments(alpha)).rejects.toThrow(REFUSAL);
  });
});

describe("KeyVaultLedger", () => {
  const identity = { getToken: async () => ({ token: "t" }) } as unknown as ManagedIdentity;
  const version = (recoveryLevel: string, recoverableDays: number) => ({
    id: "https://vault.vault.azure.net/secrets/submission-ledger/1",
    value: "entry",
    attributes: { enabled: true, recoveryLevel, recoverableDays },
  });
  const respondWith = (item: ReturnType<typeof version>) =>
    vi.stubGlobal("fetch", async (url: URL) =>
      Response.json(url.pathname.endsWith("/versions") ? { value: [item], nextLink: null } : item),
    );
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["CustomizedRecoverable+Purgeable", 90],
    ["CustomizedRecoverable", 7],
  ])("refuses a vault the operator could erase (%s, %i days)", async (level, days) => {
    respondWith(version(level, days));
    await expect(new KeyVaultLedger("vault", identity, false).read()).rejects.toThrow(/erased/);
    await expect(new KeyVaultLedger("vault", identity, true).read()).resolves.toHaveLength(1);
  });

  it("keeps a confirmed submission through a Key Vault outage and says so", async () => {
    const { confirm } = await draft(start("real"), "Alpha");
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    const offline = start("real", new KeyVaultLedger("vault", identity, false));
    await expect(confirm(offline)).rejects.toThrow("your submission is saved");
    expect(await offline.findProblem()).toContain("your submission is saved");
    vi.unstubAllGlobals();
    const restored = start("real");
    await restored.settle();
    expect((await restored.progress()).submittedCount).toBe(1);
  });

  it("accepts a purge-protected vault, as Azure describes it", async () => {
    respondWith(version("Recoverable", 90));
    await expect(new KeyVaultLedger("vault", identity, false).read()).resolves.toEqual([
      { id: version("", 0).id, enabled: true, value: "entry" },
    ]);
  });
});
