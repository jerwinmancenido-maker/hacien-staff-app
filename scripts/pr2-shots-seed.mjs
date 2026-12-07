#!/usr/bin/env node
/** PR 2 visual-proof seed: catalogue demo rows in hacien_pr2shots only.
 * Direct Prisma writes (a demo seed, not a service claim): a draft in
 * preparation missing its photo, an ignored draft, a live listing with
 * a photo, a not-yet-catalogued item, and a governed vocabulary. */
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const url = process.env.DATABASE_URL || "";
if (!url.includes("pr2shots")) throw new Error("Refusing: DATABASE_URL must point at the pr2shots DB.");

const admin = await db.user.findUnique({ where: { email: "jerwin@example.com" } });
if (!admin) throw new Error("Seed user jerwin@example.com missing — run prisma seed first.");

async function mkItem(name, sku, extra = {}) {
  return db.item.create({
    data: { name, brand: "Acme", model: "Pro", category: "Software", sku, unit: "pc", kind: "GOODS", active: true, ...extra },
  });
}

// Vocabulary via a new SettingsVersion row (mirrors the wrapper's shape).
const latest = await db.settingsVersion.findFirst({ orderBy: { version: "desc" } });
const data = typeof latest.data === "object" && latest.data ? latest.data : {};
const vocab = ["software", "networking", "peripherals"];
await db.settingsVersion.create({
  data: {
    version: latest.version + 1,
    data: { ...data, storeCatalogue: { categoryVocabulary: vocab } },
    changedKey: "storeCatalogue",
    before: { categoryVocabulary: [] },
    after: { categoryVocabulary: vocab },
    createdById: admin.id,
  },
});

const draftItem = await mkItem("Acme Cloud Backup 1TB", "ACME-BKP-1TB", { defaultUnitPrice: 4200 });
const draft = await db.storeCatalogueItem.create({
  data: {
    itemId: draftItem.id,
    sellingPrice: 4500,
    priceState: "INDICATIVE",
    availability: "QUOTE_ONLY",
    publicShortDescription: "Automatic cloud backup for one workstation, set up by HACIEN.",
    storeCategorySlug: "software",
    seoTitle: "Acme Cloud Backup 1TB — HACIEN",
    showOnWebsite: true,
    draftDisposition: "in_preparation",
  },
});

const ignoredItem = await mkItem("Legacy Serial Cable (one-off)", "LEG-SER-001");
await db.storeCatalogueItem.create({
  data: {
    itemId: ignoredItem.id,
    priceState: "ON_QUOTATION",
    availability: "QUOTE_ONLY",
    draftDisposition: "ignored",
    ignoreReason: "One-off project material — never sold separately",
  },
});

const liveItem = await mkItem("Acme Mesh Router AX3000", "ACME-RTR-AX3000", { defaultUnitPrice: 6800 });
const live = await db.storeCatalogueItem.create({
  data: {
    itemId: liveItem.id,
    sellingPrice: 7490,
    priceState: "FIRM",
    specSource: "supplier list A",
    availability: "ORDERABLE",
    publicShortDescription: "Whole-home mesh Wi-Fi for offices up to 200 sqm.",
    publicLongDescription: "Dual-band mesh system with three nodes.",
    storeCategorySlug: "networking",
    seoTitle: "Acme Mesh Router AX3000 — HACIEN",
    seoDescription: "Mesh Wi-Fi for small offices, supplied and set up by HACIEN.",
    productSlug: "acme-mesh-router-ax3000",
    showOnWebsite: true,
    publishedAt: new Date(),
    everPublished: true,
  },
});
await db.storeCataloguePhoto.create({
  data: {
    catalogueItemId: live.id,
    sortOrder: 0,
    isPrimary: true,
    externalUrl: "https://example.com/router.jpg",
    altText: "The Acme mesh router node on a desk",
  },
});

await mkItem("Uncatalogued Label Printer", "LBL-PRN-220");

console.log(JSON.stringify({ draftId: draft.id, liveId: live.id }));
await db.$disconnect();
