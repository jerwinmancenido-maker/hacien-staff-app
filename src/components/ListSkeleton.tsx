/**
 * Phase 1b B23: loading shapes for the main lists. The wrapper stays
 * invisible for the first 300ms (fast loads never flash a skeleton), then
 * fades in. Row and card heights match the real lists (measured: table
 * rows 72px desktop / 56px phone; customer cards 66px / ~140px) so
 * nothing jumps when the data lands. The pulse animates the container
 * only — per-bar pulses repainted two dozen elements for the whole load
 * and cost ~200ms on a throttled phone CPU (fix round). Under reduced
 * motion the shapes are static.
 */
export function ListSkeleton({
  label,
  variant = "rows",
}: {
  label: string;
  variant?: "rows" | "cards";
}) {
  return (
    <div className="skel" role="status" aria-label={`Loading ${label}`}>
      <div className="skel-head">
        <div className="skel-bar skel-title" />
        <div className="skel-bar skel-sub" />
      </div>
      {variant === "cards" ? (
        <div className="skel-cards skel-pulse">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="card skel-block" />
          ))}
        </div>
      ) : (
        <div className="card skel-card skel-pulse">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="skel-row">
              <div className="skel-bar" style={{ width: "22%" }} />
              <div className="skel-bar" style={{ width: "34%" }} />
              <div className="skel-bar" style={{ width: "14%", marginLeft: "auto" }} />
            </div>
          ))}
        </div>
      )}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
