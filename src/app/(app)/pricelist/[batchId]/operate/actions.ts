"use server";

// Pricelist operator door (Release 35, plan §3.3) — the five actions
// of the per-batch operate page. Every action opens with
// requireActionPermission("manage_settings"); the session actor is
// the PricelistActor the services receive (§5.6). PricelistRuleError
// messages surface VERBATIM: the load/preview/review flows return
// them in useActionState state (the Items-import shape), the
// single-step acts (Apply, Apply B, Retire) redirect with ?error= /
// ?notice= (the confirm actions' shape). Unexpected errors rethrow.

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ForbiddenError, requireActionPermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { pricelistApply, type ApplyDecisions } from "@/lib/pricelist/apply";
import { pricelistRetire } from "@/lib/pricelist/retire";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import {
  canonicalCarriage,
  carriageDigest,
  countDecisions,
  decisionEntryViolation,
  PHASE_B_REVIEW_RECORDED_MESSAGE,
  decisionsFromCanonical,
  readDecisionFile,
  readOperateJournal,
  type OperateActionState,
} from "@/lib/pricelist/decision-file";
import { str } from "@/lib/validation/forms";

const operatePath = (batchId: string) => `/pricelist/${batchId}/operate`;

function phaseOf(form: FormData): "A" | "B" | null {
  const phase = str(form, "phase");
  return phase === "A" || phase === "B" ? phase : null;
}

/** A recorded Phase B review cannot be replaced (plan §3.2 item 2,
 * branch 2: the recorded review stands, no re-review is offered).
 * reviewBatchPhaseB itself carries no existing-review check and a
 * Phase B review does not move the batch status, so the door
 * refuses a second Phase B preview/review itself, door-side, from
 * the journal — before any service call. A phaseB.review segment
 * surviving a demotion (§11 Case 1) refuses the same way: the
 * journal check covers it naturally. */
async function hasRecordedPhaseBReview(batchId: string): Promise<boolean> {
  const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
  if (!batch) return false;
  const journal = readOperateJournal(batch.applyJournal);
  return Boolean(journal.phaseB?.review);
}

function revalidateDoor(batchId: string): void {
  revalidatePath("/pricelist");
  revalidatePath(operatePath(batchId));
}

/** Preview (§4.1 step 1): parse + shape-validate the uploaded set,
 * then run the service's own dry-run review. Nothing is written; the
 * preview state carries the canonical carriage + the SERVICE digest
 * forward to the review step. */
export async function previewDecisionsAction(
  batchId: string,
  _prev: OperateActionState,
  form: FormData,
): Promise<OperateActionState> {
  const phase = phaseOf(form);
  if (!phase) return { message: "This form did not say which decision set it carries — reload the page and try again." };
  let user;
  try {
    user = await requireActionPermission("manage_settings");
  } catch (e) {
    if (e instanceof ForbiddenError) return { phase, message: e.message };
    throw e;
  }
  if (phase === "B" && (await hasRecordedPhaseBReview(batchId))) {
    return { phase, message: PHASE_B_REVIEW_RECORDED_MESSAGE };
  }
  const file = await readDecisionFile(form.get("file"));
  if (!file.ok) return { phase, message: file.message };
  const { applyCount, skipCount } = countDecisions(file.decisions);
  try {
    const report =
      phase === "A"
        ? await pricelistApply.reviewBatch(batchId, file.decisions, user, { dryRun: true })
        : await pricelistApply.reviewBatchPhaseB(batchId, file.decisions, user, { dryRun: true });
    return {
      phase,
      preview: {
        fileName: file.fileName,
        digest: report.digest,
        decidedRows: report.decidedRows,
        applyCount,
        skipCount,
        canonical: canonicalCarriage(file.decisions),
        nonce: randomUUID(),
      },
    };
  } catch (e) {
    if (e instanceof PricelistRuleError) return { phase, message: e.message };
    throw e;
  }
}

/** Review (§4.1 step 2): re-read the carried canonical set, recompute
 * its digest, and refuse unless it equals the previewed digest — a
 * swapped or edited carriage cannot ride a preview it did not earn.
 * Only then is the real review called. */
export async function reviewDecisionsAction(
  batchId: string,
  _prev: OperateActionState,
  form: FormData,
): Promise<OperateActionState> {
  const phase = phaseOf(form);
  if (!phase) return { message: "This form did not say which decision set it carries — reload the page and try again." };
  let user;
  try {
    user = await requireActionPermission("manage_settings");
  } catch (e) {
    if (e instanceof ForbiddenError) return { phase, message: e.message };
    throw e;
  }
  if (phase === "B" && (await hasRecordedPhaseBReview(batchId))) {
    return { phase, message: PHASE_B_REVIEW_RECORDED_MESSAGE };
  }
  const carried = decisionsFromCanonical(str(form, "canonical"));
  if (!carried.ok) return { phase, message: carried.message };
  const previewedDigest = str(form, "digest");
  if (carriageDigest(carried.decisions) !== previewedDigest) {
    return {
      phase,
      message:
        "The decisions changed after the preview — their digest no longer matches the previewed set, so nothing was recorded. Preview the file again before recording the review.",
    };
  }
  try {
    const report =
      phase === "A"
        ? await pricelistApply.reviewBatch(batchId, carried.decisions, user)
        : await pricelistApply.reviewBatchPhaseB(batchId, carried.decisions, user);
    revalidateDoor(batchId);
    return { phase, reviewedDigest: report.digest };
  } catch (e) {
    if (e instanceof PricelistRuleError) return { phase, message: e.message };
    throw e;
  }
}

const NO_REVIEW_MESSAGE = "This list has no recorded review — review its decisions first.";
const NO_PHASE_B_REVIEW_MESSAGE = "This list has no recorded Phase B review — review its options first.";

/** §3.3's journal guard: the segment an apply needs must exist, carry
 * a decisions array, and pass the §5.2 entry-level shape validation.
 * Absent or malformed at any level, the act refuses with its own
 * plain message and the service is never called unshaped. */
async function journalDecisions(batchId: string, phase: "A" | "B"): Promise<ApplyDecisions | null> {
  const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
  if (!batch) return null;
  const journal = readOperateJournal(batch.applyJournal);
  const segment = phase === "A" ? journal.review : journal.phaseB?.review;
  if (!segment || !Array.isArray(segment.decisions)) return null;
  if (decisionEntryViolation(segment.decisions) !== null) return null;
  return { rows: segment.decisions as ApplyDecisions["rows"] };
}

function redirectError(batchId: string, message: string): never {
  redirect(`${operatePath(batchId)}?error=${encodeURIComponent(message)}`);
}

/** Apply (§4.1 step 3): takes NO file — the action reads the batch's
 * journal-recorded decisions (§3.3's guard) and passes { rows } to
 * the service, so the service's digest check can only fail if the
 * journal itself changed. */
export async function applyBatchAction(batchId: string, _form: FormData): Promise<void> {
  const user = await requireActionPermission("manage_settings");
  const decisions = await journalDecisions(batchId, "A");
  if (!decisions) redirectError(batchId, NO_REVIEW_MESSAGE);
  try {
    const report = await pricelistApply.applyBatch(batchId, decisions!, user);
    revalidateDoor(batchId);
    redirect(
      `${operatePath(batchId)}?notice=${encodeURIComponent(
        `List applied — ${report.recordsCreated} records created, ${report.recordsSuperseded} superseded, ${report.recordsRetired} retired, ${report.itemsCreated} products created.`,
      )}`,
    );
  } catch (e) {
    if (e instanceof PricelistRuleError) redirectError(batchId, e.message);
    throw e;
  }
}

/** Apply B (§4.2): the same journal-guarded shape against the Phase B
 * segment. The report's unresolved links are named in the notice and
 * stand in full in the journal report on the page. */
export async function applyPhaseBAction(batchId: string, _form: FormData): Promise<void> {
  const user = await requireActionPermission("manage_settings");
  const decisions = await journalDecisions(batchId, "B");
  if (!decisions) redirectError(batchId, NO_PHASE_B_REVIEW_MESSAGE);
  try {
    const report = await pricelistApply.applyBatchPhaseB(batchId, decisions!, user);
    revalidateDoor(batchId);
    redirect(
      `${operatePath(batchId)}?notice=${encodeURIComponent(
        `Options applied — ${report.linksCreated} links created, ${report.recordsCreated} records created, ${report.itemsCreated} option products created` +
          (report.unresolvedLinks.length > 0
            ? `; ${report.unresolvedLinks.length} link${report.unresolvedLinks.length === 1 ? "" : "s"} could not be resolved and ${report.unresolvedLinks.length === 1 ? "is" : "are"} named in the journal report below.`
            : "."),
      )}`,
    );
  } catch (e) {
    if (e instanceof PricelistRuleError) redirectError(batchId, e.message);
    throw e;
  }
}

/** Retire (§4.4): STAGED-only in the service; success returns to the
 * batch list with a notice, where the batch renders retired. */
export async function retireBatchAction(batchId: string, _form: FormData): Promise<void> {
  const user = await requireActionPermission("manage_settings");
  try {
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batchId } });
    await pricelistRetire.retireBatch(batchId, user);
    revalidatePath("/pricelist");
    redirect(
      `/pricelist?notice=${encodeURIComponent(
        batch
          ? `Retired the ${batch.vendorBrand} list from ${batch.sourceFileName} — it can never be reviewed or applied.`
          : "The list was retired — it can never be reviewed or applied.",
      )}`,
    );
  } catch (e) {
    if (e instanceof PricelistRuleError) redirectError(batchId, e.message);
    throw e;
  }
}
