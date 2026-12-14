import { describe, expect, it, vi } from "vitest";

const reached: string[] = [];
vi.mock("@cloudflare/containers", () => ({
  getContainer: () => ({
    startAndWaitForPorts: async () => undefined,
    fetch: async (request: Request) => {
      reached.push(new URL(request.url).pathname);
      return Response.json({ ok: true });
    },
  }),
  Container: class {},
  ContainerProxy: class {},
}));

import worker from "../src/index";
import { isPublicPath } from "../src/auth/gate";
import {
  SAMPLE_HEAVY_PER_IP_DAILY,
  isPublicSamplePath,
  sampleKind,
  sampleLimitResponse,
} from "../src/auth/samples";
import { SqliteD1 } from "./helpers/sqliteD1";

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

function guestGet(path: string, ip = "198.51.100.9") {
  return new Request("https://henad.youneek.dev" + path, { headers: { "CF-Connecting-IP": ip } });
}

describe("public weather sample endpoints", () => {
  it("opens exactly the four read-only sample GETs", () => {
    for (const path of ["/starters", "/starters/weather/forecast", "/starters/weather/diffusion", "/starters/weather/jepa-compare"]) {
      expect(isPublicSamplePath("GET", path), path).toBe(true);
      expect(isPublicPath("GET", path), path).toBe(true);
      expect(isPublicPath("POST", path), "POST " + path).toBe(false);
    }
    expect(sampleKind("GET", "/starters")).toBe("light");
    expect(sampleKind("GET", "/starters/weather/diffusion")).toBe("heavy");
  });

  it("keeps uploads, user data and every other starter route behind sign-in", () => {
    for (const path of [
      "/workspace/starters",
      "/workspace/starters/weather/train",
      "/workspace/datasets",
      "/starters/weather/train",
      "/starters/weather/forecast/extra",
      "/starters/aapl/forecast",
      "/starters/weather",
      "/starters/../workspace/datasets",
      "/series/recent",
      "/evaluation/weather/backtest",
    ]) {
      expect(isPublicPath("GET", path), path).toBe(false);
    }
  });

  it("limits a signed-out IP per day and counts each IP separately", async () => {
    const db = new SqliteD1();
    for (let i = 0; i < SAMPLE_HEAVY_PER_IP_DAILY; i += 1) {
      expect(await sampleLimitResponse(db, "203.0.113.5", "heavy")).toBeNull();
    }
    const refused = await sampleLimitResponse(db, "203.0.113.5", "heavy");
    expect(refused?.status).toBe(429);
    expect(await sampleLimitResponse(db, "203.0.113.6", "heavy")).toBeNull();
    // Light and heavy runs have separate allowances.
    expect(await sampleLimitResponse(db, "203.0.113.5", "light")).toBeNull();
  });

  it("serves a signed-out visitor through the Worker, and still blocks other starter paths", async () => {
    reached.length = 0;
    const env = { WORKSPACES_DB: new SqliteD1() } as never;
    for (const path of ["/starters", "/starters/weather/forecast?points=120", "/starters/weather/diffusion?horizon=7&n_paths=24", "/starters/weather/jepa-compare"]) {
      const response = await worker.fetch(guestGet(path), env, ctx);
      expect(response.status, path).toBe(200);
    }
    expect(reached).toEqual(["/starters", "/starters/weather/forecast", "/starters/weather/diffusion", "/starters/weather/jepa-compare"]);
    reached.length = 0;
    for (const path of ["/starters/aapl/forecast", "/workspace/starters", "/workspace/datasets"]) {
      const response = await worker.fetch(guestGet(path), env, ctx);
      expect(response.status, path).toBe(401);
    }
    expect(reached).toEqual([]);
  });

  it("answers 429 to a signed-out IP past the heavy allowance, without reaching the container", async () => {
    reached.length = 0;
    const env = { WORKSPACES_DB: new SqliteD1() } as never;
    for (let i = 0; i < SAMPLE_HEAVY_PER_IP_DAILY; i += 1) {
      expect((await worker.fetch(guestGet("/starters/weather/diffusion", "192.0.2.50"), env, ctx)).status).toBe(200);
    }
    const over = await worker.fetch(guestGet("/starters/weather/diffusion", "192.0.2.50"), env, ctx);
    expect(over.status).toBe(429);
    expect(reached.length).toBe(SAMPLE_HEAVY_PER_IP_DAILY);
  });
});
