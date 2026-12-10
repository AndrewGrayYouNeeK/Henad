import { describe, expect, it } from "vitest";

import {
  COHOST_TALK_NOTE,
  COHOST_TOOL_VOICE,
  cohostOpenerBrief,
  cohostSystemPrompt,
  cohostUnhingedPrompt,
  henadCohostNote,
} from "../src/agent/hosts";
import { NORMAL_TOOL_VOICE, UNDERSTANDING_STYLE, agentSystemPrompt } from "../src/agent/loop";
import { sanitizeAgentAnswer } from "../src/agent/protocol";
import { SYSTEM_PROMPT, UNHINGED_PROMPT, userContent } from "../src/live/ai";
import {
  NO_RANDOM_JOKES,
  hasJokeLabel,
  opensWithUnrelatedJoke,
  stripJokeLabels,
} from "../src/live/humor";
import { TRAINING_SYSTEM_PROMPT } from "../src/owner/trainingPrompt";

function assistantExamples(prompt: string): { user: string; assistant: string }[] {
  const pairs: { user: string; assistant: string }[] = [];
  const re = /User:\s*([^\n]+)\nAssistant:\s*([^\n]+(?:\n(?!User:|<\/examples>)[^\n]+)*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(prompt))) {
    pairs.push({ user: match[1]!.trim(), assistant: match[2]!.trim() });
  }
  return pairs;
}

describe("joke labels and unprompted jokes", () => {
  it("detects joke labels and standalone openers, and leaves natural humor alone", () => {
    expect(hasJokeLabel("Joke: I told my calendar to fuck off.")).toBe(true);
    expect(hasJokeLabel("Here's a joke: why did the chicken cross the road?")).toBe(true);
    expect(hasJokeLabel("Here is a quick joke for you: two AIs walk into a bar.")).toBe(true);
    expect(hasJokeLabel("High of 72°F. (joke)")).toBe(true);
    expect(hasJokeLabel("That's shirt-sleeve weather, just kidding!")).toBe(true);
    expect(hasJokeLabel("Joke of the day: a priest and a rabbi walk into a bar.")).toBe(true);
    expect(hasJokeLabel("4. I'd say I'm overqualified for that one.")).toBe(false);
    expect(hasJokeLabel("That's no joke.")).toBe(false);
    expect(hasJokeLabel("Don't joke about the name.")).toBe(false);

    expect(opensWithUnrelatedJoke("Knock knock. Who's there?")).toBe(true);
    expect(opensWithUnrelatedJoke("Why did the chicken cross the road? To get to the other side. 4.")).toBe(true);
    expect(opensWithUnrelatedJoke("Here's a joke: two AIs walk into a bar.")).toBe(true);
    expect(opensWithUnrelatedJoke("A priest, a rabbi, and a minister walk into a bar. Anyway, 4.")).toBe(true);
    expect(opensWithUnrelatedJoke("4. I'd say I'm overqualified for that one.")).toBe(false);
    expect(opensWithUnrelatedJoke("High of 72°F, 80% confidence.")).toBe(false);
  });

  it("strips joke labels from replies, including through sanitizeAgentAnswer", () => {
    expect(stripJokeLabels("Joke: I told my calendar to fuck off.")).toBe("I told my calendar to fuck off.");
    expect(stripJokeLabels("Here's a joke: two AIs walk into a bar.")).toBe("two AIs walk into a bar.");
    expect(stripJokeLabels("That's shirt-sleeve weather, just kidding!")).toBe("That's shirt-sleeve weather");
    expect(sanitizeAgentAnswer("Hey. Joke: I told my calendar to fuck off.")).toBe(
      "Hey. I told my calendar to fuck off.",
    );
    expect(sanitizeAgentAnswer("That's no joke.")).toBe("That's no joke.");
  });

  it("puts the no-random-jokes rule in every host prompt and drops the old joke mandate", () => {
    const prompts: Record<string, string> = {
      henad: SYSTEM_PROMPT,
      henadUnhinged: UNHINGED_PROMPT,
      henadAgent: agentSystemPrompt("normal", true),
      henadAgentNoTools: agentSystemPrompt("normal", false),
      henadUnhingedAgent: agentSystemPrompt("unhinged", true),
      henadUnhingedNoTools: agentSystemPrompt("unhinged", false),
      nous: cohostSystemPrompt(),
      nousUnhinged: cohostUnhingedPrompt(),
      training: TRAINING_SYSTEM_PROMPT,
    };
    for (const [name, text] of Object.entries(prompts)) {
      if (name === "training") {
        expect(text, name).toMatch(/never tell a random or unprompted joke/i);
        expect(text, name).toMatch(/never label humor as a joke/i);
      } else {
        expect(text, name).toContain(NO_RANDOM_JOKES);
      }
      expect(text, name).not.toMatch(/land at least one real joke/i);
      expect(text, name).not.toMatch(/funny joke in every reply/i);
      expect(text, name).not.toContain("A reply with no humor is a failed reply");
    }
    expect(cohostOpenerBrief()).toMatch(/never a random joke or a joke label/i);
    expect(COHOST_TALK_NOTE).toMatch(/never a random joke or a joke label/i);
    expect(UNDERSTANDING_STYLE).not.toMatch(/land one real joke/i);
    expect(NORMAL_TOOL_VOICE).toMatch(/never a random joke or a joke label/i);
    expect(COHOST_TOOL_VOICE).toMatch(/never a random joke or a joke label/i);
    expect(henadCohostNote()).not.toMatch(/with jokes/i);
    expect(userContent("hey", "The high is 72°F.", "normal")).toMatch(/never a random joke or a joke label/i);
    expect(userContent("hey", "The high is 72°F.", "unhinged")).toMatch(/never a random joke or a joke label/i);
    expect(userContent("hey", "The high is 72°F.", "unhinged")).not.toMatch(/include one short funny joke/i);
  });

  it("keeps example replies free of joke labels, and only tells a joke when asked", () => {
    const prompts = [
      SYSTEM_PROMPT,
      UNHINGED_PROMPT,
      cohostSystemPrompt(),
      cohostUnhingedPrompt(),
      agentSystemPrompt("normal", true),
      agentSystemPrompt("unhinged", true),
    ];
    let seen = 0;
    for (const prompt of prompts) {
      for (const example of assistantExamples(prompt)) {
        seen += 1;
        expect(hasJokeLabel(example.assistant), `${example.user} -> ${example.assistant}`).toBe(false);
        if (!/\bjoke\b/i.test(example.user)) {
          expect(opensWithUnrelatedJoke(example.assistant), `${example.user} -> ${example.assistant}`).toBe(false);
        }
      }
    }
    expect(seen).toBeGreaterThan(5);
  });
});
