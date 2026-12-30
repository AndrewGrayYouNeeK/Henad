/**
 * Read a Workers AI token stream and hand back visible text as it arrives.
 * Tool JSON and hidden reasoning stay out of the spoken Talk path.
 */

export type StreamToolCall = {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
  name?: string;
  arguments?: unknown;
};

export type ModelStreamRead = {
  text: string;
  usage: Record<string, unknown> | null;
  toolCalls: StreamToolCall[];
  finishReason: string | null;
};

export function isReadableStream(value: unknown): value is ReadableStream<Uint8Array> {
  return Boolean(value && typeof value === "object" && typeof (value as ReadableStream).getReader === "function");
}

function toolCallsFrom(value: unknown): StreamToolCall[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is StreamToolCall => Boolean(item && typeof item === "object"));
}

function mergeToolCalls(current: StreamToolCall[], incoming: StreamToolCall[]): StreamToolCall[] {
  if (!incoming.length) return current;
  const next = current.map((call) => ({ ...call, function: call.function ? { ...call.function } : undefined }));
  for (const piece of incoming) {
    const index = typeof (piece as { index?: unknown }).index === "number" ? (piece as { index: number }).index : next.length;
    const existing = next[index] ?? {};
    const fn = { ...(existing.function || {}), ...(piece.function || {}) };
    if (piece.function?.arguments) {
      const prev = existing.function?.arguments || "";
      const add = piece.function.arguments;
      fn.arguments = add.startsWith(prev) && add.length >= prev.length ? add : `${prev}${add}`;
    }
    next[index] = {
      ...existing,
      ...piece,
      function: fn.name || fn.arguments ? fn : existing.function,
    };
  }
  return next.filter(Boolean);
}

function finishReasonFrom(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const choices = record.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const reason = (choices[0] as { finish_reason?: unknown }).finish_reason;
    if (typeof reason === "string" && reason) return reason;
  }
  return typeof record.finish_reason === "string" && record.finish_reason ? record.finish_reason : null;
}

function deltaFromEvent(payload: unknown): { text: string; usage: Record<string, unknown> | null; toolCalls: StreamToolCall[] } {
  if (!payload || typeof payload !== "object") return { text: "", usage: null, toolCalls: [] };
  const record = payload as Record<string, unknown>;
  const usage = record.usage && typeof record.usage === "object" ? (record.usage as Record<string, unknown>) : null;
  const topCalls = toolCallsFrom(record.tool_calls);
  const choices = record.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const choice = choices[0] as {
      delta?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown; tool_calls?: unknown };
      message?: { content?: unknown; reasoning?: unknown; tool_calls?: unknown };
      text?: unknown;
    };
    const calls = [...toolCallsFrom(choice.delta?.tool_calls), ...toolCallsFrom(choice.message?.tool_calls), ...topCalls];
    // Hidden reasoning is never spoken or shown. Only visible content counts.
    const delta = choice.delta?.content;
    if (typeof delta === "string") return { text: delta, usage, toolCalls: calls };
    if (typeof choice.message?.content === "string") return { text: choice.message.content, usage, toolCalls: calls };
    if (typeof choice.text === "string") return { text: choice.text, usage, toolCalls: calls };
    return { text: "", usage, toolCalls: calls };
  }
  if (typeof record.response === "string") return { text: record.response, usage, toolCalls: topCalls };
  if (typeof record.delta === "string") return { text: record.delta, usage, toolCalls: topCalls };
  if (record.type === "response.output_text.delta" && typeof record.delta === "string") {
    return { text: record.delta, usage, toolCalls: topCalls };
  }
  const nested = record.delta;
  if (nested && typeof nested === "object" && typeof (nested as { text?: unknown }).text === "string") {
    return { text: String((nested as { text: string }).text), usage, toolCalls: topCalls };
  }
  return { text: "", usage, toolCalls: topCalls };
}

function applyChunk(
  payload: unknown,
  mode: "delta" | "replace",
  current: string,
): { text: string; usage: Record<string, unknown> | null; mode: "delta" | "replace"; toolCalls: StreamToolCall[] } {
  const piece = deltaFromEvent(payload);
  if (!piece.text) return { text: current, usage: piece.usage, mode, toolCalls: piece.toolCalls };
  // Some Workers AI streams send the whole `response` so far instead of a delta.
  if (mode === "replace" || (piece.text.startsWith(current) && piece.text.length >= current.length && current.length > 0 && piece.text !== current)) {
    return { text: piece.text, usage: piece.usage, mode: "replace", toolCalls: piece.toolCalls };
  }
  return { text: current + piece.text, usage: piece.usage, mode: "delta", toolCalls: piece.toolCalls };
}

/** Parse one SSE or NDJSON line from a Workers AI stream. */
export function parseStreamLine(line: string): unknown | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed === "data: [DONE]" || trimmed === "[DONE]") return null;
  const raw = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
  if (!raw || raw === "[DONE]") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export async function readModelStream(
  stream: ReadableStream<Uint8Array>,
  onText?: (full: string, delta: string) => void | Promise<void>,
): Promise<ModelStreamRead> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let mode: "delta" | "replace" = "delta";
  let usage: Record<string, unknown> | null = null;
  let toolCalls: StreamToolCall[] = [];
  let finishReason: string | null = null;
  const consume = async (line: string) => {
    const payload = parseStreamLine(line);
    if (!payload) return;
    const next = applyChunk(payload, mode, text);
    const delta = next.text.slice(text.length);
    text = next.text;
    mode = next.mode;
    if (next.usage) usage = next.usage;
    toolCalls = mergeToolCalls(toolCalls, next.toolCalls);
    const reason = finishReasonFrom(payload);
    if (reason) finishReason = reason;
    if (delta && onText && !toolCalls.length) await onText(text, delta);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        await consume(line);
        newline = buffer.indexOf("\n");
      }
      if (done) break;
    }
    if (buffer.trim()) await consume(buffer);
  } finally {
    reader.releaseLock();
  }
  return { text: text.trim(), usage, toolCalls, finishReason };
}
