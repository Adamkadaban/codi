import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "@/lib/config";
import { PortalAuthError } from "@/lib/errors";
import { LocalLedger } from "@/lib/ledger/local-store";
import { WriteConflictError } from "@/lib/storage/backend";
import { LocalStorage } from "@/lib/storage/local";
import {
  SubmissionService,
  type ServiceDependencies,
  type SubmissionInput,
} from "@/lib/submissions/service";
import type { DocumentCheck, DocumentMetadata, PortalCredentials, PortalResult } from "@/lib/types";

import { makePdf } from "../support/documents";
import { fakeRedactor } from "../support/redactor";

const TEAM_OF: Record<string, string> = {
  alpha: "Team Alpha",
  alphaTeammate: "  team   ALPHA ",
  beta: "Team Beta",
  gamma: "Team Gamma",
  outsider: "Team Omega",
};

let directory: string;
let pdf: Buffer;
let service: SubmissionService;

async function portal({ username, password }: PortalCredentials): Promise<PortalResult> {
  if (password !== "correct") throw new PortalAuthError("rejected");
  return {
    teamNames: [TEAM_OF[username]],
    feedback: [
      { stage: "regional", data: pdf },
      { stage: "globals", data: pdf },
    ],
  };
}

const looksRight: DocumentCheck = { verdict: "ok", reason: "Looks right.", names: [] };

function createService(overrides: Partial<ServiceDependencies> = {}): SubmissionService {
  return new SubmissionService({
    config: loadConfig("demo"),
    portal,
    redactor: fakeRedactor,
    checker: async () => looksRight,
    storage: new LocalStorage(directory),
    ledger: new LocalLedger(directory),
    draftLog: (teamId) => new LocalLedger(directory, `draft-${teamId}`),
    master: Buffer.alloc(32, 1),
    ...overrides,
  });
}

/** Waits for the background checks, as the review page does by asking again. */
async function waitForChecks(accessKey: string, target = service): Promise<DocumentMetadata[]> {
  return vi.waitFor(async () => {
    const { draft } = await target.viewTeam(accessKey);
    expect(draft!.every(({ check }) => check)).toBe(true);
    return draft!;
  });
}

function input(username: string, password = "correct"): SubmissionInput {
  return {
    credentials: { username, password },
    uploads: {
      "regional-report": pdf,
      "globals-report": pdf,
      "globals-presentation": pdf,
    },
    terms: [],
  };
}

async function markAllReviewed(accessKey: string, target = service): Promise<void> {
  for (const { id, sha256 } of (await target.viewTeam(accessKey)).draft!) {
    await target.markReviewed(accessKey, id, sha256, true);
  }
}

async function confirm(accessKey: string, expectsRelease = true, target = service): Promise<void> {
  const hashes = (await waitForChecks(accessKey, target)).map(({ sha256 }) => sha256);
  await markAllReviewed(accessKey, target);
  await target.confirmDraft(accessKey, { hashes, expectsRelease });
}

async function submit(username: string): Promise<string> {
  const { accessKey } = await service.createDraft(input(username));
  await confirm(accessKey);
  return accessKey;
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "cd-service-"));
  pdf ??= await makePdf("Report", ["Contact jordan@school.edu"]);
  service = createService();
});

afterEach(() => rm(directory, { recursive: true, force: true, maxRetries: 10 }));

describe("identity", () => {
  it("gives nothing to someone who knows a username but not the password", async () => {
    const victim = await submit("alpha");
    await expect(service.createDraft(input("alpha", "guess"))).rejects.toThrow("rejected");
    await expect(service.recoverAccess({ username: "alpha", password: "guess" })).rejects.toThrow(
      "rejected",
    );
    await expect(service.viewTeam(victim)).resolves.toMatchObject({ teamName: "Team Alpha" });
  });

  it("stops password guessing for one account without affecting others", async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      await expect(service.createDraft(input("alpha", "guess"))).rejects.toThrow("rejected");
    }
    await expect(service.createDraft(input("alpha"))).rejects.toThrow(/Too many failed/);
    await expect(service.createDraft(input("beta"))).resolves.toBeDefined();
  });

  it("forgets sign-ins whose visitors left, so that they can't keep others out", async () => {
    let release: () => void = () => undefined;
    const signals: (AbortSignal | undefined)[] = [];
    service = createService({
      portal: async (login, signal) => {
        signals.push(signal);
        if (login.username === "beta") await new Promise<void>((done) => (release = done));
        return portal(login);
      },
    });
    const visitor = new AbortController();
    const slow = service.recoverAccess({ username: "beta", password: "correct" }, visitor.signal);
    const waiting = Array.from({ length: 29 }, () =>
      service.recoverAccess({ username: "junk", password: "x" }, visitor.signal),
    );
    await expect(service.createDraft(input("alpha"))).rejects.toThrow(/Several teams/);
    visitor.abort();
    release();
    await Promise.allSettled([slow, ...waiting]);
    await expect(service.createDraft(input("alpha"))).resolves.toBeDefined();
    expect(signals.filter(Boolean)).toHaveLength(1);
  });

  it("counts teammates with separate accounts as one team, so release cannot be forced early", async () => {
    await submit("alpha");
    await expect(service.createDraft(input("alphaTeammate"))).rejects.toThrow(/already submitted/);
    expect((await service.progress()).submittedCount).toBe(1);
  });

  it("picks the team on the roster from an account with several, unless two are", async () => {
    const listing = (teamNames: string[]) =>
      createService({ portal: async (login) => ({ ...(await portal(login)), teamNames }) });
    const { accessKey } = await listing(["Team Alpha B", "team alpha"]).createDraft(input("alpha"));
    expect((await service.viewTeam(accessKey)).teamName).toBe("Team Alpha");
    await expect(listing(["Team Alpha", "Team Beta"]).createDraft(input("alpha"))).rejects.toThrow(
      /Team Alpha and Team Beta/,
    );
  });

  it("turns away teams that are not on the roster", async () => {
    await expect(service.createDraft(input("outsider"))).rejects.toThrow(/not one of/);
  });

  it("replaces a lost access key and revokes the old one", async () => {
    const lost = await submit("alpha");
    const { accessKey } = await service.recoverAccess({ username: "alpha", password: "correct" });
    await expect(service.viewTeam(lost)).rejects.toThrow(/not valid/);
    await expect(service.listDocuments(accessKey)).resolves.toHaveLength(1);
  });
});

describe("exchange", () => {
  it("requires every document", async () => {
    const incomplete = input("alpha");
    delete incomplete.uploads["regional-report"];
    await expect(service.createDraft(incomplete)).rejects.toThrow("Add your regional report.");
  });

  it("keeps a draft private and does not let its owner read others until it is final", async () => {
    const alpha = await submit("alpha");
    const { accessKey: beta } = await service.createDraft(input("beta"));
    const [draftDocument] = (await service.viewTeam(beta)).draft!;
    const [{ documents: alphaDocuments }] = await service.listDocuments(alpha);

    await expect(service.listDocuments(beta)).rejects.toThrow(/Submit your own/);
    await expect(service.openDocument(beta, alphaDocuments[0].id)).rejects.toThrow(/not exist/);
    await expect(service.openDocument(alpha, draftDocument.id)).rejects.toThrow(/not exist/);
    await expect(service.openDocument(beta, draftDocument.id)).resolves.toBeDefined();

    await confirm(beta, false);
    await expect(service.openDocument(beta, alphaDocuments[0].id)).resolves.toBeDefined();
  });

  it("only submits the draft that was reviewed, not one that replaced it in another tab", async () => {
    const reviewed = await service.viewTeam((await service.createDraft(input("alpha"))).accessKey);
    const changed = input("alpha");
    changed.uploads["globals-report"] = Buffer.from("another report");
    const { accessKey } = await service.createDraft(changed);
    const hashes = reviewed.draft!.map(({ sha256 }) => sha256);
    await expect(
      service.confirmDraft(accessKey, { hashes, expectsRelease: false }),
    ).rejects.toThrow(/changed since/);
    expect((await service.progress()).submittedCount).toBe(0);
  });

  it("keeps the new files when storage saves the draft but the reply is lost", async () => {
    const flaky = new LocalStorage(directory);
    const write = flaky.write.bind(flaky);
    let lost = false;
    flaky.write = async (blobPath, data, condition) => {
      await write(blobPath, data, condition);
      if (blobPath === "state" && !lost) {
        lost = true;
        throw new WriteConflictError(blobPath);
      }
    };
    const unlucky = createService({ storage: flaky });
    const { accessKey } = await unlucky.createDraft(input("alpha"));
    for (const { id } of (await unlucky.viewTeam(accessKey)).draft!) {
      await expect(unlucky.openDocument(accessKey, id)).resolves.toBeDefined();
    }
  });

  it("deletes replaced and discarded drafts from storage", async () => {
    await service.createDraft(input("alpha"));
    const { accessKey } = await service.createDraft(input("alpha"));
    const stored = () => readdir(path.join(directory, "private/documents"), { recursive: true });
    expect((await stored()).filter((name) => /\/[\w-]+$/.test(name))).toHaveLength(5);
    await service.discardDraft(accessKey);
    expect((await stored()).filter((name) => name.includes("/"))).toHaveLength(0);
  });

  it("does not lose a submission when teams confirm at the same moment", async () => {
    const drafts = [];
    for (const team of ["alpha", "beta", "gamma"]) {
      drafts.push((await service.createDraft(input(team))).accessKey);
    }
    await Promise.all(drafts.map((accessKey) => confirm(accessKey)));
    expect(await service.progress()).toMatchObject({ submittedCount: 3, isReleased: true });
  });

  it("stores nothing readable before release", async () => {
    await submit("alpha");
    const names = await readdir(path.join(directory, "private"), {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of names.filter((item) => item.isFile())) {
      const data = await readFile(path.join(entry.parentPath, entry.name));
      expect(data.includes("%PDF") || data.includes("Team Alpha")).toBe(false);
    }
  });

  it("keeps the old draft and key when a team leaves during a new upload", async () => {
    const { accessKey } = await service.createDraft(input("alpha"));
    const before = await waitForChecks(accessKey);
    const visitor = new AbortController();
    const abandoned = service.createDraft(input("alpha"), {
      onProgress: () => visitor.abort(),
      signal: visitor.signal,
    });
    await expect(abandoned).rejects.toThrow();
    const { draft } = await service.viewTeam(accessKey);
    expect(draft!.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
  });
});

describe("release", () => {
  it("publishes everything once the last team submits, and then needs no key", async () => {
    await submit("alpha");
    await submit("beta");
    await expect(service.listDocuments(null)).rejects.toThrow();
    await expect(readdir(path.join(directory, "public"))).rejects.toThrow();

    await submit("gamma");
    const teams = await service.listDocuments(null);
    expect(teams.map(({ teamName }) => teamName)).toEqual([
      "Team Alpha",
      "Team Beta",
      "Team Gamma",
    ]);
    const manifest = JSON.parse(
      await readFile(path.join(directory, "public/manifest.json"), "utf8"),
    );
    expect(manifest.documents).toHaveLength(15);
    expect(await readdir(path.join(directory, "public/team-alpha"))).toHaveLength(5);
  });

  it("does not let the last team publish everything without having been told", async () => {
    await submit("alpha");
    const { accessKey } = await service.createDraft(input("gamma"));
    await submit("beta");
    await expect(confirm(accessKey, false)).rejects.toThrow(/now the last/);
    expect(await service.progress()).toMatchObject({ submittedCount: 2, isReleased: false });
    await confirm(accessKey);
    expect((await service.progress()).isReleased).toBe(true);
  });

  it("finishes a release that was interrupted by a restart", async () => {
    await submit("alpha");
    await submit("beta");
    const { accessKey } = await service.createDraft(input("gamma"));
    const failing = new LocalStorage(directory);
    failing.publish = () => Promise.reject(new Error("storage outage"));
    const interrupted = createService({ storage: failing });
    await expect(confirm(accessKey, true, interrupted)).rejects.toThrow("storage outage");
    expect((await service.progress()).isReleased).toBe(false);

    const restarted = createService();
    await restarted.settle();
    expect((await restarted.progress()).isReleased).toBe(true);
  });
});

describe("reviewing a draft", () => {
  const namedJordan: DocumentCheck = { ...looksRight, names: ["Jordan Rivera"] };
  const blackOut = (terms: string[]) => ({ areas: [], terms });

  it("is remembered across restarts, for everyone on the team, until the file changes", async () => {
    const { accessKey } = await service.createDraft(input("alpha"));
    const [first] = await waitForChecks(accessKey);
    await service.markReviewed(accessKey, first.id, first.sha256, true);

    const restarted = createService();
    expect((await restarted.viewTeam(accessKey)).draft![0].isReviewed).toBe(true);
    const edits = blackOut(["Jordan Rivera"]);
    const edited = await restarted.editDocument(accessKey, first.id, first.sha256, edits);
    expect(edited.document).toMatchObject({ id: first.id, isReviewed: false, redactionCount: 1 });
  });

  it("must be finished for every file before submitting", async () => {
    const { accessKey } = await service.createDraft(input("alpha"));
    const hashes = (await waitForChecks(accessKey)).map(({ sha256 }) => sha256);
    await expect(
      service.confirmDraft(accessKey, { hashes, expectsRelease: false }),
    ).rejects.toThrow("Check every file");
  });

  it("drops names from the list once they are blacked out", async () => {
    service = createService({ checker: async () => namedJordan });
    const { accessKey } = await service.createDraft(input("alpha"));
    const [first] = await waitForChecks(accessKey);
    expect(first.check!.names).toEqual(["Jordan Rivera"]);
    await service.editDocument(accessKey, first.id, first.sha256, blackOut(["Jordan Rivera"]));
    expect((await waitForChecks(accessKey))[0].check!.names).toEqual([]);
  });

  it("does not bring a name back when the check was running during the edit", async () => {
    let finish: () => void = () => undefined;
    const started = new Promise<void>((begin) => {
      service = createService({
        checker: () =>
          new Promise((done) => {
            begin();
            finish = () => done(namedJordan);
          }),
      });
    });
    const { accessKey } = await service.createDraft(input("alpha"));
    await started;
    const [first] = (await service.viewTeam(accessKey)).draft!;
    await service.editDocument(accessKey, first.id, first.sha256, blackOut(["Jordan Rivera"]));
    finish();
    await vi.waitFor(async () => {
      expect((await service.viewTeam(accessKey)).draft![0].check?.names).toEqual([]);
    });
  });

  it("refuses to edit a version that a teammate has changed", async () => {
    const { accessKey } = await service.createDraft(input("alpha"));
    const [first] = await waitForChecks(accessKey);
    const edit = () =>
      service.editDocument(accessKey, first.id, first.sha256, blackOut(["Jordan Rivera"]));
    const results = await Promise.allSettled([edit(), edit()]);
    // Either one may win.
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find(({ status }) => status === "rejected")).toMatchObject({
      reason: { message: expect.stringMatching(/changed this file/) },
    });
    await expect(service.markReviewed(accessKey, first.id, first.sha256, true)).rejects.toThrow(
      /changed this file/,
    );
  });

  it("replaces one uploaded file and keeps the others", async () => {
    const { accessKey } = await service.createDraft({ ...input("alpha"), terms: ["Jordan"] });
    const before = await waitForChecks(accessKey);
    const report = before.find(({ type }) => type === "report")!;
    await service.replaceDocument(accessKey, report.id, report.sha256, Buffer.from("another"));
    const after = await waitForChecks(accessKey);
    expect(after.filter(({ id }) => !before.some((old) => old.id === id))).toHaveLength(1);
    expect(after.map(({ type }) => type)).toEqual(before.map(({ type }) => type));
    const feedback = before.find(({ type }) => type === "scoring-feedback")!;
    await expect(
      service.replaceDocument(accessKey, feedback.id, feedback.sha256, pdf),
    ).rejects.toThrow(/portal/);
  });

  it("blacks out names that were added later in a replaced file, too", async () => {
    const redact = vi.fn(fakeRedactor.redact);
    service = createService({ redactor: { ...fakeRedactor, redact } });
    const { accessKey } = await service.createDraft({ ...input("alpha"), terms: ["Lee"] });
    const [first] = await waitForChecks(accessKey);
    const notInThisVersion = blackOut(["Okonkwo"]);
    await service.editDocument(accessKey, first.id, first.sha256, notInThisVersion);
    await service.editDocument(accessKey, first.id, first.sha256, blackOut(["Jordan Rivera"]));
    const [edited] = await waitForChecks(accessKey);
    await service.replaceDocument(accessKey, first.id, edited.sha256, Buffer.from("another"));
    expect(redact.mock.lastCall![1]).toEqual(["Lee", "Okonkwo", "Jordan Rivera"]);
  });

  it("does not let strangers take up places in the queue for edits", async () => {
    let finish: () => void = () => undefined;
    let begin: () => void = () => undefined;
    const started = new Promise<void>((done) => (begin = done));
    const edit: typeof fakeRedactor.edit = async (...edited) => {
      begin();
      await new Promise<void>((done) => (finish = done));
      return fakeRedactor.edit(...edited);
    };
    service = createService({ redactor: { ...fakeRedactor, edit } });
    const { accessKey } = await service.createDraft(input("alpha"));
    const [first] = await waitForChecks(accessKey);
    const edits = blackOut(["Jordan Rivera"]);
    const running = service.editDocument(accessKey, first.id, first.sha256, edits);
    await started;
    for (let stranger = 0; stranger < 10; stranger++) {
      await expect(service.editDocument("guess", first.id, first.sha256, edits)).rejects.toThrow(
        /key is not valid/,
      );
    }
    finish();
    await running;
  });

  it("does not replace a version that a teammate has edited in the meantime", async () => {
    const { accessKey } = await service.createDraft(input("alpha"));
    const [first] = await waitForChecks(accessKey);
    await service.editDocument(accessKey, first.id, first.sha256, blackOut(["Jordan Rivera"]));
    await expect(
      service.replaceDocument(accessKey, first.id, first.sha256, Buffer.from("another")),
    ).rejects.toThrow(/changed this file/);
  });

  describe("when the operator puts an older version back", () => {
    async function rollBack(): Promise<{ accessKey: string; editedHash: string }> {
      const { accessKey } = await service.createDraft(input("alpha"));
      const [first] = await waitForChecks(accessKey);
      await markAllReviewed(accessKey);
      const older = await readFile(await findState());
      const edits = blackOut(["Jordan Rivera"]);
      const { document } = await service.editDocument(accessKey, first.id, first.sha256, edits);
      await writeFile(await findState(), older);
      return { accessKey, editedHash: document.sha256 };
    }
    async function findState(): Promise<string> {
      const files = await readdir(directory, { recursive: true });
      return path.join(
        directory,
        files.find((name) => path.basename(name) === "state")!,
      );
    }

    it.each([
      ["while running", () => service],
      ["and restarts it", () => createService()],
    ])("%s, nothing counts as reviewed anymore", async (_when, start) => {
      const { accessKey, editedHash } = await rollBack();
      service = start();
      const team = await service.viewTeam(accessKey);
      expect(team.draft![0].sha256).not.toBe(editedHash);
      expect(team).toMatchObject({ wasRestored: true });
      expect(team.draft!.some(({ isReviewed }) => isReviewed)).toBe(false);
      const hashes = team.draft!.map(({ sha256 }) => sha256);
      await expect(
        service.confirmDraft(accessKey, { hashes, expectsRelease: true }),
      ).rejects.toThrow("Check every file");
    });

    it("and hides the latest record, that does not help either", async () => {
      const { accessKey } = await rollBack();
      const [log] = (await readdir(directory)).filter((name) => name.startsWith("draft-"));
      const file = path.join(directory, log);
      const records = (await readFile(file, "utf8")).trim().split("\n");
      const last = JSON.parse(records.pop()!) as object;
      records.push(JSON.stringify({ ...last, enabled: false, value: null }));
      await writeFile(file, records.map((line) => `${line}\n`).join(""));
      service = createService();
      expect(await service.viewTeam(accessKey)).toMatchObject({ wasRestored: true });
    });

    it("and the team makes a new key or edits it, that does not count as a review", async () => {
      await rollBack();
      const { accessKey } = await service.recoverAccess(input("alpha").credentials);
      const team = await service.viewTeam(accessKey);
      expect(team).toMatchObject({ wasRestored: true });
      expect(team.draft!.some(({ isReviewed }) => isReviewed)).toBe(false);
    });

    it("from before a teammate took back a review, that does not bring it back", async () => {
      const { accessKey } = await service.createDraft(input("alpha"));
      const [first] = await waitForChecks(accessKey);
      await markAllReviewed(accessKey);
      const older = await readFile(await findState());
      await service.markReviewed(accessKey, first.id, first.sha256, false);
      await writeFile(await findState(), older);
      const team = await service.viewTeam(accessKey);
      expect(team).toMatchObject({ wasRestored: true });
      expect(team.draft!.some(({ isReviewed }) => isReviewed)).toBe(false);
    });

    it("and sends the team to a second copy of the server, that one can't submit it", async () => {
      const { accessKey } = await service.createDraft(input("alpha"));
      const [first] = await waitForChecks(accessKey);
      await markAllReviewed(accessKey);
      const copy = createService();
      const seen = (await copy.viewTeam(accessKey)).draft!.map(({ sha256 }) => sha256);
      const older = await readFile(await findState());
      await service.editDocument(accessKey, first.id, first.sha256, blackOut(["Jordan Rivera"]));
      await writeFile(await findState(), older);
      await expect(
        copy.confirmDraft(accessKey, { hashes: seen, expectsRelease: true }),
      ).rejects.toThrow("Check every file");
    });

    it("after keeping a change out of the record, that change is refused in the first place", async () => {
      const { accessKey } = await service.createDraft(input("alpha"));
      const [first] = await waitForChecks(accessKey);
      const append = vi.spyOn(LocalLedger.prototype, "append").mockRejectedValue(new Error("off"));
      const edits = blackOut(["Jordan Rivera"]);
      await expect(
        service.editDocument(accessKey, first.id, first.sha256, edits),
      ).rejects.toThrow();
      append.mockRestore();
      const { wasRestored, draft } = await service.viewTeam(accessKey);
      expect(wasRestored).toBe(false);
      expect(draft![0].sha256).toBe(first.sha256);
    });

    it("does not mistake a change made through a second copy of the server for that", async () => {
      const { accessKey } = await service.createDraft(input("alpha"));
      await waitForChecks(accessKey);
      const copy = createService();
      await copy.viewTeam(accessKey);
      await markAllReviewed(accessKey);
      const { wasRestored, draft } = await copy.viewTeam(accessKey);
      expect(wasRestored).toBe(false);
      expect(draft!.every(({ isReviewed }) => isReviewed)).toBe(true);
    });

    it("leaves a draft alone that is the latest, also after a restart", async () => {
      const { accessKey } = await service.createDraft(input("alpha"));
      await waitForChecks(accessKey);
      await markAllReviewed(accessKey);
      service = createService();
      const { wasRestored, draft } = await service.viewTeam(accessKey);
      expect(wasRestored).toBe(false);
      expect(draft!.every(({ isReviewed }) => isReviewed)).toBe(true);
    });
  });

  it("marks files, also from the portal, once much of their text is blacked out", async () => {
    const { accessKey } = await service.createDraft(input("alpha"));
    const files = await waitForChecks(accessKey);
    for (const type of ["report", "scoring-feedback"]) {
      const { id, sha256 } = files.find((file) => file.type === type)!;
      const edits = blackOut(["The login form is open to SQL injection."]);
      const { document } = await service.editDocument(accessKey, id, sha256, edits);
      expect(document.check).toMatchObject({
        verdict: "unsure",
        reason: expect.stringMatching(/% of the text/),
      });
    }
  });

  it("keeps drafts from other teams and leaves nothing to edit after submitting", async () => {
    const { accessKey } = await service.createDraft(input("alpha"));
    const [first] = await waitForChecks(accessKey);
    const other = await submit("beta");
    await expect(service.openPages(other, first.id)).rejects.toThrow(/not in your draft/);
    await confirm(accessKey);
    await expect(service.openPages(accessKey, first.id)).rejects.toThrow(/not in your draft/);
    const files = await readdir(directory, { recursive: true });
    expect(files.filter((file) => file.endsWith(".layout"))).toEqual([]);
  });
});

describe("document checks", () => {
  const checkAs =
    (check: Partial<DocumentCheck>, type = "presentation") =>
    async (_pdf: Buffer, requirement: { type: string }) =>
      requirement.type === type ? { ...looksRight, ...check } : looksRight;

  it("keep a wrong document from being submitted, and let the team replace it", async () => {
    service = createService({
      checker: checkAs({ verdict: "wrong", reason: "This is a resume." }),
    });
    const { accessKey } = await service.createDraft(input("alpha"));
    await expect(confirm(accessKey)).rejects.toThrow("Replace your globals presentation first.");
    service = createService();
    await expect(submit("alpha")).resolves.toBeDefined();
  });

  it("show an unsure document to everyone but do not block it", async () => {
    service = createService({ checker: checkAs({ verdict: "unsure", names: ["Jordan Rivera"] }) });
    const alpha = await submit("alpha");
    const [{ documents }] = await service.listDocuments(alpha);
    const presentation = documents.find(({ type }) => type === "presentation")!;
    expect(presentation.check).toMatchObject({ verdict: "unsure", names: [] });
  });

  it("must finish before a team can submit", async () => {
    service = createService({ checker: () => new Promise(() => undefined) });
    const { accessKey } = await service.createDraft(input("alpha"));
    await markAllReviewed(accessKey);
    const hashes = (await service.viewTeam(accessKey)).draft!.map(({ sha256 }) => sha256);
    await expect(
      service.confirmDraft(accessKey, { hashes, expectsRelease: false }),
    ).rejects.toThrow(/still being checked/);
  });

  it("resume after a restart, one at a time, and skip feedback from the portal", async () => {
    service = createService({ checker: () => new Promise(() => undefined) });
    const { accessKey } = await service.createDraft(input("alpha"));
    let running = 0;
    const checked: string[] = [];
    const restarted = createService({
      checker: async (_pdf, { stage, type }) => {
        expect(++running).toBe(1);
        await new Promise((done) => setTimeout(done, 5));
        running -= 1;
        checked.push(`${stage}-${type}`);
        return looksRight;
      },
    });
    await waitForChecks(accessKey, restarted);
    expect(checked).toEqual(["regional-report", "globals-report", "globals-presentation"]);
  });

  it("never judge uploaded feedback as if it were a report", async () => {
    const config = structuredClone(loadConfig("demo"));
    config.documents = [{ stage: "globals", type: "scoring-feedback", source: "upload" }];
    const checker = async () => ({ ...looksRight, verdict: "wrong" as const });
    const { accessKey } = await createService({ config, checker }).createDraft({
      ...input("alpha"),
      uploads: { "globals-scoring-feedback": pdf },
    });
    const { draft } = await service.viewTeam(accessKey);
    expect(draft!.map(({ check }) => check?.verdict)).toEqual(["unsure"]);
  });
});
