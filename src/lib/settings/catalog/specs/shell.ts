/**
 * Spec — settings.shell (plan §6.4 "Shell (all sections)"; PR 2 makes
 * it live as the settings page's frame).
 *
 * The shell is the one surface whose spec is built per request: the
 * version line is a literal prop (the catalog types it as a string, not
 * a binding), and the nav items / active section / intro texts ride the
 * data model from the page's own SECTIONS table. The section bodies are
 * NOT spec content yet — the host supplies them through hostContent
 * under the shell's id (and the header actions under `<id>:actions`)
 * until each card's own PR specs it (PRs 3–10).
 */

import type { SurfaceSpec } from "../catalog";

export type SettingsShellNavItem = { key: string; label: string };

export type SettingsShellModel = {
  settings: {
    navItems: SettingsShellNavItem[];
    activeSection: string;
    introTitle: string;
    introHelp: string;
  };
};

export function settingsShellModel(args: {
  navItems: SettingsShellNavItem[];
  activeSection: string;
  introTitle: string;
  introHelp: string;
}): SettingsShellModel {
  return { settings: { ...args } };
}

export function settingsShellSpec(versionLine: string): SurfaceSpec {
  return {
    protocolVersion: "1.0",
    surface: "settings.shell",
    components: [
      {
        id: "shell",
        component: "SettingsShell",
        props: { versionLine },
        children: ["nav", "intro"],
      },
      {
        id: "nav",
        component: "SectionNav",
        props: {
          items: { path: "/settings/navItems" },
          activeKey: { path: "/settings/activeSection" },
        },
      },
      {
        id: "intro",
        component: "SectionIntro",
        props: {
          title: { path: "/settings/introTitle" },
          help: { path: "/settings/introHelp" },
        },
      },
    ],
    dataModel: { settings: { path: "/settings" } },
    actions: {},
  };
}
