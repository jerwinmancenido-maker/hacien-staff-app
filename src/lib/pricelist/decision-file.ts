// Pricelist operator door (Release 35) — the decision-file module.
//
// Pure helpers for the door's own rails (plan §5): the uploaded
// decision set is validated for SHAPE here, before any service call —
// membership, completeness and classification semantics stay with the
// services' validateDecisions, whose refusals surface verbatim. The
// module also carries the canonical carriage helpers (§4.1: the
// preview state carries canonicalDecisions output forward, and the
// review action re-derives the digest from it) and the defensive
// journal reader the door's apply guard and journal report share.
// No service logic is forked here: the digest and the canonical form
// are the apply service's own exports.

import {
  canonicalDecisions,
  decisionsDigest,
  type ApplyDecisions,
  type RowDecision,
  type UnresolvedLink,
} from "./apply";

/** The door's file cap (§5.1): 1 MB — ~20× the largest live-pass
 * decision file, and far under the Server Actions body limit, so the
 * door's plain refusal is the binding one. */
export const DECISION_FILE_MAX_BYTES = 1024 * 1024;

export type DecisionFileResult =
  | { ok: true; fileName: string; decisions: ApplyDecisions }
  | { ok: false; message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** §5.2 entry-level shape validation over a decisions array. Returns
 * the first violation's plain message (the row's position named), or
 * null when every entry is shaped like a RowDecision. Used by the
 * file validator below and by the apply actions' journal guard
 * (§3.3), which validates journal entries with the same shape. */
export function decisionEntryViolation(rows: unknown[]): string | null {
  for (let i = 0; i < rows.length; i++) {
    const at = `Row ${i + 1}`;
    const entry = rows[i];
    if (!isPlainObject(entry)) return `${at} is not an object — every row must be an object with a rowId and an action.`;
    if (typeof entry.rowId !== "string") return `${at} has no string rowId — every row must name its staged row by id.`;
    if (entry.action !== "apply" && entry.action !== "skip") {
      return `${at} has an action that is not "apply" or "skip" — those are the only two decisions a row can carry.`;
    }
    if (entry.attachToItemId !== undefined && typeof entry.attachToItemId !== "string") {
      return `${at} carries an attachToItemId that is not a string — it must name the product to attach to.`;
    }
    if (entry.createItem !== undefined) {
      const create = entry.createItem;
      if (!isPlainObject(create)) return `${at} carries a createItem that is not an object.`;
      if (typeof create.unit !== "string" || create.unit.length === 0) {
        return `${at} carries a createItem with no unit — a created product needs a non-empty unit.`;
      }
      if (create.name !== undefined && typeof create.name !== "string") {
        return `${at} carries a createItem name that is not a string.`;
      }
      if (create.brand !== undefined && typeof create.brand !== "string") {
        return `${at} carries a createItem brand that is not a string.`;
      }
      if (create.kind !== undefined && create.kind !== "GOODS" && create.kind !== "SERVICES") {
        return `${at} carries a createItem kind that is not "GOODS" or "SERVICES".`;
      }
    }
    if (entry.firm !== undefined && typeof entry.firm !== "boolean") {
      return `${at} carries a firm value that is not true or false.`;
    }
  }
  return null;
}

/** §5.2 shape validation of a whole parsed decision set. Shape only —
 * the service judges the decisions themselves. */
export function validateDecisionSet(value: unknown): { ok: true; decisions: ApplyDecisions } | { ok: false; message: string } {
  if (!isPlainObject(value)) {
    return { ok: false, message: "The decision file must be a JSON object with a rows array — this file is not one." };
  }
  if (!Array.isArray(value.rows)) {
    return { ok: false, message: "The decision file carries no rows array — a decision set is an object with a rows array." };
  }
  const violation = decisionEntryViolation(value.rows);
  if (violation) return { ok: false, message: violation };
  return { ok: true, decisions: { rows: value.rows as RowDecision[] } };
}

/** §5.1 file rails + §5.2 shape validation for one uploaded value
 * (a FormData "file" entry). Every refusal is a plain message; a
 * parse failure names the file. */
export async function readDecisionFile(value: unknown): Promise<DecisionFileResult> {
  if (!(value instanceof File)) return { ok: false, message: "Choose a decision file first." };
  if (value.size === 0) return { ok: false, message: `The file "${value.name}" is empty — it carries no decisions.` };
  if (value.size > DECISION_FILE_MAX_BYTES) {
    return { ok: false, message: `The file "${value.name}" is larger than 1 MB — decision files are small; check you picked the right file.` };
  }
  if (!value.name.toLowerCase().endsWith(".json")) {
    return { ok: false, message: `Only .json files are supported — "${value.name}" does not end in .json.` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await value.text());
  } catch {
    return { ok: false, message: `The file "${value.name}" is not valid JSON — nothing was read from it.` };
  }
  const shape = validateDecisionSet(parsed);
  if (!shape.ok) return { ok: false, message: shape.message };
  return { ok: true, fileName: value.name, decisions: shape.decisions };
}

/** The canonical carriage string (§4.1 step 1): canonicalDecisions
 * output — the exact string the service digest binds. */
export function canonicalCarriage(decisions: ApplyDecisions): string {
  return canonicalDecisions(decisions);
}

/** Re-read a carried canonical string back into a decision set
 * (§4.1 step 2). The canonical form is a JSON array of row objects
 * with absent optionals spelled as null; the rebuild drops the nulls
 * so the recomputed digest binds the same content the preview bound. */
export function decisionsFromCanonical(text: string): { ok: true; decisions: ApplyDecisions } | { ok: false; message: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: "The previewed decisions could not be re-read — preview the file again." };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, message: "The previewed decisions could not be re-read — preview the file again." };
  }
  const rows: RowDecision[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    if (!isPlainObject(entry) || typeof entry.rowId !== "string" || (entry.action !== "apply" && entry.action !== "skip")) {
      return { ok: false, message: "The previewed decisions could not be re-read — preview the file again." };
    }
    const row: RowDecision = { rowId: entry.rowId, action: entry.action };
    if (typeof entry.attachToItemId === "string") row.attachToItemId = entry.attachToItemId;
    if (isPlainObject(entry.createItem)) {
      const create = entry.createItem;
      if (typeof create.unit !== "string" || create.unit.length === 0) {
        return { ok: false, message: "The previewed decisions could not be re-read — preview the file again." };
      }
      const createItem: NonNullable<RowDecision["createItem"]> = { unit: create.unit };
      if (typeof create.name === "string") createItem.name = create.name;
      if (typeof create.brand === "string") createItem.brand = create.brand;
      if (create.kind === "GOODS" || create.kind === "SERVICES") createItem.kind = create.kind;
      row.createItem = createItem;
    }
    if (typeof entry.firm === "boolean") row.firm = entry.firm;
    rows.push(row);
  }
  return { ok: true, decisions: { rows } };
}

/** The digest the review action re-derives from the carriage before
 * calling the real review (§5.3). */
export function carriageDigest(decisions: ApplyDecisions): string {
  return decisionsDigest(decisions);
}

/** The door's plain refusal when a Phase B review already stands
 * recorded on a batch (plan §3.2 item 2, branch 2): the recorded
 * review cannot be replaced, and it is the one that will apply.
 * Lives here, not in the actions file, because a "use server" file
 * may only export async functions. */
export const PHASE_B_REVIEW_RECORDED_MESSAGE =
  "This list already has a recorded Phase B review — it cannot be replaced. The recorded review is the one that will apply.";

/** A recorded review segment is READABLE only when its decisions
 * are an array whose every entry passes the same §5.2 entry-level
 * validation the apply guard uses (decisionEntryViolation). A
 * segment with a valid digest but absent, non-array or malformed
 * decisions is NOT readable: the operate page renders its
 * "no readable review record" state for that phase and offers no
 * Apply/Apply B for it. */
export function isReadableReviewSegment(segment: { decisions: unknown } | null | undefined): boolean {
  return (
    segment != null &&
    Array.isArray(segment.decisions) &&
    decisionEntryViolation(segment.decisions) === null
  );
}

/** Counts for a recorded review segment, or null when the segment
 * is not readable (see isReadableReviewSegment). Never throws on a
 * malformed entry — the entry-level validation runs before any
 * entry is dereferenced. */
export function reviewSegmentCounts(
  segment: { decisions: unknown },
): { applyCount: number; skipCount: number } | null {
  if (!Array.isArray(segment.decisions)) return null;
  if (decisionEntryViolation(segment.decisions) !== null) return null;
  return countDecisions({ rows: segment.decisions as RowDecision[] });
}

export function countDecisions(decisions: ApplyDecisions): { applyCount: number; skipCount: number } {
  let applyCount = 0;
  let skipCount = 0;
  for (const row of decisions.rows) {
    if (row.action === "apply") applyCount += 1;
    else skipCount += 1;
  }
  return { applyCount, skipCount };
}

// ---------------------------------------------------------------------------
// The journal, read defensively (§3.3's guard + §3.2 item 4's report)
// ---------------------------------------------------------------------------

export interface JournalReviewSegment {
  digest: string;
  decisions: unknown;
  reviewedById: string | null;
  reviewedAt: string | null;
}

export interface JournalApplySegment {
  appliedById: string | null;
  appliedAt: string | null;
  effects: unknown[];
  affectedItemIds: string[];
  demotedItemIds: string[];
  linksCreated: number | null;
  unresolvedLinks: UnresolvedLink[];
}

export interface OperateJournal {
  review?: JournalReviewSegment;
  apply?: JournalApplySegment;
  phaseB?: { review?: JournalReviewSegment; apply?: JournalApplySegment };
}

function readReviewSegment(value: unknown): JournalReviewSegment | undefined {
  if (!isPlainObject(value) || typeof value.digest !== "string") return undefined;
  return {
    digest: value.digest,
    decisions: value.decisions,
    reviewedById: typeof value.reviewedById === "string" ? value.reviewedById : null,
    reviewedAt: typeof value.reviewedAt === "string" ? value.reviewedAt : null,
  };
}

function readApplySegment(value: unknown): JournalApplySegment | undefined {
  if (!isPlainObject(value)) return undefined;
  const stringList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const unresolved: UnresolvedLink[] = [];
  if (Array.isArray(value.unresolvedLinks)) {
    for (const link of value.unresolvedLinks) {
      if (isPlainObject(link) && typeof link.optionItemId === "string" && typeof link.unitRowId === "string") {
        unresolved.push({
          optionItemId: link.optionItemId,
          unitRowId: link.unitRowId,
          unitName: typeof link.unitName === "string" ? link.unitName : null,
          unitCode: typeof link.unitCode === "string" ? link.unitCode : null,
        });
      }
    }
  }
  return {
    appliedById: typeof value.appliedById === "string" ? value.appliedById : null,
    appliedAt: typeof value.appliedAt === "string" ? value.appliedAt : null,
    effects: Array.isArray(value.effects) ? value.effects : [],
    affectedItemIds: stringList(value.affectedItemIds),
    demotedItemIds: stringList(value.demotedItemIds),
    linksCreated: typeof value.linksCreated === "number" ? value.linksCreated : null,
    unresolvedLinks: unresolved,
  };
}

/** Read a batch's applyJournal into the door's typed view. Anything
 * unrecognised reads as absent — the apply guard (§3.3) then refuses
 * plainly instead of the door ever throwing on a journal surprise. */
export function readOperateJournal(raw: unknown): OperateJournal {
  if (!isPlainObject(raw)) return {};
  const journal: OperateJournal = {};
  const review = readReviewSegment(raw.review);
  if (review) journal.review = review;
  const apply = readApplySegment(raw.apply);
  if (apply) journal.apply = apply;
  if (isPlainObject(raw.phaseB)) {
    const phaseB: NonNullable<OperateJournal["phaseB"]> = {};
    const bReview = readReviewSegment(raw.phaseB.review);
    if (bReview) phaseB.review = bReview;
    const bApply = readApplySegment(raw.phaseB.apply);
    if (bApply) phaseB.apply = bApply;
    journal.phaseB = phaseB;
  }
  return journal;
}

/** The action state the preview/review flows return (§3.3 — the
 * useActionState shape of the Items-import precedent). */
export interface OperatePreviewState {
  fileName: string;
  digest: string;
  decidedRows: number;
  applyCount: number;
  skipCount: number;
  canonical: string;
  nonce: string;
}

export interface OperateActionState {
  phase?: "A" | "B";
  message?: string;
  preview?: OperatePreviewState;
  reviewedDigest?: string;
}
