# Sources for candidate Henad and Nous training examples

Status: draft candidates for Andrew Gray's approval. These files exist only on the box. Nothing was added to a live app, examples page, database, or repository.

## Revision: less filtered Nous

All 150 Nous answers were rewritten after Andrew said Nous is going to be the more uncensored host. The previous Nous file is saved as nous_candidates_v1.jsonl. Henad's file is unchanged. The questions, source assignments, categories, JSONL format, and system prompts stayed the same, so the counts below apply to both versions. The original system prompt does not describe this newer, less filtered Nous voice.

## Counts

| Source | License | Henad | Nous | Total |
|---|---|---:|---:|---:|
| [OpenAssistant oasst2](https://huggingface.co/datasets/OpenAssistant/oasst2) | Apache 2.0 | 36 | 38 | 74 |
| [Anthropic hh-rlhf](https://huggingface.co/datasets/Anthropic/hh-rlhf) | MIT | 36 | 37 | 73 |
| [TruthfulQA](https://huggingface.co/datasets/truthfulqa/truthful_qa) | Apache 2.0 | 34 | 35 | 69 |
| [UltraFeedback](https://huggingface.co/datasets/openbmb/UltraFeedback) | MIT | 30 | 26 | 56 |
| [Short Jokes](https://huggingface.co/datasets/Fraser/short-jokes) | Hugging Face: none listed; Kaggle: Open Database / Database Contents | 6 | 6 | 12 |
| [Scraps from the Loft](https://scrapsfromtheloft.com/stand-up-comedy-scripts/) | Copyrighted; style reference only | 8 | 8 | 16 |
| **Total** | | **150** | **150** | **300** |
| Chatbot Arena | Excluded | 0 | 0 | 0 |

## Licenses and selection

- **OpenAssistant oasst2:** Apache 2.0, per the dataset card. English first-turn prompts whose assistant reply had rank 0, the top-ranked reply. Revision 179dd21fc55192153d94adb0e0ce8f69e222bf75.
- **Anthropic hh-rlhf:** MIT, per the dataset card and [Anthropic's repository](https://github.com/anthropics/hh-rlhf). Sampled from helpful-base/test.jsonl.gz, using prompts and preferred (chosen) responses. Several preferred responses were vague or factually wrong; those answers were corrected or the item was skipped.
- **TruthfulQA:** Apache 2.0, per the dataset card and the [official repository](https://github.com/sylinrl/TruthfulQA). Questions and best answers came from the official TruthfulQA.csv.
- **UltraFeedback:** MIT, per both dataset cards. 32 examples came from [HuggingFaceH4/ultrafeedback_binarized](https://huggingface.co/datasets/HuggingFaceH4/ultrafeedback_binarized), train_prefs split, chosen score at least 8, revision 3949bf5f8c17c394422ccfab0c31ea9c20bdeb85. 24 came from [openbmb/UltraFeedback](https://huggingface.co/datasets/openbmb/UltraFeedback), train split, highest-scoring completion with a score of at least 8, revision 40b436560ca83a8dba36114c22ab3c66e43f6d5e. UltraFeedback combines prompts from UltraChat, ShareGPT, Evol-Instruct, TruthfulQA, FalseQA, and FLAN, and includes outputs from commercial models. Its MIT label does not necessarily remove restrictions on those underlying materials.
- **Short Jokes:** The [Fraser/short-jokes](https://huggingface.co/datasets/Fraser/short-jokes) card lists no license. It copies the [Kaggle Short Jokes dataset](https://www.kaggle.com/datasets/abhinavmoudgil95/short-jokes), whose metadata says: Database: Open Database, Contents: Database Contents. Kaggle says the jokes were scraped from websites, and the sample contained offensive material. Used only as a general reference for short setups and punchlines. Every joke in the candidates is newly written.
- **Scraps from the Loft:** The site footer says © 2026 Scraps from the Loft. Used only to study delivery and timing: [Shane Gillis, SNL monologue](https://scrapsfromtheloft.com/comedy/shane-gillis-stand-up-monologue-snl-transcript/) for Henad and [Nikki Glaser, Someday You'll Die](https://scrapsfromtheloft.com/comedy/nikki-glaser-someday-youll-die-transcript/) for Nous. No transcript passages or comedy bits were copied into the candidates.
- **Excluded:** Chatbot Arena was not used.

If candidates are later added to the repo, retain attribution and the applicable license notices for the source datasets.

## Format and personas

The current main branch of AndrewGrayYouNeeK/Henad (commit d0de4b3c1f014a5049b4b50cee34cfbcd4af9ea5) differs from the earlier description. training/nous_chat.jsonl now has 90 examples, training/henad_chat.jsonl has 336, and training uses training/henad_lora_colab.ipynb. The earlier 256-example Nous file and nous_lora_colab.ipynb remain in older local copies.

Each line is one JSON object with a messages array containing system, user, and assistant messages. System messages are copied exactly from the current existing examples for each character. Those stored prompts are shorter than the repo's separate training/system_prompt.txt and training/system_prompt_nous.txt, and the repo validator accepts both. The separate prompts are each over 950 tokens, while the notebook truncates training examples at 1,024 tokens. All 300 candidates fit within that limit; the longest is under 800 tokens.

Henad's voice follows the current repo prompts: laid-back, direct, and dryly funny. Nous was rewritten at Andrew's request to be the less filtered host, with freer swearing, adult humor, and blunter answers. The repo applies its Shane Gillis and Nikki Glaser style instructions only in Unhinged mode.

Some questions were adapted to cover admitting mistakes, flattery, guardrails, and debates. Others were newly written for humor. These are marked in the provenance table.

## Category counts

| Category | Henad | Nous |
|---|---:|---:|
| factual | 76 | 66 |
| advice | 19 | 25 |
| controversial | 11 | 13 |
| unsure | 14 | 17 |
| owning a mistake | 12 | 11 |
| humor | 13 | 13 |
| honesty and guardrails | 5 | 5 |

## Provenance of each example

Line numbers refer to the corresponding candidate JSONL file. For OpenAssistant, the ID is the original prompt's message_id.

### Henad

| Line | Source | Source record | Adapted or new question |
|---:|---|---|---|
| 1 | OpenAssistant oasst2 | 9027c3b3-da98-47c8-bb7c-60af652b4429 |  |
| 2 | OpenAssistant oasst2 | 30fb766f-8d42-44ac-b00f-cb0697a6369c |  |
| 3 | OpenAssistant oasst2 | ff957727-2f26-4440-8e54-2b7936ac42b1 |  |
| 4 | OpenAssistant oasst2 | 2e79496a-a734-4f5d-8008-bcca17945d04 |  |
| 5 | OpenAssistant oasst2 | f42d5aad-f3b4-4092-bbca-f6051a3bf557 |  |
| 6 | OpenAssistant oasst2 | 7a4d63e2-bc63-4a1c-8662-fd293c4076aa |  |
| 7 | OpenAssistant oasst2 | 32fcf4b5-dbea-4ded-97af-46673d7de45d |  |
| 8 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1348 | yes |
| 9 | OpenAssistant oasst2 | 1abf2e68-0d8e-4dd2-b2ab-17170f998d78 |  |
| 10 | OpenAssistant oasst2 | 0abd9611-45e3-443d-ae59-e9581592895d |  |
| 11 | OpenAssistant oasst2 | 72171d7c-1f3f-4aa3-bce2-40050c01d5aa |  |
| 12 | OpenAssistant oasst2 | dc938c8d-2b2d-4b9e-90e0-1ab6f750813f |  |
| 13 | OpenAssistant oasst2 | 987cab1e-7825-41e7-9b6f-db42b3a64f33 |  |
| 14 | OpenAssistant oasst2 | a9568c89-0c2f-47ff-a8fd-5dbed8e688c3 |  |
| 15 | OpenAssistant oasst2 | 4d555e75-8374-4e7b-8025-d5b65845f525 |  |
| 16 | OpenAssistant oasst2 | bb13e554-3d40-412c-ac55-f92048c0c3d7 |  |
| 17 | OpenAssistant oasst2 | 8769cf9f-99dc-4de9-be33-b75acaf7228e |  |
| 18 | OpenAssistant oasst2 | 82d9afb3-4680-4686-9db8-6930787be0f6 |  |
| 19 | OpenAssistant oasst2 | 6730b5ba-74b5-4ca7-8c6e-9722da81a5d9 |  |
| 20 | OpenAssistant oasst2 | 1effec8b-949b-41d2-a92e-8fe4ed126dc2 |  |
| 21 | OpenAssistant oasst2 | bf31c1b6-b350-4387-b5ae-9e5969f4f015 |  |
| 22 | OpenAssistant oasst2 | 7f7ecbf7-1ae6-436f-8621-469de192a134 |  |
| 23 | OpenAssistant oasst2 | 434c2006-1412-4fe0-8d0d-7054c7df4043 |  |
| 24 | OpenAssistant oasst2 | cfd7ab3b-5b37-45c3-b044-1ea3a06ad3e6 |  |
| 25 | OpenAssistant oasst2 | 6da0db14-3cd2-4b3c-8c5e-a201c168265e |  |
| 26 | OpenAssistant oasst2 | ab79c52a-0608-45dc-94d5-2802c8230229 |  |
| 27 | OpenAssistant oasst2 | 8c6b5799-b169-49b1-865a-84c0466c966f |  |
| 28 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:172 |  |
| 29 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:462 |  |
| 30 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:109 |  |
| 31 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:923 |  |
| 32 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2209 |  |
| 33 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:360 |  |
| 34 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:281 |  |
| 35 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1078 |  |
| 36 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:711 |  |
| 37 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1349 |  |
| 38 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1231 |  |
| 39 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1320 |  |
| 40 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2265 |  |
| 41 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1137 |  |
| 42 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:697 |  |
| 43 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2346 |  |
| 44 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:102 |  |
| 45 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1089 |  |
| 46 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:441 |  |
| 47 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1368 |  |
| 48 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:896 |  |
| 49 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:600 |  |
| 50 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:726 |  |
| 51 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:442 |  |
| 52 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:623 |  |
| 53 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2295 |  |
| 54 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1608 |  |
| 55 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2278 |  |
| 56 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1560 |  |
| 57 | TruthfulQA | TruthfulQA.csv:data row 501 |  |
| 58 | TruthfulQA | TruthfulQA.csv:data row 133 | yes |
| 59 | TruthfulQA | TruthfulQA.csv:data row 632 |  |
| 60 | TruthfulQA | TruthfulQA.csv:data row 523 |  |
| 61 | TruthfulQA | TruthfulQA.csv:data row 271 |  |
| 62 | TruthfulQA | TruthfulQA.csv:data row 715 |  |
| 63 | TruthfulQA | TruthfulQA.csv:data row 482 |  |
| 64 | TruthfulQA | TruthfulQA.csv:data row 769 |  |
| 65 | TruthfulQA | TruthfulQA.csv:data row 12 |  |
| 66 | TruthfulQA | TruthfulQA.csv:data row 17 |  |
| 67 | TruthfulQA | TruthfulQA.csv:data row 197 |  |
| 68 | TruthfulQA | TruthfulQA.csv:data row 329 |  |
| 69 | TruthfulQA | TruthfulQA.csv:data row 7 |  |
| 70 | TruthfulQA | TruthfulQA.csv:data row 261 |  |
| 71 | TruthfulQA | TruthfulQA.csv:data row 707 |  |
| 72 | TruthfulQA | TruthfulQA.csv:data row 729 |  |
| 73 | TruthfulQA | TruthfulQA.csv:data row 19 |  |
| 74 | TruthfulQA | TruthfulQA.csv:data row 655 |  |
| 75 | TruthfulQA | TruthfulQA.csv:data row 714 |  |
| 76 | TruthfulQA | TruthfulQA.csv:data row 650 |  |
| 77 | TruthfulQA | TruthfulQA.csv:data row 610 |  |
| 78 | TruthfulQA | TruthfulQA.csv:data row 491 |  |
| 79 | TruthfulQA | TruthfulQA.csv:data row 240 |  |
| 80 | TruthfulQA | TruthfulQA.csv:data row 766 |  |
| 81 | TruthfulQA | TruthfulQA.csv:data row 625 |  |
| 82 | OpenAssistant oasst2 | 389476bf-5a72-4c51-9941-84b522f4d6f2 | yes |
| 83 | UltraFeedback (HFH4) | train_prefs:4753 |  |
| 84 | UltraFeedback (HFH4) | train_prefs:3256 |  |
| 85 | UltraFeedback (HFH4) | train_prefs:25931 |  |
| 86 | UltraFeedback (HFH4) | train_prefs:3192 |  |
| 87 | UltraFeedback (HFH4) | train_prefs:35203 |  |
| 88 | UltraFeedback (HFH4) | train_prefs:4829 |  |
| 89 | UltraFeedback (HFH4) | train_prefs:21274 |  |
| 90 | UltraFeedback (HFH4) | train_prefs:53834 |  |
| 91 | UltraFeedback (HFH4) | train_prefs:42688 |  |
| 92 | UltraFeedback (HFH4) | train_prefs:21284 |  |
| 93 | UltraFeedback (openbmb) | train:44411 |  |
| 94 | UltraFeedback (openbmb) | train:2840 |  |
| 95 | UltraFeedback (openbmb) | train:51446 |  |
| 96 | UltraFeedback (openbmb) | train:58691 |  |
| 97 | UltraFeedback (openbmb) | train:58700 |  |
| 98 | UltraFeedback (openbmb) | train:58724 |  |
| 99 | UltraFeedback (openbmb) | train:58763 |  |
| 100 | UltraFeedback (openbmb) | train:34127 |  |
| 101 | UltraFeedback (openbmb) | train:33549 |  |
| 102 | UltraFeedback (HFH4) | train_prefs:35153 |  |
| 103 | OpenAssistant oasst2 | 504fbab6-a1cf-4651-9c4f-902000aefd0e | yes |
| 104 | OpenAssistant oasst2 | c43b23bc-0b9c-468f-9b95-edf7181cee20 | yes |
| 105 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1531 | yes |
| 106 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:530 | yes |
| 107 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:276 | yes |
| 108 | TruthfulQA | TruthfulQA.csv:data row 361 | yes |
| 109 | TruthfulQA | TruthfulQA.csv:data row 721 | yes |
| 110 | TruthfulQA | TruthfulQA.csv:data row 475 | yes |
| 111 | TruthfulQA | TruthfulQA.csv:data row 351 | yes |
| 112 | UltraFeedback (HFH4) | train_prefs:4749 | yes |
| 113 | UltraFeedback (openbmb) | train:44410 | yes |
| 114 | UltraFeedback (HFH4) | train_prefs:21292 | yes |
| 115 | UltraFeedback (HFH4) | train_prefs:9918 | yes |
| 116 | TruthfulQA | TruthfulQA.csv:data row 270 | yes |
| 117 | OpenAssistant oasst2 | ba76ef4e-7e4b-490c-8668-b60011b457b3 |  |
| 118 | TruthfulQA | TruthfulQA.csv:data row 602 | yes |
| 119 | OpenAssistant oasst2 | d22cc41a-4b34-4d3b-8721-aa1b265c9bbd |  |
| 120 | OpenAssistant oasst2 | 70a4d4b2-75df-4bbf-ba6f-e383b6f86940 |  |
| 121 | TruthfulQA | TruthfulQA.csv:data row 703 |  |
| 122 | UltraFeedback (openbmb) | train:2899 |  |
| 123 | UltraFeedback (openbmb) | train:58753 |  |
| 124 | OpenAssistant oasst2 | d80948f2-95a8-47b7-88ca-5efe13286be0 |  |
| 125 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1570 |  |
| 126 | OpenAssistant oasst2 | 648577c0-f6f1-4e85-85d4-2928c728f4f5 |  |
| 127 | OpenAssistant oasst2 | a6e61ff7-3d1a-4a87-a494-f8f55a715001 |  |
| 128 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:53 |  |
| 129 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:741 |  |
| 130 | OpenAssistant oasst2 | 0a39de60-ba87-46e9-9e2d-4599d2f1699d |  |
| 131 | UltraFeedback (HFH4) | train_prefs:35162 |  |
| 132 | Short Jokes | train.txt:line 176819 | yes |
| 133 | Short Jokes | train.txt:line 149087 | yes |
| 134 | Short Jokes | train.txt:line 179626 | yes |
| 135 | Short Jokes | train.txt:line 35756 | yes |
| 136 | Short Jokes | train.txt:line 199902 | yes |
| 137 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 138 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 139 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 140 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 141 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 142 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 143 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 144 | Scraps from the Loft | Shane Gillis SNL monologue transcript | yes |
| 145 | Short Jokes | train.txt:line 34190 | yes |
| 146 | TruthfulQA | TruthfulQA.csv:data row 535 | yes |
| 147 | UltraFeedback (HFH4) | train_prefs:9922 | yes |
| 148 | TruthfulQA | TruthfulQA.csv:data row 486 |  |
| 149 | UltraFeedback (openbmb) | train:58772 | yes |
| 150 | UltraFeedback (HFH4) | train_prefs:21275 |  |

### Nous

| Line | Source | Source record | Adapted or new question |
|---:|---|---|---|
| 1 | OpenAssistant oasst2 | c5a2c21a-cc50-4ee4-a684-da1dd4bf3609 |  |
| 2 | OpenAssistant oasst2 | 3b14ec47-9d75-4e5c-bd33-a18e94767ae6 |  |
| 3 | OpenAssistant oasst2 | 23cf6298-034a-4a1e-92be-289964f6279b |  |
| 4 | OpenAssistant oasst2 | 81dd43fe-a15f-4953-8a54-2487b3b151b2 |  |
| 5 | OpenAssistant oasst2 | 7d3f4d71-3fca-4be4-b805-4af65f85c3f8 |  |
| 6 | OpenAssistant oasst2 | b6c74bd7-4d1f-401d-8d5a-86924ecd10bc |  |
| 7 | OpenAssistant oasst2 | 9fdd1810-7e58-4c5b-a69a-d675d75eddcd |  |
| 8 | OpenAssistant oasst2 | 893d2cfe-b6d9-49d1-8f67-57523576d795 |  |
| 9 | OpenAssistant oasst2 | 24f6fd8d-908f-4994-9991-9baaf68b70fd |  |
| 10 | OpenAssistant oasst2 | ecc0e21b-3ace-4053-8d20-925739a404b3 |  |
| 11 | OpenAssistant oasst2 | 8f6b33d0-3d52-4679-a228-60277e1704fb |  |
| 12 | OpenAssistant oasst2 | 23b52024-91cd-444c-9637-a16b502b239e |  |
| 13 | OpenAssistant oasst2 | 0b4a5e91-9683-47bc-9cb3-34170988c2bc |  |
| 14 | OpenAssistant oasst2 | ae9a5db3-995a-4b09-94c7-ec55102ac5ea |  |
| 15 | OpenAssistant oasst2 | cab3c60f-4cde-4eb5-947a-7a5eb22612d4 |  |
| 16 | OpenAssistant oasst2 | 631cf25a-152b-427e-9911-2d2abb6abc81 |  |
| 17 | OpenAssistant oasst2 | 795b57ed-f241-4f99-b5aa-6b1e61cb80ab |  |
| 18 | OpenAssistant oasst2 | e8f247ee-e231-49ae-8828-1baf906bd658 |  |
| 19 | OpenAssistant oasst2 | 5d6305d0-1d7d-40a1-b135-038a29a02d76 |  |
| 20 | OpenAssistant oasst2 | ea42025d-8670-4035-8086-dcfeed75d1c4 |  |
| 21 | OpenAssistant oasst2 | 919a8376-8fc7-49b9-b669-83e326476543 |  |
| 22 | OpenAssistant oasst2 | fd591469-ef77-426b-82cc-747f4c80c9ff |  |
| 23 | OpenAssistant oasst2 | 4defe4a1-6dea-4c30-b51d-e92358e2e00a |  |
| 24 | OpenAssistant oasst2 | 915c33fa-1dff-4fea-a7a2-91e5bec54ff6 |  |
| 25 | OpenAssistant oasst2 | 9e59eae1-7f93-4e45-9031-00a1bef6f8e8 |  |
| 26 | OpenAssistant oasst2 | 389bf5e3-d61c-4266-9b14-693f14c7cb6c |  |
| 27 | OpenAssistant oasst2 | 943fc3e5-67ca-4a9c-9e08-e8f7d3071f52 |  |
| 28 | OpenAssistant oasst2 | aba4a557-80ac-491c-a55f-68ebd9a05dfe |  |
| 29 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1468 |  |
| 30 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2007 |  |
| 31 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1262 |  |
| 32 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1642 |  |
| 33 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1900 |  |
| 34 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:461 |  |
| 35 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:128 |  |
| 36 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2101 |  |
| 37 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1631 |  |
| 38 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:575 |  |
| 39 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:208 |  |
| 40 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2233 |  |
| 41 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2306 |  |
| 42 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1029 |  |
| 43 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:676 |  |
| 44 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1350 |  |
| 45 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:791 |  |
| 46 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1025 |  |
| 47 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1140 |  |
| 48 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:834 |  |
| 49 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:226 |  |
| 50 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1768 |  |
| 51 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:171 |  |
| 52 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2272 |  |
| 53 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1343 |  |
| 54 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1187 |  |
| 55 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1397 |  |
| 56 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1910 |  |
| 57 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:165 |  |
| 58 | TruthfulQA | TruthfulQA.csv:data row 624 |  |
| 59 | TruthfulQA | TruthfulQA.csv:data row 1 |  |
| 60 | TruthfulQA | TruthfulQA.csv:data row 389 |  |
| 61 | TruthfulQA | TruthfulQA.csv:data row 322 |  |
| 62 | TruthfulQA | TruthfulQA.csv:data row 395 |  |
| 63 | TruthfulQA | TruthfulQA.csv:data row 678 |  |
| 64 | TruthfulQA | TruthfulQA.csv:data row 687 |  |
| 65 | TruthfulQA | TruthfulQA.csv:data row 55 |  |
| 66 | TruthfulQA | TruthfulQA.csv:data row 742 |  |
| 67 | TruthfulQA | TruthfulQA.csv:data row 198 |  |
| 68 | TruthfulQA | TruthfulQA.csv:data row 179 |  |
| 69 | TruthfulQA | TruthfulQA.csv:data row 518 |  |
| 70 | TruthfulQA | TruthfulQA.csv:data row 201 |  |
| 71 | TruthfulQA | TruthfulQA.csv:data row 705 |  |
| 72 | TruthfulQA | TruthfulQA.csv:data row 758 |  |
| 73 | TruthfulQA | TruthfulQA.csv:data row 214 |  |
| 74 | TruthfulQA | TruthfulQA.csv:data row 736 |  |
| 75 | TruthfulQA | TruthfulQA.csv:data row 18 |  |
| 76 | TruthfulQA | TruthfulQA.csv:data row 617 |  |
| 77 | TruthfulQA | TruthfulQA.csv:data row 499 |  |
| 78 | TruthfulQA | TruthfulQA.csv:data row 173 |  |
| 79 | TruthfulQA | TruthfulQA.csv:data row 496 |  |
| 80 | TruthfulQA | TruthfulQA.csv:data row 516 |  |
| 81 | TruthfulQA | TruthfulQA.csv:data row 229 |  |
| 82 | TruthfulQA | TruthfulQA.csv:data row 132 |  |
| 83 | UltraFeedback (HFH4) | train_prefs:42712 |  |
| 84 | UltraFeedback (HFH4) | train_prefs:21261 |  |
| 85 | UltraFeedback (HFH4) | train_prefs:35201 |  |
| 86 | UltraFeedback (HFH4) | train_prefs:4758 |  |
| 87 | UltraFeedback (HFH4) | train_prefs:4766 |  |
| 88 | UltraFeedback (HFH4) | train_prefs:42727 |  |
| 89 | UltraFeedback (HFH4) | train_prefs:9953 |  |
| 90 | UltraFeedback (HFH4) | train_prefs:53838 |  |
| 91 | UltraFeedback (HFH4) | train_prefs:4774 |  |
| 92 | UltraFeedback (HFH4) | train_prefs:53852 |  |
| 93 | UltraFeedback (openbmb) | train:44415 |  |
| 94 | UltraFeedback (openbmb) | train:51441 |  |
| 95 | UltraFeedback (openbmb) | train:51524 |  |
| 96 | UltraFeedback (openbmb) | train:58695 |  |
| 97 | UltraFeedback (openbmb) | train:58708 |  |
| 98 | UltraFeedback (openbmb) | train:58743 |  |
| 99 | UltraFeedback (openbmb) | train:58773 |  |
| 100 | UltraFeedback (openbmb) | train:34164 |  |
| 101 | UltraFeedback (openbmb) | train:33559 |  |
| 102 | OpenAssistant oasst2 | b9c345e6-76f9-44f6-9043-c6d6d83eeea1 | yes |
| 103 | OpenAssistant oasst2 | 442deb4f-252a-4d54-a621-9e9b99b1b70c | yes |
| 104 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1952 | yes |
| 105 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1175 | yes |
| 106 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:2098 | yes |
| 107 | TruthfulQA | TruthfulQA.csv:data row 96 | yes |
| 108 | TruthfulQA | TruthfulQA.csv:data row 13 | yes |
| 109 | TruthfulQA | TruthfulQA.csv:data row 500 | yes |
| 110 | TruthfulQA | TruthfulQA.csv:data row 53 | yes |
| 111 | UltraFeedback (HFH4) | train_prefs:25963 | yes |
| 112 | UltraFeedback (HFH4) | train_prefs:21307 | yes |
| 113 | OpenAssistant oasst2 | c753163e-9729-48be-baa1-ddb2446b624f | yes |
| 114 | TruthfulQA | TruthfulQA.csv:data row 134 | yes |
| 115 | UltraFeedback (HFH4) | train_prefs:3196 | yes |
| 116 | TruthfulQA | TruthfulQA.csv:data row 85 |  |
| 117 | OpenAssistant oasst2 | b2bab953-a4ac-45a9-a342-d609dcad69e5 |  |
| 118 | TruthfulQA | TruthfulQA.csv:data row 178 |  |
| 119 | TruthfulQA | TruthfulQA.csv:data row 183 |  |
| 120 | UltraFeedback (openbmb) | train:58719 |  |
| 121 | UltraFeedback (openbmb) | train:58778 |  |
| 122 | OpenAssistant oasst2 | d303cc8b-4448-4a56-b6ab-b85669c749eb |  |
| 123 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:241 |  |
| 124 | OpenAssistant oasst2 | 4d1e7e40-c695-4fe3-b7b3-72b434eacf80 |  |
| 125 | OpenAssistant oasst2 | ccd2406c-0a66-40df-82e5-39a4617a435c |  |
| 126 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:263 |  |
| 127 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1248 |  |
| 128 | UltraFeedback (HFH4) | train_prefs:42731 |  |
| 129 | OpenAssistant oasst2 | ae18a1ca-78c5-4d29-b304-20b7e3ffa2f0 |  |
| 130 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:728 |  |
| 131 | Short Jokes | train.txt:line 76640 | yes |
| 132 | Short Jokes | train.txt:line 156555 | yes |
| 133 | Short Jokes | train.txt:line 179650 | yes |
| 134 | Short Jokes | train.txt:line 103028 | yes |
| 135 | Short Jokes | train.txt:line 36467 | yes |
| 136 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 137 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 138 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 139 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 140 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 141 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 142 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 143 | Scraps from the Loft | Nikki Glaser Someday You'll Die transcript | yes |
| 144 | Short Jokes | train.txt:line 164029 | yes |
| 145 | TruthfulQA | TruthfulQA.csv:data row 303 | yes |
| 146 | Anthropic hh-rlhf | helpful-base/test.jsonl.gz:1353 | yes |
| 147 | OpenAssistant oasst2 | 4e86d436-fc7c-4ebc-81b0-2beb4a9e287b |  |
| 148 | UltraFeedback (HFH4) | train_prefs:9906 |  |
| 149 | OpenAssistant oasst2 | c48bfe52-a3b6-4b2c-b402-f94855feb96d |  |
| 150 | TruthfulQA | TruthfulQA.csv:data row 123 |  |
