import { notFound } from "next/navigation";
import { SoundPreview } from "./SoundPreview";

/**
 * Phase 1b B26: the sound listening page — LOCAL ONLY. It exists so the
 * three Phase 2 sounds can be heard and judged before Phase 2 ships the
 * sound switch. Gated by the SOUND_PREVIEW env flag: with the flag off
 * (the live default) the route is a 404. It is in no menu and is removed
 * when Phase 2 ships.
 */
export default function SoundPreviewPage() {
  if (process.env.SOUND_PREVIEW !== "1") notFound();
  return <SoundPreview />;
}
