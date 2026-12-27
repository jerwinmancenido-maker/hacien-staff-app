// Pricelist operator door (Release 35) — action-level pins, plan §7
// items 1, 2, 4, 5, 6, 7, 8 (item 3's shape classes are pinned pure
// in tests/pricelist-operator-door.test.ts; item 9's rendered check
// is the release coordinator's). The tests call the door's ACTIONS
// themselves, with the session actor mocked at the current-user seam
// (the customer-action precedent) and the services REAL — staging,
// review, apply and retire all run against the test database.
//
// Runs on MySQL 8 (TEST_DATABASE_URL); skipped without it.

import { afterEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

const actorBox = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/auth/current-user", async () => {
  const { can, ForbiddenError } = await import("@/lib/permissions");
  return {
    ForbiddenError,
    requireActionPermission: async (permission: "manage_settings") => {
      const user = actorBox.current;
      if (!user || !can(user as never, permission)) throw new ForbiddenError();
      return user;
    },
  };
});

import { db } from "@/lib/db";
import { ForbiddenError } from "@/lib/permissions";
import { pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { pricelistApply, type ApplyDecisions, type RowDecision } from "@/lib/pricelist/apply";
import { pricelistRetire } from "@/lib/pricelist/retire";
import {
  applyBatchAction,
  applyPhaseBAction,
  previewDecisionsAction,
  retireBatchAction,
  reviewDecisionsAction,
} from "@/app/(app)/pricelist/[batchId]/operate/actions";
import { PHASE_B_REVIEW_RECORDED_MESSAGE, type OperatePreviewState } from "@/lib/pricelist/decision-file";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock\n";

type Actor = Awaited<ReturnType<typeof makeUser>>;

async function asActor<T>(actor: Actor, fn: () => Promise<T>): Promise<T> {
  actorBox.current = actor as unknown as Record<string, unknown>;
  try {
    return await fn();
  } finally {
    actorBox.current = null;
  }
}

async function stageCsv(actor: Actor, text: string, overrides: Record<string, unknown> = {}) {
  return pricelistImportStaging.stage(
    {
      supplierCode: `R35-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "r35-list.csv",
      bytes: new TextEncoder().encode(`${text}RUN-${tag()},,,,,,,,\n`),
      today: TODAY,
      ...overrides,
    },
    actor,
  );
}

/** A server-block sheet: unit rows, then a HARD DRIVE option block. */
function serverCsv(t: string, unitCodes: string[]): string {
  let out = HEADER;
  for (const code of unitCodes) out += `${code},TestServer ${code},,,500000,2027-01-05,2027-01-31,\n`;
  out += "HARD DRIVE,,,,,,,,\n";
  out += `OPT-${t},Test HDD ${t},,,20000,2027-01-05,2027-01-31,\n`;
  return out;
}

type StagedRow = Awaited<ReturnType<typeof rowsOf>>[number];
async function rowsOf(batchId: string) {
  return db.pricelistImportRow.findMany({
    where: { batchId },
    orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
  });
}

function decisionsFor(rows: StagedRow[], phase: "A" | "B", skipCodes: string[] = []): ApplyDecisions {
  const out: RowDecision[] = [];
  for (const row of rows) {
    if (phase === "B" ? !row.optionAttach : row.optionAttach) continue;
    const base: RowDecision = { rowId: row.id, action: "apply" };
    if (
      row.classification === "REJECTED" ||
      row.classification === "MATCHED_UNCHANGED" ||
      row.classification === "REMOVED" ||
      skipCodes.includes(row.distributorPartCode ?? "")
    ) {
      base.action = "skip";
    }
    if (base.action === "apply" && (row.classification === "CANDIDATE" || row.classification === "NEAR_MATCH")) {
      base.createItem = { unit: "pc" };
    }
    out.push(base);
  }
  return { rows: out };
}

async function batchOf(batchId: string) {
  return db.pricelistImportBatch.findUniqueOrThrow({ where: { id: batchId } });
}

function journalOf(batch: Awaited<ReturnType<typeof batchOf>>) {
  return (batch.applyJournal as {
    review?: { digest: string; decisions: RowDecision[] };
    apply?: { appliedById: string };
    phaseB?: { review?: { digest: string }; apply?: { linksCreated: number; unresolvedLinks: { unitCode: string | null }[] } };
  } | null) ?? {};
}

function fileForm(decisions: unknown, phase: "A" | "B", name = "decisions.json"): FormData {
  const fd = new FormData();
  fd.set("phase", phase);
  fd.set("file", new File([JSON.stringify(decisions)], name, { type: "application/json" }));
  return fd;
}

function reviewForm(preview: OperatePreviewState, phase: "A" | "B"): FormData {
  const fd = new FormData();
  fd.set("phase", phase);
  fd.set("canonical", preview.canonical);
  fd.set("digest", preview.digest);
  return fd;
}

async function previewOk(actor: Actor, batchId: string, decisions: unknown, phase: "A" | "B"): Promise<OperatePreviewState> {
  const state = await asActor(actor, () => previewDecisionsAction(batchId, {}, fileForm(decisions, phase)));
  expect(state.message).toBeUndefined();
  expect(state.preview).toBeTruthy();
  return state.preview!;
}

async function redirectUrl(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    const m = /NEXT_REDIRECT (.+)/.exec((e as Error).message);
    if (m) return decodeURIComponent(m[1]!);
    throw e;
  }
  throw new Error("expected the action to redirect");
}

afterEach(() => {
  vi.restoreAllMocks();
  actorBox.current = null;
});

describe.skipIf(!hasDb)("operator door — §7.1 auth gate: all five actions refuse a non-admin and never call a service", () => {
  it("preview and review return the permission refusal in state", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const report = await stageCsv(admin, HEADER + `AG-1,Auth Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    const decisions = decisionsFor(rows, "A");
    const reviewSpy = vi.spyOn(pricelistApply, "reviewBatch");
    const reviewBSpy = vi.spyOn(pricelistApply, "reviewBatchPhaseB");

    const preview = await asActor(staff, () => previewDecisionsAction(batchId, {}, fileForm(decisions, "A")));
    expect(preview.message).toBe("You don't have permission to do that.");
    expect(preview.preview).toBeUndefined();

    const good = await previewOk(admin, batchId, decisions, "A");
    reviewSpy.mockClear();
    reviewBSpy.mockClear();
    const review = await asActor(staff, () => reviewDecisionsAction(batchId, {}, reviewForm(good, "A")));
    expect(review.message).toBe("You don't have permission to do that.");
    expect(review.reviewedDigest).toBeUndefined();
    expect(reviewSpy).not.toHaveBeenCalled();
    expect(reviewBSpy).not.toHaveBeenCalled();
    expect((await batchOf(batchId)).status).toBe("STAGED");
  });

  it("apply, apply B and retire throw the permission refusal", async () => {
    const admin = await makeUser("costs");
    const staff = await makeUser("staff");
    const report = await stageCsv(admin, HEADER + `AG-2,Auth Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const applySpy = vi.spyOn(pricelistApply, "applyBatch");
    const applyBSpy = vi.spyOn(pricelistApply, "applyBatchPhaseB");
    const retireSpy = vi.spyOn(pricelistRetire, "retireBatch");

    await expect(asActor(staff, () => applyBatchAction(batchId, new FormData()))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(asActor(staff, () => applyPhaseBAction(batchId, new FormData()))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(asActor(staff, () => retireBatchAction(batchId, new FormData()))).rejects.toBeInstanceOf(ForbiddenError);
    expect(applySpy).not.toHaveBeenCalled();
    expect(applyBSpy).not.toHaveBeenCalled();
    expect(retireSpy).not.toHaveBeenCalled();
    expect((await batchOf(batchId)).status).toBe("STAGED");
  });
});

describe.skipIf(!hasDb)("operator door — §7.2 file rails at the preview action", () => {
  it("each rail refuses with its plain message and zero service calls", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + `FR-1,Rail Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const spy = vi.spyOn(pricelistApply, "reviewBatch");
    const run = (fd: FormData) => asActor(admin, () => previewDecisionsAction(batchId, {}, fd));
    const withFile = (file: File | null) => {
      const fd = new FormData();
      fd.set("phase", "A");
      if (file) fd.set("file", file);
      return fd;
    };

    expect((await run(withFile(null))).message).toBe("Choose a decision file first.");
    expect((await run(withFile(new File([""], "empty.json")))).message).toContain("is empty");
    expect((await run(withFile(new File([" ".repeat(1024 * 1024 + 1)], "big.json")))).message).toContain("larger than 1 MB");
    expect((await run(withFile(new File(["{}"], "decisions.txt")))).message).toContain("Only .json files");
    const broken = await run(withFile(new File(["{nope"], "broken.json")));
    expect(broken.message).toContain("broken.json");
    expect(broken.message).toContain("not valid JSON");
    expect(spy).not.toHaveBeenCalled();
    expect((await batchOf(batchId)).status).toBe("STAGED");
  });
});

describe.skipIf(!hasDb)("operator door — §7.4 digest discipline", () => {
  it("preview writes nothing; a tampered carriage refuses and the batch stays STAGED; the untampered carriage records the review under the preview digest", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + `DG-1,Digest Widget ${tag()},,,100,2027-01-05,2027-01-31,\nDG-2,Digest Widget Two ${tag()},,,200,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    const decisions = decisionsFor(rows, "A");

    const before = await batchOf(batchId);
    const preview = await previewOk(admin, batchId, decisions, "A");
    expect(preview.decidedRows).toBe(decisions.rows.length);
    const afterPreview = await batchOf(batchId);
    // Dry-run purity: status and journal byte-identical.
    expect(afterPreview.status).toBe(before.status);
    expect(JSON.stringify(afterPreview.applyJournal)).toBe(JSON.stringify(before.applyJournal));

    // Tamper: flip one decision inside the carried canonical string.
    const carried = JSON.parse(preview.canonical) as { action: string }[];
    carried[0]!.action = carried[0]!.action === "apply" ? "skip" : "apply";
    const tampered = new FormData();
    tampered.set("phase", "A");
    tampered.set("canonical", JSON.stringify(carried));
    tampered.set("digest", preview.digest);
    const refused = await asActor(admin, () => reviewDecisionsAction(batchId, {}, tampered));
    expect(refused.message).toContain("changed after the preview");
    expect(refused.reviewedDigest).toBeUndefined();
    expect((await batchOf(batchId)).status).toBe("STAGED");

    // Untampered: the review lands under the preview's own digest.
    const reviewed = await asActor(admin, () => reviewDecisionsAction(batchId, {}, reviewForm(preview, "A")));
    expect(reviewed.message).toBeUndefined();
    expect(reviewed.reviewedDigest).toBe(preview.digest);
    const batch = await batchOf(batchId);
    expect(batch.status).toBe("REVIEWED");
    expect(journalOf(batch).review?.digest).toBe(preview.digest);
  });
});

describe.skipIf(!hasDb)("operator door — §7.5 happy paths in the services' real order", () => {
  it("Phase B review on STAGED → Phase A review → Phase A apply → Phase B apply, with a link created and an unresolved link named", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const supplierCode = `R35-${t}`;
    const report = await stageCsv(admin, serverCsv(t, [`SVR-KEEP-${t}`, `SVR-SKIP-${t}`]), {
      supplierCode,
      vendorBrand: "Dell",
      profile: "server-block",
      sourceFileName: `r35-srv-${t}.csv`,
    });
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    const optionRows = rows.filter((r) => r.optionAttach);
    expect(optionRows).toHaveLength(1);
    expect(optionRows[0]!.classification).toBe("CANDIDATE");

    // Phase B first, while STAGED (§4.2's order): preview → review.
    const bDecisions = decisionsFor(rows, "B");
    const bPreview = await previewOk(admin, batchId, bDecisions, "B");
    const bReviewed = await asActor(admin, () => reviewDecisionsAction(batchId, {}, reviewForm(bPreview, "B")));
    expect(bReviewed.reviewedDigest).toBe(bPreview.digest);
    let batch = await batchOf(batchId);
    expect(batch.status).toBe("STAGED"); // a Phase B review does not move the batch
    expect(journalOf(batch).phaseB?.review?.digest).toBe(bPreview.digest);

    // Phase A: preview → review → apply. The second unit is skipped,
    // so its Item never exists — its Phase B link stays unresolved.
    const aDecisions = decisionsFor(rows, "A", [`SVR-SKIP-${t}`]);
    const aPreview = await previewOk(admin, batchId, aDecisions, "A");
    const aReviewed = await asActor(admin, () => reviewDecisionsAction(batchId, {}, reviewForm(aPreview, "A")));
    expect(aReviewed.reviewedDigest).toBe(aPreview.digest);
    expect(journalOf(await batchOf(batchId)).phaseB?.review?.digest).toBe(bPreview.digest); // Phase B segment survived

    const appliedUrl = await redirectUrl(asActor(admin, () => applyBatchAction(batchId, new FormData())));
    expect(appliedUrl).toContain("/operate?notice=");
    expect(appliedUrl).toContain("List applied");
    batch = await batchOf(batchId);
    expect(batch.status).toBe("APPLIED");

    // Phase B apply through the door: one link lands (kept unit), one
    // is named unresolved (skipped unit).
    const bUrl = await redirectUrl(asActor(admin, () => applyPhaseBAction(batchId, new FormData())));
    expect(bUrl).toContain("Options applied");
    expect(bUrl).toContain("1 links created");
    batch = await batchOf(batchId);
    const phaseBApply = journalOf(batch).phaseB?.apply;
    expect(phaseBApply?.linksCreated).toBe(1);
    expect(phaseBApply?.unresolvedLinks).toHaveLength(1);
    expect(phaseBApply?.unresolvedLinks[0]!.unitCode).toBe(`SVR-SKIP-${t}`);
    const links = await db.itemOptionLink.findMany({ where: { batchId, voidedAt: null } });
    expect(links).toHaveLength(1);
  });

  it("a zero-option batch's Phase B preview surfaces the service's no-Phase-B refusal verbatim", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + `ZO-1,Plain Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    expect(rows.some((r) => r.optionAttach)).toBe(false);
    const state = await asActor(admin, () => previewDecisionsAction(batchId, {}, fileForm({ rows: [] }, "B", "none.B.json")));
    expect(state.message).toBe("This list carries no option rows — there is no Phase B (options) decision set for it.");
  });

  it("retire on a STAGED batch lands RETIRED with the service's audit row", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + `RT-1,Retire Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const url = await redirectUrl(asActor(admin, () => retireBatchAction(batchId, new FormData())));
    expect(url).toContain("/pricelist?notice=");
    expect(url).toContain("Retired");
    expect((await batchOf(batchId)).status).toBe("RETIRED");
    const audits = await db.auditLog.findMany({ where: { entityType: "PricelistImportBatch", entityId: batchId } });
    const retireAudit = audits.find((a) => (a.after as { status?: string } | null)?.status === "RETIRED");
    expect(retireAudit).toBeTruthy();
    expect(retireAudit!.userId).toBe(admin.id);
  });
});

describe.skipIf(!hasDb)("operator door — a recorded Phase B review cannot be replaced (scenario S-14)", () => {
  it("a second Phase B preview and review both refuse plainly, make no service call, and the recorded segment is byte-identical; Phase A is unaffected", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const report = await stageCsv(admin, serverCsv(t, [`SVR-RR-${t}`]), {
      supplierCode: `R35-${t}`,
      vendorBrand: "Dell",
      profile: "server-block",
      sourceFileName: `r35-rr-${t}.csv`,
    });
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    const optionRow = rows.find((r) => r.optionAttach)!;

    // Two DIFFERENT valid Phase B sets, both previewed while no
    // review stands yet (previews are dry runs and write nothing).
    const first = decisionsFor(rows, "B");
    const second: ApplyDecisions = { rows: [{ rowId: optionRow.id, action: "skip" }] };
    const firstPreview = await previewOk(admin, batchId, first, "B");
    const secondPreview = await previewOk(admin, batchId, second, "B");
    expect(secondPreview.digest).not.toBe(firstPreview.digest);

    // Record the first set through the door.
    const recorded = await asActor(admin, () => reviewDecisionsAction(batchId, {}, reviewForm(firstPreview, "B")));
    expect(recorded.reviewedDigest).toBe(firstPreview.digest);
    const journalAfterFirst = JSON.stringify((await batchOf(batchId)).applyJournal);
    const reviewBSpy = vi.spyOn(pricelistApply, "reviewBatchPhaseB");

    // Preview of the second set now refuses in state — no service call.
    const previewRefused = await asActor(admin, () => previewDecisionsAction(batchId, {}, fileForm(second, "B", "second.B.json")));
    expect(previewRefused.message).toBe(PHASE_B_REVIEW_RECORDED_MESSAGE);
    expect(previewRefused.preview).toBeUndefined();

    // A direct review submit of the second (already-previewed) set
    // refuses the same way — no service call, no overwrite.
    const reviewRefused = await asActor(admin, () => reviewDecisionsAction(batchId, {}, reviewForm(secondPreview, "B")));
    expect(reviewRefused.message).toBe(PHASE_B_REVIEW_RECORDED_MESSAGE);
    expect(reviewRefused.reviewedDigest).toBeUndefined();
    expect(reviewBSpy).not.toHaveBeenCalled();

    // The recorded Phase B segment is byte-identical to the first.
    const after = await batchOf(batchId);
    expect(JSON.stringify(after.applyJournal)).toBe(journalAfterFirst);
    expect(journalOf(after).phaseB?.review?.digest).toBe(firstPreview.digest);

    // Phase A control: the Phase A flow is unaffected — preview and
    // review still land, and the Phase B segment survives them.
    const aDecisions = decisionsFor(rows, "A");
    const aPreview = await previewOk(admin, batchId, aDecisions, "A");
    const aReviewed = await asActor(admin, () => reviewDecisionsAction(batchId, {}, reviewForm(aPreview, "A")));
    expect(aReviewed.reviewedDigest).toBe(aPreview.digest);
    expect((await batchOf(batchId)).status).toBe("REVIEWED");
    expect(journalOf(await batchOf(batchId)).phaseB?.review?.digest).toBe(firstPreview.digest);
  });
});

describe.skipIf(!hasDb)("operator door — §7.6 refusal surfacing", () => {
  it("a set naming another batch's rowId surfaces validateDecisions' verbatim message at preview", async () => {
    const admin = await makeUser("costs");
    const one = await stageCsv(admin, HEADER + `XB-1,Widget One ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const two = await stageCsv(admin, HEADER + `XB-2,Widget Two ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const foreign = decisionsFor(await rowsOf(one.batchId!), "A");
    const state = await asActor(admin, () => previewDecisionsAction(two.batchId!, {}, fileForm(foreign, "A")));
    expect(state.message).toBe("A decision names a row that is not in this batch — reload the staged list.");
    expect(state.preview).toBeUndefined();
  });

  it("retire on a REVIEWED batch surfaces the service's refusal verbatim", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + `XB-3,Reviewed Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    await pricelistApply.reviewBatch(batchId, decisionsFor(rows, "A"), admin);
    const url = await redirectUrl(asActor(admin, () => retireBatchAction(batchId, new FormData())));
    expect(url).toContain("/operate?error=");
    expect(url).toContain("Only a staged batch can be retired — this batch is reviewed.");
    expect((await batchOf(batchId)).status).toBe("REVIEWED");
  });

  it("a Phase B review attempted on an APPLIED batch surfaces the service's verbatim refusal", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const report = await stageCsv(admin, serverCsv(t, [`SVR-PB-${t}`]), {
      supplierCode: `R35-${t}`,
      vendorBrand: "Dell",
      profile: "server-block",
      sourceFileName: `r35-pb-${t}.csv`,
    });
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    await pricelistApply.reviewBatch(batchId, decisionsFor(rows, "A"), admin);
    await pricelistApply.applyBatch(batchId, decisionsFor(rows, "A"), admin, { today: TODAY });
    const state = await asActor(admin, () =>
      previewDecisionsAction(batchId, {}, fileForm(decisionsFor(rows, "B"), "B", "late.B.json")),
    );
    expect(state.message).toBe(
      "Phase B decisions are reviewed while the list is staged or under review, before either phase applies — this one has already moved on.",
    );
  });

  it("both apply actions refuse plainly with no recorded review — no service call, no throw", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + `XB-4,Unreviewed Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const applySpy = vi.spyOn(pricelistApply, "applyBatch");
    const applyBSpy = vi.spyOn(pricelistApply, "applyBatchPhaseB");

    const urlA = await redirectUrl(asActor(admin, () => applyBatchAction(batchId, new FormData())));
    expect(urlA).toContain("/operate?error=");
    expect(urlA).toContain("This list has no recorded review — review its decisions first.");
    const urlB = await redirectUrl(asActor(admin, () => applyPhaseBAction(batchId, new FormData())));
    expect(urlB).toContain("This list has no recorded Phase B review — review its options first.");
    expect(applySpy).not.toHaveBeenCalled();
    expect(applyBSpy).not.toHaveBeenCalled();
  });

  it("an apply action facing a malformed journal segment returns the same plain refusal", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + `XB-5,Malformed Widget ${tag()},,,100,2027-01-05,2027-01-31,\n`);
    const batchId = report.batchId!;
    const applySpy = vi.spyOn(pricelistApply, "applyBatch");

    await db.pricelistImportBatch.update({
      where: { id: batchId },
      data: { status: "REVIEWED", applyJournal: { review: { digest: "x", decisions: "not-an-array" } } },
    });
    const url1 = await redirectUrl(asActor(admin, () => applyBatchAction(batchId, new FormData())));
    expect(url1).toContain("This list has no recorded review — review its decisions first.");

    await db.pricelistImportBatch.update({
      where: { id: batchId },
      data: { applyJournal: { review: { digest: "x", decisions: [{ rowId: 42, action: "apply" }] } } },
    });
    const url2 = await redirectUrl(asActor(admin, () => applyBatchAction(batchId, new FormData())));
    expect(url2).toContain("This list has no recorded review — review its decisions first.");
    expect(applySpy).not.toHaveBeenCalled();
  });
});

describe.skipIf(!hasDb)("operator door — §7.7 concurrency: two reviews of one pair race", () => {
  it("the loser surfaces the verbatim one-REVIEWED-per-pair refusal and writes nothing extra", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `R35-${tag()}`;
    const one = await stageCsv(admin, HEADER + `CC-1,Race Widget One ${tag()},,,100,2027-01-05,2027-01-31,\n`, { supplierCode });
    const two = await stageCsv(admin, HEADER + `CC-2,Race Widget Two ${tag()},,,200,2027-01-05,2027-01-31,\n`, { supplierCode });
    const p1 = await previewOk(admin, one.batchId!, decisionsFor(await rowsOf(one.batchId!), "A"), "A");
    const p2 = await previewOk(admin, two.batchId!, decisionsFor(await rowsOf(two.batchId!), "A"), "A");

    const results = await Promise.all([
      asActor(admin, () => reviewDecisionsAction(one.batchId!, {}, reviewForm(p1, "A"))),
      asActor(admin, () => reviewDecisionsAction(two.batchId!, {}, reviewForm(p2, "A"))),
    ]);
    const winners = results.filter((r) => r.reviewedDigest);
    const losers = results.filter((r) => r.message);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]!.message).toBe(
      "Another list for this supplier and brand is already reviewed and waiting to apply — apply it or roll it back first.",
    );
    const b1 = await batchOf(one.batchId!);
    const b2 = await batchOf(two.batchId!);
    expect([b1.status, b2.status].sort()).toEqual(["REVIEWED", "STAGED"]);
    const loserBatch = b1.status === "STAGED" ? b1 : b2;
    expect(journalOf(loserBatch).review).toBeUndefined();
  });
});

describe.skipIf(!hasDb)("operator door — §7.8 stale rendering seeds", () => {
  it("a stale STAGED batch's review submits surface the service's stale refusal verbatim", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `R35-${tag()}`;
    const item = await db.item.create({
      data: { name: `Stale Widget ${tag()}`, brand: "Canon", sku: `ST-${tag()}`, unit: "pc", kind: "GOODS", active: true },
    });
    const first = await stageCsv(admin, HEADER + `${item.sku},Stale Widget,,,1000,2027-01-05,2027-01-31,\n`, { supplierCode });
    const firstRows = await rowsOf(first.batchId!);
    await pricelistApply.reviewBatch(first.batchId!, decisionsFor(firstRows, "A"), admin);
    await pricelistApply.applyBatch(first.batchId!, decisionsFor(firstRows, "A"), admin, { today: TODAY });

    const successor = await stageCsv(admin, HEADER + `${item.sku},Stale Widget,,,1100,2027-02-01,2027-02-28,\n`, {
      supplierCode,
      listDate: new Date("2027-02-01T00:00:00Z"),
      validUntil: new Date("2027-02-28T00:00:00Z"),
    });
    const sibling = await stageCsv(
      admin,
      HEADER + `${item.sku},Stale Widget,,,1000,2027-01-05,2027-01-31,\nSB-2,Sibling Widget ${tag()},,,500,2027-02-01,2027-02-28,\n`,
      { supplierCode, listDate: new Date("2027-02-01T00:00:00Z"), validUntil: new Date("2027-02-28T00:00:00Z") },
    );
    const siblingRows = await rowsOf(sibling.batchId!);
    await pricelistApply.reviewBatch(sibling.batchId!, decisionsFor(siblingRows, "A"), admin);
    await pricelistApply.applyBatch(sibling.batchId!, decisionsFor(siblingRows, "A"), admin, { today: TODAY });

    const marked = await batchOf(successor.batchId!);
    expect(marked.status).toBe("STAGED");
    expect(marked.classificationStale).toBe(true);

    const successorRows = await rowsOf(successor.batchId!);
    const state = await asActor(admin, () =>
      previewDecisionsAction(successor.batchId!, {}, fileForm(decisionsFor(successorRows, "A"), "A")),
    );
    expect(state.message).toBe(
      "This list's classification no longer matches the state it was staged against — re-classify it before reviewing.",
    );
    expect(state.preview).toBeUndefined();
  });

  it("retire on a stale STAGED batch succeeds (the service carries no stale check)", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `R35-${tag()}`;
    const item = await db.item.create({
      data: { name: `Stale Retire Widget ${tag()}`, brand: "Canon", sku: `SR-${tag()}`, unit: "pc", kind: "GOODS", active: true },
    });
    const first = await stageCsv(admin, HEADER + `${item.sku},Stale Retire Widget,,,1000,2027-01-05,2027-01-31,\n`, { supplierCode });
    const firstRows = await rowsOf(first.batchId!);
    await pricelistApply.reviewBatch(first.batchId!, decisionsFor(firstRows, "A"), admin);
    await pricelistApply.applyBatch(first.batchId!, decisionsFor(firstRows, "A"), admin, { today: TODAY });
    const successor = await stageCsv(admin, HEADER + `${item.sku},Stale Retire Widget,,,1100,2027-02-01,2027-02-28,\n`, {
      supplierCode,
      listDate: new Date("2027-02-01T00:00:00Z"),
      validUntil: new Date("2027-02-28T00:00:00Z"),
    });
    const sibling = await stageCsv(
      admin,
      HEADER + `${item.sku},Stale Retire Widget,,,1000,2027-01-05,2027-01-31,\nSB-3,Sibling Widget ${tag()},,,500,2027-02-01,2027-02-28,\n`,
      { supplierCode, listDate: new Date("2027-02-01T00:00:00Z"), validUntil: new Date("2027-02-28T00:00:00Z") },
    );
    const siblingRows = await rowsOf(sibling.batchId!);
    await pricelistApply.reviewBatch(sibling.batchId!, decisionsFor(siblingRows, "A"), admin);
    await pricelistApply.applyBatch(sibling.batchId!, decisionsFor(siblingRows, "A"), admin, { today: TODAY });
    expect((await batchOf(successor.batchId!)).classificationStale).toBe(true);

    const url = await redirectUrl(asActor(admin, () => retireBatchAction(successor.batchId!, new FormData())));
    expect(url).toContain("/pricelist?notice=");
    expect((await batchOf(successor.batchId!)).status).toBe("RETIRED");
  });

  it("the demoted-batch seed: STAGED + spent Phase A segment + surviving Phase B review (the §3.2 branch-2 render state)", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const report = await stageCsv(admin, serverCsv(t, [`SVR-DM-${t}`]), {
      supplierCode: `R35-${t}`,
      vendorBrand: "Dell",
      profile: "server-block",
      sourceFileName: `r35-dm-${t}.csv`,
    });
    const batchId = report.batchId!;
    const rows = await rowsOf(batchId);
    await pricelistApply.reviewBatchPhaseB(batchId, decisionsFor(rows, "B"), admin);
    await pricelistApply.reviewBatch(batchId, decisionsFor(rows, "A"), admin);
    expect((await batchOf(batchId)).status).toBe("REVIEWED");

    // The demotion write itself, exactly as the marking pass makes
    // it (markBatchStale: flag set, REVIEWED → STAGED, journal
    // untouched — both review segments survive).
    await db.pricelistImportBatch.update({
      where: { id: batchId },
      data: { status: "STAGED", classificationStale: true },
    });
    const demoted = await batchOf(batchId);
    expect(demoted.status).toBe("STAGED");
    expect(demoted.classificationStale).toBe(true);
    const journal = journalOf(demoted);
    expect(journal.review?.digest).toBeTruthy(); // spent Phase A segment still in the journal
    expect(journal.phaseB?.review?.digest).toBeTruthy(); // surviving Phase B review — branch 2's key
    expect(journal.phaseB?.apply).toBeUndefined(); // no Apply B button state
    expect(rows.some((r) => r.optionAttach)).toBe(true); // fresh Phase A flow renders beside it
  });

  it("a Phase B apply whose limb check really fails leaves the batch APPLIED + stale with Phase A standing; the retry after restoration is the cure", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const supplierCode = `R35-${t}`;
    const stageOpts = { supplierCode, vendorBrand: "Dell", profile: "server-block" as const };

    // Batch X: review B, review A, apply A — all through the services.
    const x = await stageCsv(admin, serverCsv(t, [`SVR-X-${t}`]), { ...stageOpts, sourceFileName: `r35-x-${t}.csv` });
    const xRows = await rowsOf(x.batchId!);
    await pricelistApply.reviewBatchPhaseB(x.batchId!, decisionsFor(xRows, "B"), admin);
    await pricelistApply.reviewBatch(x.batchId!, decisionsFor(xRows, "A"), admin);
    await pricelistApply.applyBatch(x.batchId!, decisionsFor(xRows, "A"), admin, { today: TODAY });
    expect((await batchOf(x.batchId!)).status).toBe("APPLIED");

    // Batch Y of the SAME lineage (same pair, same list date, staged
    // later) applies — Y now stands at the lineage head, so X's
    // Phase B limb (i) genuinely fails at its apply: its snapshot
    // predecessor (itself, via its own Phase A) no longer stands.
    const y = await stageCsv(admin, HEADER + `SVR-Y-${t},TestServer Y ${t},,,700000,2027-01-05,2027-01-31,\n`, {
      ...stageOpts,
      sourceFileName: `r35-y-${t}.csv`,
      confirmDifferentFileName: true,
    });
    const yRows = await rowsOf(y.batchId!);
    expect((await batchOf(y.batchId!)).lineageLabel).toBe((await batchOf(x.batchId!)).lineageLabel);
    await pricelistApply.reviewBatch(y.batchId!, decisionsFor(yRows, "A"), admin);
    await pricelistApply.applyBatch(y.batchId!, decisionsFor(yRows, "A"), admin, { today: TODAY });

    const refusedUrl = await redirectUrl(asActor(admin, () => applyPhaseBAction(x.batchId!, new FormData())));
    expect(refusedUrl).toContain("/operate?error=");
    expect(refusedUrl).toContain("This list's classification is stale —");
    expect(refusedUrl).toContain("Nothing was applied in Phase B");
    const stranded = await batchOf(x.batchId!);
    expect(stranded.status).toBe("APPLIED"); // Phase A stands
    expect(stranded.classificationStale).toBe(true); // the failed attempt's own catch marked it
    expect(journalOf(stranded).phaseB?.apply).toBeUndefined();

    // Restoration: rolling Y back returns X to the lineage head; the
    // door's Apply B retry then passes its limbs and clears the mark
    // itself (§11 Case 2, the door path).
    await pricelistApply.rollbackBatch(y.batchId!, admin);
    const curedUrl = await redirectUrl(asActor(admin, () => applyPhaseBAction(x.batchId!, new FormData())));
    expect(curedUrl).toContain("Options applied");
    const cured = await batchOf(x.batchId!);
    expect(cured.classificationStale).toBe(false);
    expect(journalOf(cured).phaseB?.apply).toBeTruthy();
  });
});
