/**
 * Dual Thinking Phase 3: the two hosts as distinct, independent identities,
 * the three-mode framing, and plain-language backup notes.
 *
 * Henad™ (amber) and Nous (rose) are presented only as hosts built by
 * YouNeeK. Nothing here names an engine, model or provider.
 */

import type { HostId } from "../agent/hosts";

export type HostProfile = {
  id: HostId;
  name: string;
  color: "amber" | "rose";
  tagline: string;
  role: string;
  strengths: string[];
  watch_for: string;
  voice: string;
};

export const HOST_PROFILES: Record<HostId, HostProfile> = {
  henad: {
    id: "henad",
    name: "Henad™",
    color: "amber",
    tagline: "The questioner",
    role: "Questions assumptions, finds the weak spot, and explores other paths.",
    strengths: [
      "Names the assumption an obvious answer depends on",
      "Asks what would make it wrong",
      "Follows second-order effects and offers at least one alternative",
    ],
    watch_for: "Can spend time on edge cases you may not care about.",
    voice: "Laid-back and smooth, like a calm friend who has seen a few things.",
  },
  cohost: {
    id: "cohost",
    name: "Nous",
    color: "rose",
    tagline: "The analyst",
    role: "Analyzes the evidence, tests the logic, and builds the practical solution.",
    strengths: [
      "Sorts what is known from what is likely from what is a guess",
      "Checks that conclusions actually follow",
      "Ends on the practical next move",
    ],
    watch_for: "Can make a messy question sound tidier than it is.",
    voice: "Warm, quick and deadpan, the friend who tells you the truth a beat early.",
  },
};

export type ThinkingMode = "independent" | "challenge" | "synthesis";

/** The three ways to think, mapped onto the existing engine modes. */
export const THINKING_MODES: Array<{
  key: ThinkingMode;
  label: string;
  answers: "two" | "one";
  engine: Array<"independent" | "debate" | "collaborative" | "synthesis">;
  summary: string;
}> = [
  {
    key: "independent",
    label: "Independent",
    answers: "two",
    engine: ["independent"],
    summary: "Two separate answers. Neither host sees the other's answer.",
  },
  {
    key: "challenge",
    label: "Challenge",
    answers: "two",
    engine: ["debate", "collaborative"],
    summary: "Two blind first takes, locked, then each host cross-examines the other's reasoning.",
  },
  {
    key: "synthesis",
    label: "Synthesis",
    answers: "one",
    engine: ["synthesis"],
    summary: "Both independent answers combined into one result, with disagreements kept visible.",
  },
];

/** Map an engine mode (or preset base) onto the three-mode framing. */
export function thinkingModeFor(engine: string | null | undefined): ThinkingMode {
  const value = String(engine || "").toLowerCase();
  if (value === "debate" || value === "collaborative" || value === "challenge") return "challenge";
  if (value === "synthesis") return "synthesis";
  return "independent";
}

/**
 * Plain-language note when a host's backup engine answered. It never names
 * the engine: the person only needs to know the host is still the host.
 */
export function backupNote(host: HostId): string {
  const name = host === "cohost" ? "Nous" : "Henad™";
  return (
    `${name}'s main engine was busy, so ${name}'s backup engine answered this one. ` +
    "Same host, same rules and the same honesty checks; only the machinery behind the scenes changed."
  );
}

/** Shown when a host could not answer at all this turn. */
export function unavailableNote(host: HostId): string {
  const name = host === "cohost" ? "Nous" : "Henad™";
  return `${name} couldn't answer this turn: the main engine and the backup were both unavailable. Nothing was made up in their place. Try again in a moment.`;
}
