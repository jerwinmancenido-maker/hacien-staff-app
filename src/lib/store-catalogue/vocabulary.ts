// Category vocabulary (catalogue plan §3.7 / §4.5 / §7 Q2): the governed
// category list lives in the app's versioned settings store (the
// `storeCatalogue` section), edited ONLY through the Category vocabulary
// editor at `approve` — the settings store is generic, so the permission
// check lives here, at the action layer's one helper, and the generic
// settings form has no case for this key (§3.7).
//
// The edit's audit of record is the settings wrapper's own "Settings"
// AuditLog row, written in the same transaction as the new
// SettingsVersion — there is no second, catalogue-specific audit row.
// The editor threads the rendered snapshot's baseVersionId; an
// intervening settings save refuses with SettingsConflictError, which
// surfaces as the editor's reload-and-retry message, never a silent
// overwrite.

import { db } from "../db";
import { can, type PermissionUser } from "../permissions";
import { getSettingsSnapshot, saveSettings } from "../settings";
import { SettingsConflictError } from "../settings/service";
import { CatalogueRuleError } from "./errors";
import { isWellFormedSlug } from "./slug";

export { SettingsConflictError };

export type VocabularyActor = PermissionUser & { id: string };

export type VocabularyDiff = { added: string[]; retired: string[] };

/** Added / retired slugs between two vocabulary lists (order-stable). */
export function vocabularyDiff(before: readonly string[], after: readonly string[]): VocabularyDiff {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return {
    added: after.filter((s) => !beforeSet.has(s)),
    retired: before.filter((s) => !afterSet.has(s)),
  };
}

/** Parse the editor's one-slug-per-line text into a clean slug list. */
export function parseVocabularyText(text: string): { slugs: string[] } | { error: string } {
  const slugs: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const slug = raw.trim().toLowerCase();
    if (!slug) continue;
    if (!isWellFormedSlug(slug)) {
      return { error: `"${raw.trim()}" is not a valid slug — use lowercase letters, numbers and single hyphens only.` };
    }
    if (seen.has(slug)) return { error: `"${slug}" is listed twice — remove the duplicate line.` };
    seen.add(slug);
    slugs.push(slug);
  }
  return { slugs };
}

export type VocabularyHistoryRow = {
  versionId: string;
  version: number;
  effectiveFrom: Date;
  createdById: string | null;
  createdByName: string | null;
  before: string[];
  after: string[];
  added: string[];
  retired: string[];
};

function sectionSlugs(value: unknown): string[] {
  const section = value as { categoryVocabulary?: unknown } | null;
  return Array.isArray(section?.categoryVocabulary)
    ? section.categoryVocabulary.filter((s): s is string => typeof s === "string")
    : [];
}

/**
 * The vocabulary editor's history view (§3.7): the section's
 * SettingsVersion history — version, actor, before/after, with the
 * added/retired slugs derived from each version's before/after.
 */
export async function listVocabularyHistory(limit = 50): Promise<VocabularyHistoryRow[]> {
  const rows = await db.settingsVersion.findMany({
    where: { changedKey: "storeCatalogue" },
    orderBy: { version: "desc" },
    take: limit,
    include: { createdBy: { select: { name: true } } },
  });
  return rows.map((row) => {
    const before = sectionSlugs(row.before);
    const after = sectionSlugs(row.after);
    const diff = vocabularyDiff(before, after);
    return {
      versionId: row.id,
      version: row.version,
      effectiveFrom: row.effectiveFrom,
      createdById: row.createdById,
      createdByName: row.createdBy?.name ?? null,
      before,
      after,
      added: diff.added,
      retired: diff.retired,
    };
  });
}

/**
 * Save a new vocabulary list through the settings wrapper.
 * Refuses non-approve actors (the action layer's check, §4.5) and
 * propagates SettingsConflictError untouched so the caller can surface
 * the reload-and-retry message.
 */
export async function saveVocabulary(
  actor: VocabularyActor,
  slugs: readonly string[],
  baseVersionId: string,
): Promise<{ changed: boolean; version: number }> {
  if (!can(actor, "approve")) {
    throw new CatalogueRuleError("Only an Approver can edit the category list. Ask an Approver to make this change.");
  }
  // The section save replaces the whole storeCatalogue section, so
  // the §4.7 floor divisor (B4) is carried through from the current
  // snapshot — a vocabulary edit must never silently reset it to the
  // interim value.
  const current = await getSettingsSnapshot();
  const result = await saveSettings({
    key: "storeCatalogue",
    value: {
      categoryVocabulary: [...slugs],
      floorDivisor: current.settings.storeCatalogue.floorDivisor,
    },
    userId: actor.id,
    baseVersionId,
  });
  if (!result.ok) {
    const first = Object.values(result.fieldErrors)[0];
    throw new CatalogueRuleError(first ?? "The category list could not be saved.");
  }
  return { changed: result.changed, version: result.version.version };
}

/** The current vocabulary + the snapshot version the editor renders. */
export async function getVocabularyEditorState(): Promise<{ slugs: string[]; baseVersionId: string; version: number }> {
  const snapshot = await getSettingsSnapshot();
  return {
    slugs: [...snapshot.settings.storeCatalogue.categoryVocabulary],
    baseVersionId: snapshot.versionId,
    version: snapshot.version,
  };
}
