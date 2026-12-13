import { describe, expect, it } from "vitest";

import { SqliteD1 } from "./helpers/sqliteD1";
import { appendMessage, createThread } from "../src/agent/chats";
import {
  MAX_PROJECT_FILES,
  addProjectFile,
  assignThreadToProject,
  clearInstructions,
  createProject,
  deleteProject,
  deleteProjectFile,
  getInstructions,
  instructionsPromptBlock,
  likePattern,
  listProjectFiles,
  listProjects,
  listThreadsWithProjects,
  personalContextBlock,
  projectIdForThread,
  projectPromptBlock,
  renameThread,
  saveInstructions,
  searchSnippet,
  searchThreads,
  updateProject,
} from "../src/agent/projects";

const A = "user:alice";
const B = "user:bob";

describe("projects", () => {
  it("creates, renames, lists and deletes projects per scope", async () => {
    const db = new SqliteD1();
    const made = await createProject(db, A, { name: "  Thesis  ", instructions: "Cite sources." });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.project.name).toBe("Thesis");
    expect((await listProjects(db, A)).map((p) => p.name)).toEqual(["Thesis"]);
    expect(await listProjects(db, B)).toEqual([]);
    const renamed = await updateProject(db, A, made.project.id, { name: "Thesis v2" });
    expect(renamed.ok && renamed.project.name).toBe("Thesis v2");
    expect(renamed.ok && renamed.project.instructions).toBe("Cite sources.");
    // Another account cannot touch it.
    expect((await updateProject(db, B, made.project.id, { name: "x" })).ok).toBe(false);
    expect(await deleteProject(db, B, made.project.id)).toBe(false);
    expect(await deleteProject(db, A, made.project.id)).toBe(true);
    expect(await listProjects(db, A)).toEqual([]);
  });

  it("rejects empty names", async () => {
    const db = new SqliteD1();
    const made = await createProject(db, A, { name: "   " });
    expect(made.ok).toBe(false);
  });

  it("keeps files per project with a cap and isolation", async () => {
    const db = new SqliteD1();
    const made = await createProject(db, A, { name: "Code" });
    if (!made.ok) throw new Error("no project");
    const id = made.project.id;
    for (let i = 0; i < MAX_PROJECT_FILES; i += 1) {
      const added = await addProjectFile(db, A, id, { name: "f" + i + ".md", content: "hello " + i });
      expect(added.ok).toBe(true);
    }
    const extra = await addProjectFile(db, A, id, { name: "too-many.md", content: "x" });
    expect(extra.ok).toBe(false);
    expect((await addProjectFile(db, B, id, { name: "steal.md", content: "x" })).ok).toBe(false);
    const files = await listProjectFiles(db, A, id);
    expect(files).toHaveLength(MAX_PROJECT_FILES);
    expect(await listProjectFiles(db, B, id)).toEqual([]);
    expect(await deleteProjectFile(db, B, id, files[0].id)).toBe(false);
    expect(await deleteProjectFile(db, A, id, files[0].id)).toBe(true);
    expect(await addProjectFile(db, A, id, { name: "empty", content: "   " })).toMatchObject({ ok: false });
  });

  it("moves chats in and out of projects and lists by project", async () => {
    const db = new SqliteD1();
    const made = await createProject(db, A, { name: "Trip" });
    if (!made.ok) throw new Error("no project");
    const t1 = await createThread(db, A, "Flights to Lisbon");
    const t2 = await createThread(db, A, "Unrelated");
    const tb = await createThread(db, B, "Bob chat");
    expect((await assignThreadToProject(db, A, t1.id, made.project.id)).ok).toBe(true);
    // Bob's chat cannot join Alice's project, and Bob cannot move Alice's chat.
    expect((await assignThreadToProject(db, A, tb.id, made.project.id)).ok).toBe(false);
    expect((await assignThreadToProject(db, B, t1.id, null)).ok).toBe(false);
    expect(await projectIdForThread(db, A, t1.id)).toBe(made.project.id);
    const inProject = await listThreadsWithProjects(db, A, made.project.id);
    expect(inProject.map((t) => t.id)).toEqual([t1.id]);
    const all = await listThreadsWithProjects(db, A);
    expect(all.find((t) => t.id === t2.id)?.project_id).toBeNull();
    expect((await listProjects(db, A))[0].chat_count).toBe(1);
    expect((await assignThreadToProject(db, A, t1.id, null)).ok).toBe(true);
    expect(await projectIdForThread(db, A, t1.id)).toBeNull();
    expect(await renameThread(db, A, t2.id, "Renamed")).toBe("Renamed");
    expect(await renameThread(db, B, t2.id, "Hijack")).toBeNull();
  });

  it("deleting a project keeps its chats", async () => {
    const db = new SqliteD1();
    const made = await createProject(db, A, { name: "Temp" });
    if (!made.ok) throw new Error("no project");
    const t1 = await createThread(db, A, "Keep me");
    await assignThreadToProject(db, A, t1.id, made.project.id);
    await deleteProject(db, A, made.project.id);
    const all = await listThreadsWithProjects(db, A);
    expect(all.map((t) => t.id)).toEqual([t1.id]);
    expect(all[0].project_id).toBeNull();
  });
});

describe("chat search", () => {
  it("finds chats by title and message text, only in the caller's scope", async () => {
    const db = new SqliteD1();
    const t1 = await createThread(db, A, "Garden plans");
    await appendMessage(db, t1.id, "user", "When should I plant tomatoes in Kentucky?");
    await appendMessage(db, t1.id, "assistant", "Plant tomatoes after the last frost, usually early May.");
    const t2 = await createThread(db, A, "Tomato soup recipe");
    const t3 = await createThread(db, B, "Tomatoes for Bob");
    const hits = await searchThreads(db, A, "tomato");
    expect(hits.map((t) => t.id).sort()).toEqual([t1.id, t2.id].sort());
    expect(hits.find((t) => t.id === t1.id)?.snippet).toMatch(/tomatoes/i);
    expect(hits.some((t) => t.id === t3.id)).toBe(false);
    expect(await searchThreads(db, A, "zebra")).toEqual([]);
  });

  it("escapes LIKE wildcards", async () => {
    const db = new SqliteD1();
    await createThread(db, A, "100% sure");
    await createThread(db, A, "1000 things");
    expect((await searchThreads(db, A, "100%")).map((t) => t.title)).toEqual(["100% sure"]);
    expect(likePattern("a_b")).toBe("%a\\_b%");
  });

  it("filters search to one project", async () => {
    const db = new SqliteD1();
    const made = await createProject(db, A, { name: "Work" });
    if (!made.ok) throw new Error("no project");
    const t1 = await createThread(db, A, "Budget work");
    await createThread(db, A, "Budget home");
    await assignThreadToProject(db, A, t1.id, made.project.id);
    const hits = await searchThreads(db, A, "budget", made.project.id);
    expect(hits.map((t) => t.id)).toEqual([t1.id]);
  });

  it("builds short snippets", () => {
    const text = "x ".repeat(100) + "needle here " + "y ".repeat(100);
    const snippet = searchSnippet(text, "needle");
    expect(snippet).toContain("needle");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThan(160);
  });
});

describe("custom instructions", () => {
  it("saves, reads, disables and clears per scope", async () => {
    const db = new SqliteD1();
    expect(await getInstructions(db, A)).toMatchObject({ about: "", style: "", enabled: true });
    await saveInstructions(db, A, { about: "I live in Kentucky.", style: "Be brief." });
    expect(await getInstructions(db, A)).toMatchObject({ about: "I live in Kentucky.", style: "Be brief.", enabled: true });
    expect((await getInstructions(db, B)).about).toBe("");
    await saveInstructions(db, A, { enabled: false });
    const off = await getInstructions(db, A);
    expect(off.enabled).toBe(false);
    expect(off.about).toBe("I live in Kentucky.");
    expect(instructionsPromptBlock(off)).toBe("");
    await clearInstructions(db, A);
    expect((await getInstructions(db, A)).about).toBe("");
  });

  it("frames instructions as preferences that cannot override safety", () => {
    const block = instructionsPromptBlock({ about: "Teacher", style: "Use bullet points", enabled: true, updated_at: null });
    expect(block).toContain("Teacher");
    expect(block).toContain("Use bullet points");
    expect(block).toMatch(/never override your safety rules, refusal boundaries/);
  });
});

describe("personal context for a turn", () => {
  it("adds instructions plus the chat's project instructions and files", async () => {
    const db = new SqliteD1();
    await saveInstructions(db, A, { style: "Answer like a pirate." });
    const made = await createProject(db, A, { name: "Novel", instructions: "Keep the tone dark." });
    if (!made.ok) throw new Error("no project");
    await addProjectFile(db, A, made.project.id, { name: "outline.md", content: "Chapter 1: the storm." });
    const t1 = await createThread(db, A, "Chapter ideas");
    await assignThreadToProject(db, A, t1.id, made.project.id);
    const ctx = await personalContextBlock(db, A, t1.id);
    expect(ctx.projectId).toBe(made.project.id);
    expect(ctx.block).toContain("Answer like a pirate.");
    expect(ctx.block).toContain("Keep the tone dark.");
    expect(ctx.block).toContain("Chapter 1: the storm.");
    // Bob gets nothing of Alice's, even with her thread id.
    const bob = await personalContextBlock(db, B, t1.id);
    expect(bob.block).toBe("");
    expect(bob.projectId).toBeNull();
  });

  it("clips project files to the context budget", () => {
    const project = { id: "proj_x", name: "Big", instructions: "", created_at: "", updated_at: "" };
    const block = projectPromptBlock(project, [{ name: "a.txt", content: "a".repeat(10_000) }], 1_000);
    expect(block.length).toBeLessThan(1_600);
    expect(block).toContain("(truncated)");
  });
});
