"use client";

// The Photos card on the catalogue edit page (PR 3; catalogue plan
// §3.6, detail plan §5.4): uploads only — a file picker whose bytes are
// sniffed server-side (PNG / JPG / WebP), a caption + alt text per
// photo, set-primary, delete, and ordering by sortOrder. Every write
// goes through a server action into the PR 1 service, so the
// published-record scrub and the exactly-one-primary rule apply; their
// refusals come back as plain-words messages here. Photos render
// through the authenticated staff route, never the public one.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormAction } from "@/components/useFormAction";
import { Field } from "@/components/Field";
import { FileInput } from "@/components/FileInput";
import type { FormState } from "@/lib/validation/forms";
import { signalSessionExpired } from "@/components/useFormAction";
import {
  deleteCataloguePhotoAction,
  moveCataloguePhotoAction,
  setPrimaryCataloguePhotoAction,
  updateCataloguePhotoAction,
  uploadCataloguePhotoAction,
} from "@/app/(app)/store-catalogue/actions";

export type CataloguePhotoView = {
  id: string;
  sortOrder: number;
  isPrimary: boolean;
  altText: string | null;
  caption: string | null;
  mime: string | null;
};

function PhotoActionButton({
  label,
  className = "btn btn-secondary",
  confirmText,
  run,
}: {
  label: string;
  className?: string;
  confirmText?: string;
  run: () => Promise<FormState>;
}) {
  const router = useRouter();
  const [state, setState] = useState<FormState>({});
  const [pending, setPending] = useState(false);
  async function onClick() {
    if (confirmText && !window.confirm(confirmText)) return;
    setPending(true);
    const res = await run();
    signalSessionExpired(res);
    setPending(false);
    setState(res);
    if (res.ok) router.refresh();
  }
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button type="button" className={className} onClick={onClick} disabled={pending}>
        {pending ? "Working…" : label}
      </button>
      {state.message && (
        <span role={state.ok ? "status" : "alert"} className="small" style={state.ok ? undefined : { color: "var(--red)" }}>
          {state.message}
        </span>
      )}
    </span>
  );
}

function PhotoEditForm({ recordId, photo }: { recordId: string; photo: CataloguePhotoView }) {
  const action = updateCataloguePhotoAction.bind(null, recordId, photo.id);
  const { state, pending, onSubmit, formRef } = useFormAction(action);
  const e = state.fieldErrors ?? {};
  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate>
      <div className="form-grid">
        <Field label="Alt text" name="altText" error={e.altText} hint={photo.isPrimary ? "Required on the main photo before this can publish." : undefined}>
          <input name="altText" defaultValue={photo.altText ?? ""} maxLength={300} placeholder="Describe the photo for screen readers and search" />
        </Field>
        <Field label="Caption" name="caption" error={e.caption} hint="At most 200 characters.">
          <input name="caption" defaultValue={photo.caption ?? ""} maxLength={200} placeholder="Caption shown with the photo" />
        </Field>
      </div>
      <button type="submit" className="btn btn-secondary" disabled={pending}>
        {pending ? "Saving…" : "Save photo text"}
      </button>
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status" style={{ marginTop: 8 }}>
          {state.message}
        </div>
      )}
    </form>
  );
}

function UploadForm({ recordId }: { recordId: string }) {
  const action = uploadCataloguePhotoAction.bind(null, recordId);
  const { state, pending, onSubmit, formRef } = useFormAction(action);
  const e = state.fieldErrors ?? {};
  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate encType="multipart/form-data">
      <div className="form-grid">
        <Field label="Photo file" name="photo" error={e.photo} hint="PNG, JPG or WebP, up to 10 MB. The file itself is checked — a renamed file won't pass.">
          <FileInput id="photo" name="photo" accept="image/png,image/jpeg,image/webp" buttonLabel="Choose photo" />
        </Field>
        <Field label="Alt text" name="altText" error={e.altText}>
          <input name="altText" maxLength={300} placeholder="Describe the photo" />
        </Field>
        <Field label="Caption" name="caption" error={e.caption} hint="At most 200 characters.">
          <input name="caption" maxLength={200} placeholder="Caption shown with the photo" />
        </Field>
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Uploading…" : "Add photo"}
      </button>
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status" style={{ marginTop: 8 }}>
          {state.message}
        </div>
      )}
    </form>
  );
}

export function CataloguePhotos({ recordId, photos, canEdit }: { recordId: string; photos: CataloguePhotoView[]; canEdit: boolean }) {
  const ordered = [...photos].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  return (
    <div>
      <h2>Photos</h2>
      {ordered.length === 0 ? (
        <p className="small faint">
          No photos yet. A listing needs at least one photo before it can publish — the first photo added becomes the main photo.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {ordered.map((photo, i) => (
            <div key={photo.id} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- staff route bytes, not a static asset */}
              <img
                src={`/files/catalogue-photo/${photo.id}`}
                alt={photo.altText ?? ""}
                style={{ width: 160, maxWidth: "100%", height: "auto", borderRadius: 8, border: "1px solid var(--border, #ddd)" }}
              />
              <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                <p className="small" style={{ marginTop: 0 }}>
                  <strong>{photo.isPrimary ? "Main photo" : `Photo ${i + 1}`}</strong>
                  {photo.caption ? <span className="faint"> — {photo.caption}</span> : null}
                </p>
                {canEdit ? (
                  <>
                    <PhotoEditForm recordId={recordId} photo={photo} />
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                      {!photo.isPrimary && (
                        <PhotoActionButton label="Make main photo" run={() => setPrimaryCataloguePhotoAction(recordId, photo.id)} />
                      )}
                      <PhotoActionButton
                        label="Move up"
                        run={() => moveCataloguePhotoAction(recordId, photo.id, "up")}
                      />
                      <PhotoActionButton
                        label="Move down"
                        run={() => moveCataloguePhotoAction(recordId, photo.id, "down")}
                      />
                      <PhotoActionButton
                        label="Delete photo"
                        className="btn btn-danger"
                        confirmText={
                          photo.isPrimary
                            ? "Delete the main photo? The next photo in order becomes the main photo."
                            : "Delete this photo?"
                        }
                        run={() => deleteCataloguePhotoAction(recordId, photo.id)}
                      />
                    </div>
                  </>
                ) : (
                  <p className="small faint">{photo.altText ?? "No alt text yet."}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {canEdit && (
        <div style={{ marginTop: 16 }}>
          <h3>Add a photo</h3>
          <UploadForm recordId={recordId} />
        </div>
      )}
    </div>
  );
}
