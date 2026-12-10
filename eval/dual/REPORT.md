# Dual-host error-detection eval — report

Status (2026-12-10): **protocol v1.1 harness fixed and smoke-tested. The full
120-item paid run has NOT been run**, because the recomputed worst-case cost
(about $2.14 gross) is above the $1.50 hard cap. There are no full-run
detection rates to report.

## v1.1 smoke test (1 item, all 4 conditions)

File: eval/dual/smoke_workers_ai_v1_1.json. 17 calls, cost about $0.0075
(API-reported usage, gross of free allocation).

| Check | Result |
|---|---|
| Empty model answers | 0 of 17 calls |
| Truncated calls (finish_reason length) | 0 of 17 |
| Judge unparsable | 0 of 6 judge calls |
| Spend cap hit | no |

Every role returned non-empty content: gpt-oss-120b answer / critique /
compare / synthesis / judge, qwen3.8-27b answer / debate, glm-4.7-flash
answer / debate.

Strict detection on this one item (detected only if BOTH the text rubric and
the judge agree):

| Condition | Detected | Rubric | Judge | Usefulness (0-3) |
|---|---|---|---|---|
| single | no | no | yes | 3 |
| self_critique | yes | yes | yes | 3 |
| independent | no | no | yes | 2 |
| debate_synthesis | yes | yes | yes | 3 |

The judge said the flaw was named in all 4 conditions. The strict rubric
missed it in single and independent, because the answer paraphrased the gold
flaw outside the narrow accept-phrase list (a known rubric limitation in
PROTOCOL.md). One item says nothing about the conditions; it only shows the
pipeline works.

Also noticed: in the independent condition the two diagnostic per-host
judgements (host_a_score, host_b_score) came back False even though both host
answers name the flaw. Worth a look before the full run.

## Cost

Worst case for the v1.1 caps: about $2.14 gross, $2.03 net of free daily
neurons. Expected with typical output lengths: about $0.96. The hard cap is
$1.50, so the full run needs either a higher approved cap or smaller caps
(smaller caps risk truncation).
