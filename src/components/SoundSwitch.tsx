"use client";

import { useEffect, useSyncExternalStore } from "react";
import { SoundOffIcon, SoundOnIcon } from "./Icons";
import {
  SOUND_CHANGE_EVENT,
  readSoundEnabled,
  setSoundUserId,
  writeSoundEnabled,
} from "@/lib/sound";

/**
 * Phase 2 P2-C #34: the top-bar sound switch. Per user, OFF by default,
 * remembered with the Phase 1b B2 guarded-storage pattern (see lib/sound):
 * a blocked read means "off", a blocked write just doesn't persist — the
 * switch must never take the top bar down. State is read through
 * useSyncExternalStore so no setState runs inside an effect.
 */
export function SoundSwitch({ userId }: { userId: string }) {
  function readPref(): boolean {
    try {
      return readSoundEnabled(window.localStorage, userId);
    } catch {
      return false;
    }
  }

  const on = useSyncExternalStore(
    (cb) => {
      window.addEventListener(SOUND_CHANGE_EVENT, cb);
      return () => window.removeEventListener(SOUND_CHANGE_EVENT, cb);
    },
    readPref,
    () => false,
  );

  // The sound module's play calls read this user's preference; the switch
  // renders in the top bar on every app page, ahead of page content.
  useEffect(() => {
    setSoundUserId(userId);
    return () => setSoundUserId(null);
  }, [userId]);

  function toggle() {
    try {
      writeSoundEnabled(window.localStorage, userId, !on);
    } catch {
      // Storage itself is unreachable: the value lives in lib/sound's
      // session fallback (F5), and the change event below still flips
      // the switch for this session.
    }
    window.dispatchEvent(new Event(SOUND_CHANGE_EVENT));
  }

  return (
    <button
      type="button"
      className="topbar-icon-btn"
      aria-pressed={on}
      aria-label={on ? "Sound on — turn sound off" : "Sound off — turn sound on"}
      title={on ? "Sound: on" : "Sound: off"}
      onClick={toggle}
    >
      {on ? <SoundOnIcon size={16} /> : <SoundOffIcon size={16} />}
    </button>
  );
}
