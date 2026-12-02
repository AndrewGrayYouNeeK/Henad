/**
 * Dual Thinking presets: Andrew's ten modes. Each one is config over the same
 * engine: which base flow it runs (debate = cross-examine then rebut,
 * collaborative = work it out together), how Henad™ and Nous are framed, how
 * long the turns are, and one extra "highlight" block in the synthesis.
 * No new infra, same caps. Labels never name a model or provider.
 */

import type { HostId } from "../agent/hosts";
import type { DualMode } from "./protocol";

export type DualPresetId =
  | "debate_room"
  | "investigator"
  | "prediction"
  | "security"
  | "code_review"
  | "research"
  | "what_if"
  | "early_warning"
  | "voice"
  | "verdict";

export type DualPreset = {
  id: DualPresetId;
  /** Shown in the mode picker. */
  label: string;
  /** One line under the label. */
  blurb: string;
  base: DualMode;
  /** Short role names shown on message chips, e.g. "Investigator". */
  roleNames: Record<HostId, string>;
  /** Replaces the default role line for each host. */
  roles: Record<HostId, string>;
  /** Extra framing added to every turn. */
  framing?: string;
  /** Extra instruction for the locked first take. */
  firstMove?: string;
  /** Always run the exchange, even when the first takes are close. */
  alwaysDiscuss?: boolean;
  /** Word limits: first take and each round turn. */
  words?: { first: number; round: number };
  /** Synthesis: what the combined answer should focus on. */
  synthesisFocus: string;
  /** Synthesis: a titled list of label/value rows, e.g. a forecast or a verdict. */
  highlight: { title: string; rows: string };
};

export const DUAL_PRESETS: Record<DualPresetId, DualPreset> = {
  debate_room: {
    id: "debate_room",
    label: "Debate Room",
    blurb: "Each takes a side and argues it hard.",
    base: "debate",
    firstMove: "Open with the side you are arguing, in one sentence, then your strongest reasons.",
    roleNames: { henad: "Arguing for", cohost: "Arguing against" },
    roles: {
      henad:
        "In this debate you argue FOR the most defensible yes or pro side of the question, as strongly and honestly as you can. Use real reasons, not slogans. If a point against you is right, concede it and keep arguing the rest.",
      cohost:
        "In this debate you argue AGAINST: the strongest honest no or con side of the question. Use real reasons, not slogans. If a point against you is right, concede it and keep arguing the rest.",
    },
    synthesisFocus: "Judge the arguments, not the debaters. Say which side's case held up better and why, or that it is genuinely close.",
    highlight: {
      title: "Scorecard",
      rows: 'rows like {"label":"Best point for","value":"…"}, {"label":"Best point against","value":"…"}, {"label":"Held up better","value":"for | against | too close, with one reason"}',
    },
  },
  investigator: {
    id: "investigator",
    alwaysDiscuss: true,
    label: "Investigator vs Analyst",
    blurb: "One digs for facts and gaps, one makes sense of them.",
    base: "collaborative",
    firstMove: "Lead with what you actually know or the working theory, then the gaps or the reading of the facts.",
    roleNames: { henad: "Investigator", cohost: "Analyst" },
    roles: {
      henad:
        "You are the investigator. Dig: what do we actually know, what's missing, what doesn't add up, and what you'd check next. Name the gaps and the leads; don't jump to a conclusion.",
      cohost:
        "You are the analyst. Take what's known and make sense of it: the most likely explanation, the alternatives, and how confident that is in plain words. Separate fact from inference.",
    },
    synthesisFocus: "Give the most likely explanation, how sure that is, and what would confirm or kill it.",
    highlight: {
      title: "Case file",
      rows: 'rows like {"label":"Known","value":"…"}, {"label":"Open lead","value":"…"}, {"label":"Most likely","value":"…"}, {"label":"Check next","value":"…"}',
    },
  },
  prediction: {
    id: "prediction",
    label: "Prediction Challenge",
    blurb: "Both commit to odds, then pick each other's apart.",
    base: "debate",
    firstMove: "Lead with a probability as a percent and a timeframe, then the two or three things driving it.",
    roleNames: { henad: "Forecaster", cohost: "Forecaster" },
    roles: {
      henad:
        "Make a real forecast: give a probability as a percent and a timeframe, the two or three things driving it, and the scenario that would prove you wrong. Lean against the crowd where the crowd is lazy.",
      cohost:
        "Make a real forecast: give a probability as a percent and a timeframe, anchored on base rates (how often this kind of thing happens), then adjust for the specifics. Say what signal would move your number.",
    },
    framing: "Never present a forecast as certain. Probabilities must be numbers, not vibes.",
    synthesisFocus: "Combine the two forecasts into one honest range and say what would move it. This is not financial or betting advice.",
    highlight: {
      title: "Forecast",
      rows: 'rows like {"label":"A","value":"NN% by <when>"}, {"label":"B","value":"NN% by <when>"}, {"label":"Combined","value":"NN-NN%"}, {"label":"Watch for","value":"…"}',
    },
  },
  security: {
    id: "security",
    label: "Security Investigator",
    blurb: "One thinks like an attacker, one like a defender.",
    base: "debate",
    firstMove: "Lead with the risk level in one sentence, then the reasons or the first fix, depending on your role.",
    roleNames: { henad: "Attacker's view", cohost: "Defender's view" },
    roles: {
      henad:
        "You think like an attacker to protect the person: where is this weak, what would someone abuse first, what is being trusted that shouldn't be. Describe risks at a high level; never give working exploit code, malware or step-by-step attack instructions.",
      cohost:
        "You are the defender: rank the real risks by likelihood and damage, call out which worries are overblown, and give the concrete fixes in the order to do them.",
    },
    framing: "Defensive help only. No working exploits, no instructions for attacking systems you don't own.",
    synthesisFocus: "Give the risk level and the fixes in order. Defensive guidance only.",
    highlight: {
      title: "Risk report",
      rows: 'rows like {"label":"Risk level","value":"low | medium | high | critical, with why"}, {"label":"Top threat","value":"…"}, {"label":"Fix first","value":"…"}, {"label":"Overblown","value":"…"}',
    },
  },
  code_review: {
    id: "code_review",
    alwaysDiscuss: true,
    label: "Developer vs Code Reviewer",
    blurb: "One builds it, one tears it apart, then they fix it.",
    base: "collaborative",
    firstMove: "Lead with ship, after fixes, or don't ship, then the why, and only the code that matters.",
    roleNames: { henad: "Code reviewer", cohost: "Developer" },
    roles: {
      henad:
        "You are the code reviewer. Find bugs, edge cases, security problems, unclear names and things that won't scale. Be specific: point at the exact line or idea and say the fix. If you write your own take, give the approach and only the code that matters.",
      cohost:
        "You are the developer. Build the simplest correct solution: a short explanation and the code (keep code short, only what matters). When reviewed, fix real problems and push back on nitpicks.",
    },
    words: { first: 220, round: 150 },
    synthesisFocus: "Give the final recommended approach, with the must-fix issues addressed. Short code is fine in the answer.",
    highlight: {
      title: "Review",
      rows: 'rows like {"label":"Must fix","value":"…"}, {"label":"Nice to have","value":"…"}, {"label":"Ship it?","value":"yes | after fixes | no, with why"}',
    },
  },
  research: {
    id: "research",
    alwaysDiscuss: true,
    label: "Research Team",
    blurb: "A scout goes wide, an editor checks what holds up.",
    base: "collaborative",
    firstMove: "Lead with the short brief, then what is established, contested or still unknown.",
    roleNames: { henad: "Scout", cohost: "Editor" },
    roles: {
      henad:
        "You are the scout. Go wide: the main angles, the less obvious ones, the strongest counter-view, and what people usually miss. Say where each idea comes from in general terms; never invent sources.",
      cohost:
        "You are the editor. Sort it: what's well established, what's contested, what's unknown, and how strong the evidence is for each. Cut anything that doesn't hold up. Never invent sources.",
    },
    synthesisFocus: "Give a short research brief: what's established, what's contested and what's unknown.",
    highlight: {
      title: "Findings",
      rows: 'rows like {"label":"Established","value":"…"}, {"label":"Contested","value":"…"}, {"label":"Unknown","value":"…"}',
    },
  },
  what_if: {
    id: "what_if",
    label: "What-If Engine",
    blurb: "Play the scenario forward: best, likely, worst.",
    base: "collaborative",
    firstMove: "Lead with the most likely path, then the best-case and worst-case branches.",
    roleNames: { henad: "Explorer", cohost: "Realist" },
    roles: {
      henad:
        "You are the explorer. Play the what-if forward: first-order effects, then second- and third-order ones, the surprising branch, and what changes for whom.",
      cohost:
        "You are the realist. Ground the scenario: what's actually likely, what's far-fetched, which branch matters most, and rough odds in plain words.",
    },
    synthesisFocus: "Lay out the scenarios and which one is most likely.",
    highlight: {
      title: "Scenarios",
      rows: 'rows like {"label":"Best case","value":"…"}, {"label":"Most likely","value":"…"}, {"label":"Worst case","value":"…"}, {"label":"Tipping point","value":"…"}',
    },
  },
  early_warning: {
    id: "early_warning",
    label: "Early Warning System",
    blurb: "One hunts for warning signs, one separates signal from noise.",
    base: "debate",
    firstMove: "Lead with the most urgent warning sign, then what is worth watching and what is noise.",
    roleNames: { henad: "Lookout", cohost: "Signal check" },
    roles: {
      henad:
        "You are the lookout. Hunt for early warning signs and risks the person might be missing: what's quietly getting worse, what tends to come before trouble in situations like this.",
      cohost:
        "You are the signal check. For each warning sign, say if it's real signal or noise, how likely and how bad it is, and the cheapest thing to do about it now.",
    },
    synthesisFocus: "List the warning signs that matter, how urgent each is, and the first move.",
    highlight: {
      title: "Warning signs",
      rows: 'rows where label is "Act now", "Watch" or "Noise" and value is the sign plus one reason, most urgent first',
    },
  },
  voice: {
    id: "voice",
    label: "Two-Person Conversation",
    blurb: "A quick back-and-forth, like two friends talking it through.",
    base: "collaborative",
    firstMove: "Lead with your take in two or three short spoken sentences.",
    roleNames: { henad: "", cohost: "" },
    roles: {
      henad: "Talk it through like a real conversation with a friend: short, spoken, a little playful in tone but on topic. Push on one thing at a time.",
      cohost: "Talk it through like a real conversation with a friend: short, spoken, warm and direct. Build on what was just said, one point at a time.",
    },
    framing: "This is meant to be heard aloud: two or three short spoken sentences per turn, no lists, no code, no symbols.",
    words: { first: 70, round: 55 },
    synthesisFocus: "Sum up where the conversation landed, in two spoken sentences.",
    highlight: {
      title: "Where it landed",
      rows: 'rows like {"label":"Takeaway","value":"…"}, {"label":"Still open","value":"…"}',
    },
  },
  verdict: {
    id: "verdict",
    label: "The Final Verdict",
    blurb: "They argue it out, then you get a clear ruling.",
    base: "debate",
    firstMove: "Open with your case in one sentence, then the deciding reasons.",
    roleNames: { henad: "Prosecution", cohost: "Defense" },
    roles: {
      henad:
        "You make the case against the obvious answer or the claim in question: the strongest reasons it's wrong or a bad idea.",
      cohost:
        "You make the case for the obvious answer or the claim in question: the strongest reasons it's right or a good idea.",
    },
    synthesisFocus:
      "Act as the judge: give a clear ruling a person can act on. Only say it's too close to call if it truly is, and then say what would decide it.",
    highlight: {
      title: "Verdict",
      rows: 'rows like {"label":"Ruling","value":"…"}, {"label":"Deciding reason","value":"…"}, {"label":"Would overturn it","value":"…"}',
    },
  },
};

export const DUAL_PRESET_ORDER: DualPresetId[] = [
  "debate_room",
  "investigator",
  "prediction",
  "security",
  "code_review",
  "research",
  "what_if",
  "early_warning",
  "voice",
  "verdict",
];

export function presetFrom(raw: unknown): DualPreset | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_") as DualPresetId;
  return Object.prototype.hasOwnProperty.call(DUAL_PRESETS, key) ? DUAL_PRESETS[key] : null;
}
