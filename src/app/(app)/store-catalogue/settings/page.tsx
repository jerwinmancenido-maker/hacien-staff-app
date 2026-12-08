import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatDateTime } from "@/lib/format";
import { getVocabularyEditorState, listVocabularyHistory } from "@/lib/store-catalogue/vocabulary";
import { PageHeader } from "@/components/ui";
import { VocabularyForm } from "@/components/store-catalogue/VocabularyForm";
import { saveVocabularyAction } from "../actions";

export const dynamic = "force-dynamic";

/**
 * Category vocabulary editor (catalogue plan §4.1/§4.5/§3.7): the
 * governed category list the publication gate reads, held in the
 * versioned settings store. Editing needs `approve` — enforced in the
 * action and the save helper, since the settings store is generic.
 * The history view below lists the section's SettingsVersion history:
 * version, who, when, and the added/retired slugs derived from each
 * version's before/after (build-phase obligation, plan §8 minor m3).
 */
export default async function StoreCatalogueSettingsPage() {
  const user = await requirePagePermission("view");
  const canEditVocabulary = can(user, "approve");
  const [state, history] = await Promise.all([getVocabularyEditorState(), listVocabularyHistory()]);

  return (
    <>
      <PageHeader
        title="Store Catalogue — Category vocabulary"
        subtitle="The governed list of store categories. A listing whose category is not on this list cannot publish."
        actions={
          <Link className="btn btn-secondary" href="/store-catalogue">
            ← Back to catalogue
          </Link>
        }
      />

      <div className="card">
        <VocabularyForm
          slugs={state.slugs}
          baseVersionId={state.baseVersionId}
          action={saveVocabularyAction}
          canEditVocabulary={canEditVocabulary}
        />
        {state.slugs.length === 0 && (
          <p className="small faint">
            No vocabulary has been supplied yet — until a list is saved here, the publication gate checks only that a
            category slug is present and well-formed.
          </p>
        )}
      </div>

      <h2>Change history</h2>
      {history.length === 0 ? (
        <p className="small faint">No category-list changes yet. Each save will appear here with the slugs it added and retired.</p>
      ) : (
        <div className="table-wrap phone-cards">
          <table className="list" aria-label="Category vocabulary history">
            <thead>
              <tr>
                <th>Version</th>
                <th className="col-phone-hide">When</th>
                <th className="col-phone-hide">By</th>
                <th>Added</th>
                <th>Retired</th>
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <tr key={row.versionId}>
                  <td data-label="Version">Version {row.version}</td>
                  <td className="col-phone-hide" data-label="When">
                    {formatDateTime(row.effectiveFrom)}
                  </td>
                  <td className="col-phone-hide" data-label="By">
                    {row.createdByName ?? "—"}
                  </td>
                  <td data-label="Added">{row.added.length ? row.added.join(", ") : "—"}</td>
                  <td data-label="Retired">{row.retired.length ? row.retired.join(", ") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
