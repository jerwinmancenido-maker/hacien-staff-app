// Product slugs (detail plan §6.2): generated from brand + model + name,
// deduplicated with a numeric suffix against live slugs AND all retired
// (unconsumed) slugs in StoreCatalogueSlugHistory. A record may reclaim its
// OWN retired slug — its own history rows never block it.

import type { Tx } from "../db";

export function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 140)
    .replace(/-+$/g, "");
}

export function isWellFormedSlug(value: string): boolean {
  return value.length > 0 && value.length <= 140 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

async function slugTaken(tx: Tx, slug: string, selfId: string | null): Promise<boolean> {
  const live = await tx.storeCatalogueItem.findFirst({
    where: { productSlug: slug, ...(selfId ? { NOT: { id: selfId } } : {}) },
    select: { id: true },
  });
  if (live) return true;
  const retired = await tx.storeCatalogueSlugHistory.findFirst({
    where: { slug, consumedAt: null, ...(selfId ? { NOT: { catalogueItemId: selfId } } : {}) },
    select: { id: true },
  });
  return !!retired;
}

/** True when another record holds the slug live or retired it (unconsumed). */
export async function slugHeldByAnother(tx: Tx, slug: string, selfId: string): Promise<boolean> {
  return slugTaken(tx, slug, selfId);
}

export async function generateProductSlug(
  tx: Tx,
  parts: readonly (string | null | undefined)[],
  selfId: string | null,
): Promise<string> {
  const base = slugify(parts.filter(Boolean).join(" ")) || "product";
  let candidate = base;
  for (let n = 2; await slugTaken(tx, candidate, selfId); n++) {
    const suffix = `-${n}`;
    candidate = `${base.slice(0, 140 - suffix.length)}${suffix}`;
  }
  return candidate;
}
