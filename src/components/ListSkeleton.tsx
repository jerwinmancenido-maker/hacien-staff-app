/**
 * Phase 1b B23: loading shapes for the main lists. The wrapper stays
 * invisible for the first 300ms (fast loads never flash a skeleton), then
 * the grey rows fade in with a calm pulse — no shimmer. Row height matches
 * the real list rows so nothing jumps when the data lands. Under reduced
 * motion the shapes are static.
 */
export function ListSkeleton({ label }: { label: string }) {
  return (
    <div className="skel" role="status" aria-label={`Loading ${label}`}>
      <div className="skel-head">
        <div className="skel-bar skel-title" />
        <div className="skel-bar skel-sub" />
      </div>
      <div className="card skel-card">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="skel-row">
            <div className="skel-bar" style={{ width: "22%" }} />
            <div className="skel-bar" style={{ width: "34%" }} />
            <div className="skel-bar" style={{ width: "14%", marginLeft: "auto" }} />
          </div>
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
