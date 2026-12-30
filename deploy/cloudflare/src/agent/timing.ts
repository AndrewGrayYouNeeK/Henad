/** Stage timing for one chat turn. Logged as JSON; never shown as a host reply. */

export type StageTiming = {
  prep_ms?: number;
  model_ms?: number;
  tools_ms?: number;
  tts_ms?: number;
  first_audio_ms?: number;
};

export function mark(): number {
  return Date.now();
}

export function elapsed(started: number): number {
  return Math.max(0, Date.now() - started);
}

export function logTiming(event: string, timing: StageTiming, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ...timing, ...extra }));
}
