import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { normalizeTeamName, teamSlug } from "../config.ts";
import {
  AccessDeniedError,
  ConflictError,
  InvalidUploadError,
  NotFoundError,
  PortalScrapeError,
  isUserFacing,
} from "../errors.ts";
import { mentions } from "../checks/verdict.ts";
import { MAX_TERMS } from "../redaction/sensitive.ts";
import { slotOf } from "../labels.ts";
import { logFailure } from "../log.ts";
import type { Edits } from "../redaction/edit.ts";
import { textOf, type PageLayout } from "../redaction/page-file.ts";
import type { editInWorker, redactInWorker } from "../redaction/redact-in-worker.ts";
import { DraftLog, digestOf } from "../ledger/draft-log.ts";
import { SubmissionLedger } from "../ledger/submission-ledger.ts";
import type { LedgerStore } from "../ledger/store.ts";
import type { StorageBackend } from "../storage/backend.ts";
import type {
  CompetitionConfig,
  CompetitionState,
  DocumentCheck,
  DraftProgress,
  DocumentMetadata,
  DocumentRequirement,
  PortalCredentials,
  PortalResult,
  SlotId,
  TeamRecord,
  TeamSubmission,
} from "../types.ts";
import { FailureLimiter, TaskQueue } from "./limits.ts";
import { DocumentStore } from "./document-store.ts";
import { StateStore } from "./state-store.ts";

const CHANGED =
  "Someone changed this file since you opened it. Reload the page to see the new version.";

export const PDF_CONTENT_TYPE = "application/pdf";

const MAX_WAITING_SIGN_INS = 30;
/** As many as the gateway lets upload at once. */
const MAX_WAITING_REDACTIONS = 4;
const MAX_WAITING_EDITS = 6;

export interface SubmissionInput {
  credentials: PortalCredentials;
  uploads: Partial<Record<SlotId, Buffer>>;
  terms: string[];
}

export interface DraftOptions {
  onProgress?: (progress: DraftProgress) => void;
  signal?: AbortSignal;
}

export interface OpenedPages {
  document: DocumentMetadata;
  data: Buffer;
  layout: PageLayout[];
}

export interface TeamDocuments {
  teamName: string;
  isOwn: boolean;
  documents: DocumentMetadata[];
}

export interface TeamView {
  teamName: string;
  draft: DocumentMetadata[] | null;
  /** See `TeamRecord`. */
  wasRestored: boolean;
  submittedAt: string | null;
}

export interface Progress {
  season: string;
  submittedCount: number;
  teamCount: number;
  isReleased: boolean;
}

export interface ReviewedDraft {
  /** Hashes of the files as the team saw them. */
  hashes: string[];
  expectsRelease: boolean;
}

/** Judges a redacted PDF. Must not throw: a check that fails is an "unsure" one. */
export type DocumentChecker = (
  pdf: Buffer,
  requirement: DocumentRequirement,
) => Promise<DocumentCheck>;

export type PortalClient = (
  credentials: PortalCredentials,
  signal?: AbortSignal,
) => Promise<PortalResult>;

export interface Redactor {
  redact: typeof redactInWorker;
  edit: typeof editInWorker;
}

export interface ServiceDependencies {
  config: CompetitionConfig;
  portal: PortalClient;
  redactor: Redactor;
  checker: DocumentChecker;
  storage: StorageBackend;
  ledger: LedgerStore;
  /** Opens a team's own permanent list, for the versions of its draft. */
  draftLog: (teamId: string) => LedgerStore;
  master: Buffer;
}

/** Enforces the exchange: nothing in, nothing out, and public only once every team is in. */
export class SubmissionService {
  private readonly config: CompetitionConfig;
  private readonly portal: PortalClient;
  private readonly redactor: Redactor;
  private readonly checker: DocumentChecker;
  private readonly storage: StorageBackend;
  private readonly states: StateStore;
  private readonly documents: DocumentStore;
  private readonly ledger: SubmissionLedger;
  private readonly draftLog: DraftLog;
  /** Checks in progress by document ID; the model needs too much memory to run twice at once. */
  private readonly checks = new Map<string, Promise<void>>();
  private lastCheck: Promise<void> = Promise.resolve();
  private readonly failedSignIns = new FailureLimiter();
  private readonly signIns = new TaskQueue(MAX_WAITING_SIGN_INS);
  /** One at a time: rendering PDFs in parallel would exhaust a small container. */
  private readonly redactions = new TaskQueue(MAX_WAITING_REDACTIONS);
  private readonly edits = new TaskQueue(MAX_WAITING_EDITS);

  constructor(dependencies: ServiceDependencies) {
    const { config, portal, redactor, checker, storage, ledger, draftLog, master } = dependencies;
    this.config = config;
    this.portal = portal;
    this.redactor = redactor;
    this.checker = checker;
    this.storage = storage;
    this.states = new StateStore(storage, master);
    this.documents = new DocumentStore(storage, master);
    this.ledger = new SubmissionLedger(ledger, master);
    this.draftLog = new DraftLog(draftLog, master);
  }

  /**
   * Verifies the team with the portal, then redacts and stores its documents as a private draft.
   * Returns a fresh access key; any earlier key for the team stops working.
   */
  async createDraft(
    input: SubmissionInput,
    { onProgress = () => undefined, signal }: DraftOptions = {},
  ): Promise<{ accessKey: string }> {
    this.requireUploads(input.uploads);
    await this.readCurrentState();
    const portal = await this.signIn(input.credentials, signal);
    const { teamId, teamName } = this.identify(portal.teamNames);
    return this.redactions.run(
      async () => {
        if ((await this.states.read()).teams[teamId]?.submission) {
          throw new ConflictError("Your team has already submitted. Sign in with your team key.");
        }

        const draft = await this.storeAll(teamId, input, portal, onProgress, signal);
        const accessKey = newAccessKey();
        const replaced = await this.updateDraftOf(teamId, (state) => {
          const existing = state.teams[teamId];
          if (existing?.submission) throw new ConflictError("Your team has already submitted.");
          state.teams[teamId] = {
            teamId,
            teamName,
            accessKeyHash: hashAccessKey(accessKey),
            draft,
            terms: input.terms,
            submission: null,
          };
          return existing?.draft ?? [];
        });
        // After a lost response the update runs again and finds this same draft already in place.
        const saved = new Set(draft.map(({ id }) => id));
        await this.documents.discard(replaced.filter(({ id }) => !saved.has(id)));
        this.startChecks(draft);
        return { accessKey };
      },
      { onAhead: tellPlace(onProgress), signal },
    );
  }

  /** Lets a team that lost its access key get a new one by proving itself to the portal again. */
  async recoverAccess(
    credentials: PortalCredentials,
    signal?: AbortSignal,
  ): Promise<{ accessKey: string }> {
    const { teamId } = this.identify((await this.signIn(credentials, signal)).teamNames);
    const accessKey = newAccessKey();
    await this.updateDraftOf(teamId, (state) => {
      const team = state.teams[teamId];
      if (!team) throw new NotFoundError("Your team has not uploaded anything yet.");
      team.accessKeyHash = hashAccessKey(accessKey);
    });
    return { accessKey };
  }

  /**
   * Turns the team's reviewed draft into its final submission, releasing everything if it was the last.
   * `reviewed` is what the team saw: a draft replaced in another tab, or a submission that has become the
   * last one, is refused until they have looked again.
   */
  async confirmDraft(accessKey: string, reviewed: ReviewedDraft): Promise<void> {
    await this.refuseOldDraft(accessKey, true);
    const submitted = await this.states.update((state) => {
      const team = requireTeam(state, accessKey);
      if (team.submission) return [];
      if (!team.draft) throw new ConflictError("There is nothing to submit.");
      if (!this.draftLog.isLatest(team.teamId, team)) throw new ConflictError(CHANGED);
      const hashes = team.draft.map(({ sha256 }) => sha256);
      if (hashes.join() !== reviewed.hashes.join()) {
        throw new ConflictError(
          "This draft changed since you opened it. Check the new files first.",
        );
      }
      if (team.draft.some(({ isReviewed }) => !isReviewed)) {
        throw new ConflictError("Check every file before you submit.");
      }
      if (team.draft.some(({ check }) => !check)) {
        throw new ConflictError("Your documents are still being checked. Try again in a minute.");
      }
      const wrong = team.draft.find(({ check }) => check!.verdict === "wrong");
      if (wrong) throw new ConflictError(`Replace your ${wrong.stage} ${wrong.type} first.`);
      const others = Object.values(state.teams).filter(({ submission }) => submission);
      const isLastTeam = others.length === this.config.teams.length - 1;
      if (isLastTeam && !reviewed.expectsRelease) {
        throw new ConflictError(
          "Another team just submitted, so your team is now the last on the roster. Submitting will publish all documents immediately.",
        );
      }
      team.submission = {
        documents: team.draft.map(withoutNames),
        submittedAt: new Date().toISOString(),
        isRecorded: false,
      };
      team.draft = null;
      team.wasRestored = false;
      team.terms = [];
      return team.submission.documents;
    });
    await this.documents.discardLayouts(submitted);
    await this.settle();
  }

  /**
   * Completes whatever a confirmation started: records submissions in the ledger, then counts them, then
   * releases everything if every team is in. Safe to repeat, so it also resumes after a crash.
   */
  async settle(): Promise<void> {
    const state = await this.ledger.readCurrent(() => this.states.read());
    const pending = Object.values(state.teams).filter(isPending);
    for (const { teamId, submission } of pending) {
      await this.ledger.record(teamId, submission.documents);
    }
    if (pending.length > 0) {
      await this.states.update((latest) => {
        for (const team of Object.values(latest.teams)) {
          if (team.submission && this.ledger.has(team.teamId)) team.submission.isRecorded = true;
        }
        const everyoneIsIn = this.submittedTeams(latest).length === this.config.teams.length;
        if (everyoneIsIn && latest.release.status === "private")
          latest.release.status = "releasing";
      });
    }
    await this.finishRelease();
  }

  /** Describes why this server refuses to share documents, or null if nothing is wrong. */
  async findProblem(): Promise<string | null> {
    try {
      await this.readCurrentState();
      return null;
    } catch (error) {
      if (isUserFacing(error)) return error.message;
      throw error;
    }
  }

  async discardDraft(accessKey: string): Promise<void> {
    const { teamId } = requireTeam(await this.states.read(), accessKey);
    const discarded = await this.updateDraftOf(teamId, (state) => {
      const team = requireTeam(state, accessKey);
      if (team.submission) throw new ConflictError("A final submission cannot be withdrawn.");
      delete state.teams[team.teamId];
      return team.draft ?? [];
    });
    await this.documents.discard(discarded);
  }

  async viewTeam(accessKey: string): Promise<TeamView> {
    const team = await this.refuseOldDraft(accessKey);
    this.startChecks(team.draft ?? []);
    return {
      teamName: team.teamName,
      draft: team.draft,
      wasRestored: team.wasRestored ?? false,
      submittedAt: team.submission?.submittedAt ?? null,
    };
  }

  async listDocuments(accessKey: string | null): Promise<TeamDocuments[]> {
    const state = await this.readCurrentState();
    const viewer = this.requireReader(state, accessKey);
    return this.submittedTeams(state)
      .sort((a, b) => a.teamName.localeCompare(b.teamName))
      .map((team) => ({
        teamName: team.teamName,
        isOwn: team.teamId === viewer?.teamId,
        documents: team.submission!.documents,
      }));
  }

  /** Opens a shared document, or one from the caller's own draft so it can be reviewed. */
  async openDocument(
    accessKey: string | null,
    documentId: string,
  ): Promise<{ document: DocumentMetadata; data: Buffer }> {
    const state = await this.readCurrentState();
    const team = accessKey ? findTeam(state, accessKey) : null;
    const visible = team?.draft ? team.draft : this.sharedDocuments(state, accessKey);
    const document = visible.find(({ id }) => id === documentId);
    if (!document) throw new NotFoundError("That document does not exist.");
    return { document, data: await this.documents.load(document) };
  }

  /** Returns the pages of a draft file, for looking through it and editing it. */
  async openPages(accessKey: string, documentId: string): Promise<OpenedPages> {
    const { document } = requireDraft(await this.readCurrentState(), accessKey, documentId);
    const { data, layout } = await this.documents.loadPages(document);
    return { document, data, layout };
  }

  /** Blacks out more of a draft file. `hash` names the version the team was looking at. */
  async editDocument(
    accessKey: string,
    documentId: string,
    hash: string,
    edits: Edits,
  ): Promise<{ document: DocumentMetadata; missedTerms: string[] }> {
    const requireVersion = async () => {
      const found = requireDraft(await this.states.read(), accessKey, documentId);
      if (found.document.sha256 !== hash) throw new ConflictError(CHANGED);
      return found;
    };
    await requireVersion(); // before queueing, so that strangers can't take up places
    return this.edits.run(async () => {
      const { team, document } = await requireVersion();
      const terms = [...new Set([...team.terms, ...edits.terms])];
      if (terms.length > MAX_TERMS) {
        throw new InvalidUploadError(`Your team can list at most ${MAX_TERMS} names.`);
      }
      const file = await this.redactor.edit(await this.documents.loadPages(document), edits);
      const { missedTerms } = file;
      if (file.addedCount === 0) {
        await this.updateDraft(team.teamId, document, (latest) => latest, {
          newTerms: edits.terms,
        });
        return { document, missedTerms };
      }
      const edited = await this.documents.saveEdited(document, file);
      const saved = await this.updateDraft(
        team.teamId,
        document,
        ({ check }) => withDoubts(withRemainingNames({ ...edited, check }, file.layout)),
        { newTerms: edits.terms },
      );
      await this.documents.discard([saved ? document : edited]);
      if (!saved) throw new ConflictError(CHANGED);
      return { document: saved, missedTerms };
    });
  }

  /** Remembers whether the team has looked through a file, for everyone who works on the draft. */
  async markReviewed(
    accessKey: string,
    documentId: string,
    hash: string,
    isReviewed: boolean,
  ): Promise<void> {
    const { team } = requireDraft(await this.states.read(), accessKey, documentId);
    await this.updateDraftOf(team.teamId, (state) => {
      const { document } = requireDraft(state, accessKey, documentId);
      if (document.sha256 !== hash) throw new ConflictError(CHANGED);
      document.isReviewed = isReviewed;
    });
  }

  /** Swaps one uploaded file of a draft, with the same names blacked out as in the others. */
  async replaceDocument(
    accessKey: string,
    documentId: string,
    hash: string,
    pdf: Buffer,
    { onProgress = () => undefined, signal }: DraftOptions = {},
  ): Promise<void> {
    const { document } = requireDraft(await this.states.read(), accessKey, documentId);
    if (document.sha256 !== hash) throw new ConflictError(CHANGED);
    const requirement = this.config.documents.find((item) => slotOf(item) === slotOf(document))!;
    if (requirement.source !== "upload") {
      throw new ConflictError("This file comes from the portal and can't be replaced.");
    }
    const { stage, type } = requirement;
    await this.redactions.run(
      async () => {
        const { team } = requireDraft(await this.states.read(), accessKey, documentId);
        const redacted = await this.redactor.redact(pdf, team.terms, {
          onPage: (page, pageCount) => onProgress({ stage, type, page, pageCount }),
          signal,
        });
        const replacement = await this.documents.save(team.teamId, requirement, redacted);
        const saved = await this.updateDraft(team.teamId, document, () => replacement, {
          usedTerms: team.terms,
        });
        await this.documents.discard([saved ? document : replacement]);
        if (!saved) throw new ConflictError(CHANGED);
        this.startChecks([replacement]);
      },
      { onAhead: tellPlace(onProgress), signal },
    );
  }

  async progress(): Promise<Progress> {
    const state = await this.states.read();
    return {
      season: `${this.config.name} ${this.config.season}`,
      submittedCount: this.submittedTeams(state).length,
      teamCount: this.config.teams.length,
      isReleased: state.release.status === "released",
    };
  }

  private async finishRelease(): Promise<void> {
    const state = await this.states.read();
    if (state.release.status !== "releasing") return;

    const manifest = [];
    for (const team of this.submittedTeams(state)) {
      for (const document of team.submission!.documents) {
        const path = `${teamSlug(team.teamName)}/${document.filename}`;
        await this.storage.publish(path, await this.documents.load(document), PDF_CONTENT_TYPE);
        manifest.push({ team: team.teamName, path, sha256: document.sha256 });
      }
    }
    const index = Buffer.from(JSON.stringify({ documents: manifest }, null, 2));
    await this.storage.publish("manifest.json", index, "application/json");
    await this.states.update((latest) => {
      latest.release = { status: "released", releasedAt: new Date().toISOString() };
    });
  }

  /** Checks documents in the background, resuming any that a restart interrupted. */
  private startChecks(documents: DocumentMetadata[]): void {
    for (const document of documents) {
      if (document.check || this.checks.has(document.id)) continue;
      const check = this.lastCheck
        .then(() => this.checkDocument(document))
        .catch((error: unknown) => {
          logFailure("Check failed", error);
        })
        .finally(() => this.checks.delete(document.id));
      this.checks.set(document.id, check);
      this.lastCheck = check;
    }
  }

  private async checkDocument(document: DocumentMetadata): Promise<void> {
    const inDraft = (state: CompetitionState) =>
      state.teams[document.teamId]?.draft?.find(({ id }) => id === document.id);
    const waiting = inDraft(await this.states.read());
    if (!waiting || waiting.check) return;
    const requirement = this.config.documents.find((item) => slotOf(item) === slotOf(document))!;
    const check = await this.checker(await this.documents.load(waiting), requirement);
    await this.states.update((state) => {
      const current = inDraft(state);
      if (current) current.check = withDoubts({ ...current, check }).check;
    });
    // The team may have blacked out some of these names while the check was running.
    const current = inDraft(await this.states.read());
    if (!current || current.blobId === waiting.blobId) return;
    const { layout } = await this.documents.loadPages(current);
    await this.updateDraft(document.teamId, current, (latest) =>
      withRemainingNames(latest, layout),
    );
  }

  /**
   * Changes one version of a draft file. Returns null if it is no longer the current one, or if the team has listed
   * more names than the change took into account.
   */
  private updateDraft(
    teamId: string,
    expected: DocumentMetadata,
    change: (latest: DocumentMetadata) => DocumentMetadata,
    {
      newTerms = [],
      usedTerms,
    }: {
      /** Names to black out in files that are added later, too. */
      newTerms?: string[];
      usedTerms?: string[];
    } = {},
  ): Promise<DocumentMetadata | null> {
    return this.updateDraftOf(teamId, (state) => {
      const team = state.teams[teamId];
      const draft = team?.draft ?? [];
      const index = draft.findIndex(({ blobId }) => blobId === expected.blobId);
      // After a lost response the update runs again and finds the new version already in place.
      if (index === -1) {
        const next = change(expected).blobId;
        return draft.find(({ blobId }) => blobId === next) ?? null;
      }
      if (usedTerms && team.terms.some((term) => !usedTerms.includes(term))) return null;
      draft[index] = change(draft[index]);
      team.terms = [...new Set([...team.terms, ...newTerms])];
      return draft[index];
    });
  }

  private signIn(credentials: PortalCredentials, signal?: AbortSignal): Promise<PortalResult> {
    return this.signIns.run(
      () => this.failedSignIns.guard(credentials.username, () => this.portal(credentials, signal)),
      { signal },
    );
  }

  /**
   * Changes a team's draft or key, and records which version is now the latest. If the draft was not the latest to
   * begin with, the change applies to one that nobody has reviewed.
   */
  private updateDraftOf<T>(teamId: string, change: (state: CompetitionState) => T): Promise<T> {
    return this.draftLog.exclusively(async () => {
      await this.draftLog.refresh(teamId);
      return this.recordAndUpdate(teamId, change);
    });
  }

  /**
   * Returns the caller's team. If its draft is not the latest, the operator may have put an older one back, or the
   * server stopped in the middle of a change. Either way the team has to look through all of it again.
   */
  private refuseOldDraft(accessKey: string, isFinal = false): Promise<TeamRecord> {
    const readTeam = async () => requireTeam(await this.states.read(), accessKey);
    return this.draftLog.exclusively(async () => {
      const team = await readTeam();
      const { teamId } = team;
      if (!team.draft) return team;
      if (!isFinal) {
        await this.draftLog.prepare(teamId);
        if (this.draftLog.isLatest(teamId, team)) return team;
      }
      await this.draftLog.refresh(teamId);
      const current = await readTeam();
      if (!current.draft || this.draftLog.isLatest(teamId, current)) return current;
      return this.recordAndUpdate(teamId, (state) =>
        structuredClone(requireTeam(state, accessKey)),
      );
    });
  }

  /**
   * Records a change before making it. The other way around, the operator could block the record, let the team think
   * that all is well, and then put back the version that is still recorded as the latest.
   */
  private async recordAndUpdate<T>(
    teamId: string,
    change: (state: CompetitionState) => T,
  ): Promise<T> {
    const apply = (state: CompetitionState, isLatest: boolean) => {
      const team = state.teams[teamId];
      if (team?.draft && !isLatest) {
        team.draft.forEach((document) => (document.isReviewed = false));
        team.wasRestored = true;
      }
      return change(state);
    };

    const planned = await this.states.read();
    const before = digestOf(planned.teams[teamId]);
    const wasLatest = this.draftLog.isLatest(teamId, planned.teams[teamId]);
    apply(planned, wasLatest);
    await this.draftLog.record(teamId, planned.teams[teamId]);

    let changed: TeamRecord | undefined;
    const result = await this.states.update((state) => {
      const team = state.teams[teamId];
      const isUntouched = wasLatest && digestOf(team) === before;
      // After a lost response the update runs again and finds its own result, which is already recorded.
      const value = apply(state, isUntouched || this.draftLog.isLatest(teamId, team));
      changed = structuredClone(state.teams[teamId]);
      return value;
    });
    await this.draftLog.record(teamId, changed);
    return result;
  }

  /** Reads the state and proves that it is not a copy or an old version. */
  private async readCurrentState(): Promise<CompetitionState> {
    const state = await this.ledger.readCurrent(() => this.states.read());
    if (!Object.values(state.teams).some(isPending)) return state;
    await this.settle();
    return this.ledger.readCurrent(() => this.states.read());
  }

  private async storeAll(
    teamId: string,
    input: SubmissionInput,
    portal: PortalResult,
    onProgress: (progress: DraftProgress) => void,
    signal?: AbortSignal,
  ): Promise<DocumentMetadata[]> {
    const stored: DocumentMetadata[] = [];
    try {
      for (const requirement of this.config.documents) {
        const source = this.sourceFile(requirement, input, portal);
        const { stage, type } = requirement;
        const redacted = await this.redactor.redact(source, input.terms, {
          onPage: (page, pageCount) => onProgress({ stage, type, page, pageCount }),
          signal,
        });
        stored.push(withDoubts(await this.documents.save(teamId, requirement, redacted)));
      }
      // A team that left would never see its new key, while its old one stopped working.
      signal?.throwIfAborted();
      return stored;
    } catch (error) {
      await this.documents.discard(stored);
      throw error;
    }
  }

  private sourceFile(
    requirement: DocumentRequirement,
    input: SubmissionInput,
    portal: PortalResult,
  ): Buffer {
    if (requirement.source === "upload") return input.uploads[slotOf(requirement)]!;
    const feedback = portal.feedback.find(({ stage }) => stage === requirement.stage);
    if (!feedback) {
      throw new PortalScrapeError(
        `The CPTC portal has no ${requirement.stage} scoring feedback for your team yet.`,
      );
    }
    return feedback.data;
  }

  private requireUploads(uploads: SubmissionInput["uploads"]): void {
    for (const requirement of this.config.documents) {
      if (requirement.source !== "upload") continue;
      if (!uploads[slotOf(requirement)]) {
        throw new InvalidUploadError(`Add your ${requirement.stage} ${requirement.type}.`);
      }
    }
  }

  /** Finds the one team on the roster among those that the portal lists for an account. */
  private identify(portalTeamNames: string[]): { teamId: string; teamName: string } {
    const listed = new Set(portalTeamNames.map(normalizeTeamName));
    const [teamName, another] = this.config.teams.filter((name) =>
      listed.has(normalizeTeamName(name)),
    );
    if (!teamName) {
      const names = portalTeamNames.join(", ");
      throw new AccessDeniedError(`${names} is not one of this season's Globals teams.`);
    }
    if (another) {
      throw new AccessDeniedError(
        `This portal account belongs to ${teamName} and ${another}. Use one that is only on your own team.`,
      );
    }
    const normalized = normalizeTeamName(teamName);
    return { teamId: createHash("sha256").update(normalized).digest("hex").slice(0, 16), teamName };
  }

  private submittedTeams(state: CompetitionState): TeamRecord[] {
    return Object.values(state.teams).filter((team) => team.submission?.isRecorded);
  }

  private sharedDocuments(state: CompetitionState, accessKey: string | null): DocumentMetadata[] {
    this.requireReader(state, accessKey);
    return this.submittedTeams(state).flatMap((team) => team.submission!.documents);
  }

  /** Before release, only a team that has itself submitted may read. */
  private requireReader(state: CompetitionState, accessKey: string | null): TeamRecord | null {
    if (state.release.status === "released") {
      return accessKey ? findTeam(state, accessKey) : null;
    }
    const team = requireTeam(state, accessKey ?? "");
    if (!team.submission?.isRecorded) {
      throw new AccessDeniedError("Submit your own documents to see what other teams shared.");
    }
    return team;
  }
}

function isPending(team: TeamRecord): team is TeamRecord & { submission: TeamSubmission } {
  return team.submission !== null && !team.submission.isRecorded;
}

/** The names found in a document are for its own team, not for the teams that read it later. */
function withoutNames(document: DocumentMetadata): DocumentMetadata {
  return { ...document, check: { ...document.check!, names: [] } };
}

/** Forgets names that the check found and that have been blacked out since. */
function withRemainingNames(document: DocumentMetadata, layout: PageLayout[]): DocumentMetadata {
  if (!document.check) return document;
  const text = textOf(layout);
  const names = document.check.names.filter((name) => mentions(text, name) > 0);
  return { ...document, check: { ...document.check, names } };
}

/** Files with more than this blacked out are marked, or a team could show the check one file and share another. */
const MAX_BLACKED_OUT = 0.25;

function withDoubts(document: DocumentMetadata): DocumentMetadata {
  const { check, textLength } = document;
  const share = textLength.original > 0 ? 1 - textLength.left / textLength.original : 0;
  if (check?.verdict !== "ok" || share <= MAX_BLACKED_OUT) return document;
  const reason = `${Math.round(share * 100)}% of the text is redacted.`;
  return { ...document, check: { ...check, verdict: "unsure", reason } };
}

function tellPlace(onProgress: (progress: DraftProgress) => void): (teamsAhead: number) => void {
  return (teamsAhead) => {
    if (teamsAhead > 0) onProgress({ teamsAhead });
  };
}

function newAccessKey(): string {
  return randomBytes(32).toString("base64url");
}

function hashAccessKey(accessKey: string): string {
  return createHash("sha256").update(accessKey).digest("hex");
}

function findTeam(state: CompetitionState, accessKey: string): TeamRecord | null {
  const hash = Buffer.from(hashAccessKey(accessKey), "hex");
  const teams = Object.values(state.teams);
  return (
    teams.find((team) => timingSafeEqual(Buffer.from(team.accessKeyHash, "hex"), hash)) ?? null
  );
}

function requireTeam(state: CompetitionState, accessKey: string): TeamRecord {
  const team = findTeam(state, accessKey);
  if (!team) throw new AccessDeniedError("That team key is not valid.");
  return team;
}

function requireDraft(state: CompetitionState, accessKey: string, documentId: string) {
  const team = requireTeam(state, accessKey);
  const document = team.draft?.find(({ id }) => id === documentId);
  if (!document) throw new NotFoundError("That file is not in your draft.");
  return { team, document };
}
