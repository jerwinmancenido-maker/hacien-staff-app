// Full-scope plan §8.1, slice P2-X — the rollback-completion
// inactivation command.
//
// Usage:
//   npm run db:inactivate-pricelist-items -- \
//     --items <items.json> --actor <admin-user-id> \
//     --reason "<why>" [--dry-run]
//
// The rollback path's completion act: after a rollback-all, the
// Items the pass created (the incident report's named set) are set
// inactive — audited, with actor + reason — so a re-attempt starts
// from a clean matching surface. The act refuses any Item whose
// catalogue record is published (it is a rollback tool, not a
// catalogue tool) and refuses the whole set if any id does not
// exist; nothing is written on a refusal. --dry-run computes the
// same report and rolls everything back.
//
// The items file is a JSON object: { "items": ["<item-id>", ...] }.
import { readFileSync } from "node:fs";
import { db } from "../src/lib/db.ts";
import { pricelistInactivation } from "../src/lib/pricelist/inactivate.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function has(name: string): boolean {
  return process.argv.includes(name);
}

async function main(): Promise<void> {
  const itemsFile = arg("--items");
  const actorId = arg("--actor");
  const reason = arg("--reason");
  if (!itemsFile) throw new Error("--items <items.json> is required.");
  if (!actorId) throw new Error("--actor <admin-user-id> is required — the audit rows carry that actor.");
  if (!reason) throw new Error("--reason \"<why>\" is required — the completion record must say why these items were inactivated.");
  const actor = await db.user.findUnique({ where: { id: actorId } });
  if (!actor) throw new Error(`No user with id ${actorId}.`);
  if (!actor.isAdmin) throw new Error("The actor must be an Admin — inactivation is an admin act.");

  const parsed: unknown = JSON.parse(readFileSync(itemsFile, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { items?: unknown }).items)) {
    throw new Error("The items file must be a JSON object with an items array of item ids.");
  }
  const itemIds = (parsed as { items: unknown[] }).items;
  if (!itemIds.every((v) => typeof v === "string" && v.length > 0)) {
    throw new Error("Every entry in the items array must be a non-empty item id string.");
  }

  const report = await pricelistInactivation.inactivateItems(itemIds as string[], reason, actor, {
    dryRun: has("--dry-run"),
  });
  console.log(`Inactivated: ${report.inactivatedItemIds.length} item(s)`);
  for (const id of report.inactivatedItemIds) console.log(`  inactivated: ${id}`);
  console.log(`Already inactive (untouched): ${report.alreadyInactiveItemIds.length} item(s)`);
  for (const id of report.alreadyInactiveItemIds) console.log(`  already inactive: ${id}`);
  console.log(`Reason: ${report.reason}`);
  console.log(`Act id: ${report.actId}`);
  if (report.status === "DRY_RUN") console.log("Dry run — nothing was written.");
}

main()
  .then(async () => {
    await db.$disconnect();
  })
  .catch(async (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    await db.$disconnect();
    process.exit(1);
  });
