// Store Catalogue PR 1 — review round 3 (MySQL).
// The round-2 delta Major: ensureSlug's snapshot-miss retry stepped the
// suffix BLIND (nextSlugCandidate) without passing the stepped candidate
// through the taken-check (live slugs + unconsumed retired slugs in
// StoreCatalogueSlugHistory). The blind step could mint a RETIRED slug
// for a different product, or bump a base slug's trailing -N into
// another product's natural base slug. Round 3 factors the stepping
// into stepToFreeSlug (slug.ts): no candidate is returned without
// passing slugTaken in the current transaction, and candidates already
// tried in the ensureSlug call are never reselected.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { slugify } from "@/lib/store-catalogue";
import { stepToFreeSlug } from "@/lib/store-catalogue/slug";
import { tag } from "./fixtures";

const hasDb = env.hasDb;

describe.skipIf(!hasDb)("Review round 3 — slug stepping never mints a taken or tried slug", () => {
  it("stepping skips a retired, unconsumed slug: live X + retired X-2 mints X-3, not X-2", async () => {
    const t = tag();
    const base = slugify(`Step Widget ${t}`);
    const holder = await db.storeCatalogueItem.create({ data: { productSlug: base } });
    const other = await db.storeCatalogueItem.create({ data: {} });
    await db.storeCatalogueSlugHistory.create({
      data: { catalogueItemId: other.id, slug: `${base}-2`, consumedAt: null },
    });
    // The snapshot-miss seam: ensureSlug's write of `base` just failed and
    // the blind step would have written `${base}-2` unchecked. The checked
    // step, driven inside a transaction, must land on `${base}-3`.
    const minted = await db.$transaction(async (tx) =>
      stepToFreeSlug(tx, `${base}-2`, holder.id, new Set([base])),
    );
    expect(minted).toBe(`${base}-3`);
    expect(holder.id).not.toBe(other.id);
  });

  it("stepping never reselects a candidate already tried in this call, even when it is not taken", async () => {
    const t = tag();
    const base = slugify(`Tried Widget ${t}`);
    const self = await db.storeCatalogueItem.create({ data: {} });
    const minted = await db.$transaction(async (tx) =>
      stepToFreeSlug(tx, `${base}-5`, self.id, new Set([`${base}-5`])),
    );
    expect(minted).toBe(`${base}-6`);
  });
});
