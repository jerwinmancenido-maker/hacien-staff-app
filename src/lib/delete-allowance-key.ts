/**
 * The key to the hard-delete allowance gate in src/lib/no-delete.ts.
 *
 * This symbol is the ONLY way to invoke the gate's run method. It is
 * imported only by the sanctioned delete paths: src/lib/no-delete.ts
 * (which defines the gate), src/lib/services/document-delete.ts,
 * src/lib/services/booklet-claim-release.ts,
 * src/lib/store-catalogue/service.ts (child-row deletes only), and
 * src/lib/store-catalogue/sync-retention.ts (sync-log retention
 * deletes).
 * tests/no-delete.test.ts source-scans for importers of this module and
 * fails if any other file imports it — do not import it anywhere else.
 */
export const DELETE_ALLOWANCE_KEY: unique symbol = Symbol("hacien.deleteAllowance");
