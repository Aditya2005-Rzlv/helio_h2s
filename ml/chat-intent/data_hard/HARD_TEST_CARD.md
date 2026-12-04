# Hard test card: plan-chat instructions

`hard_test.jsonl` holds 188 instructions with the tool calls a correct reading produces. It exists because the 72 labelled instructions in `web/data/next/chat_eval.json` cannot tell readers apart: the keyword reader and the trained baseline both read all 72.

## What it is, and what it is not

- **Written by a language model, not by officers.** Every instruction and every label was written by hand by Claude (Anthropic) on 2026-11-29, as its guess at what planning officers might type. No instruction comes from a real user or a chat log, and none was produced by the templates in `build_dataset.py`. Treat it as a stand-in until real instructions are collected.
- **A test set only. It must never be used for training or for tuning a reader.** `build_dataset.py` reads this file and drops any generated instruction that equals one of these texts, or contains one as a run of whole words (case, punctuation and spacing ignored); it then re-reads the files it wrote and fails if any remain. Do not edit templates, rules or word lists by looking at misses here; use the validation split for that.
- **One labeller, no second opinion.** The labels follow the conventions in `DATASET_CARD.md`. They were checked once against the two readers' outputs for labelling mistakes; that pass added one accepted alternative and changed no expected call.

## Format

One JSON object per line, in the shape of the cases in `chat_eval.json`:

| Field | Meaning |
|---|---|
| `id` | `hard-001` … `hard-188` |
| `category` | one of the eleven below |
| `text` | the instruction |
| `changes` | the plan it is typed against: `[{label, kind}]`, empty for an empty plan |
| `expect` | the expected calls. Only the listed arguments are checked, as in `verify-next-chat.ts` |
| `acceptable` | optional: other call lists that are also a correct reading (15 cases) |
| `note` | optional: why an argument is left unchecked or an alternative is accepted (23 cases) |

Scoring is `common.score`: a case is right when the predicted calls match `expect` or one of `acceptable`. Where a reading was open and no small set of alternatives covers it, the open argument is left out of `expect` (for example the side of "about half a hectare", which is not a round number of metres) or the case was not written at all.

## Categories

| Category | Cases | What it covers |
|---|---|---|
| `indirect` | 14 | the need is stated and the kind of change is not named ("we could use some shade along Jurong Lake") |
| `typos_sms` | 16 | typos and SMS spelling in verbs and kind words ("pls ad a bus stp at Opp Jem"); place names are spelt correctly |
| `singlish` | 16 | Singlish and informal phrasing, particles, dropped verbs |
| `multi_step` | 15 | two or three edits in one message, including lists that share a verb |
| `reference` | 17 | changes named by position, by a given name, or by a pronoun ("make the second one bigger", "scrap the solar") |
| `numbers` | 20 | spelt-out numbers, units, areas, relative sizes ("a quarter longer", "trim 150 metres off the trees") |
| `dates` | 16 | "by 2030", "two years later", "'31", two years in one sentence |
| `no_call` | 18 | negations, questions and remarks that must produce no call ("don't add any more bus stops") |
| `place_names` | 17 | place names that contain a kind word, a preposition or "Road", or that come in several forms (Farrer Road, Six Battery Road, Gardens By The Bay) |
| `new_road_vs_road` | 21 | the new-road kind against green streets, car-free streets, road pricing, bus lanes and questions about roads |
| `shocks` | 18 | stress tests named indirectly, removed, swapped or listed |

142 cases expect one call, 16 expect two, 8 expect three and 22 expect none. 90 are typed against a plan that already has changes.

Place names are real: every place in a label is a station, bus stop or building in `vocab.json`, with at most "MRT", "station", "stn" or "bus stop" added.

## Judgement calls to know about

- "widen the road near Jem" expects no call: no kind widens an existing road.
- "build a road from … to …" expects a new road although it does not say "new".
- "should"-style statements about an existing change ("the bus stop should open in '31") are read as edits; questions and hypotheticals ("if we removed the bus stop, how much would we save?") are not.
- "what if …" about an event is a stress test, as in the 72; "how would a pandemic change bus ridership?" is a question.

## Scores on 2026-11-29

Measured with `evaluate.py --keyword --set hard` and `evaluate.py --baseline --set hard`. Neither reader was changed after scoring.

| Category | Cases | Keyword reader | Trained baseline (exported) |
|---|---|---|---|
| indirect | 14 | 1 | 4 |
| typos_sms | 16 | 0 | 10 |
| singlish | 16 | 7 | 8 |
| multi_step | 15 | 1 | 3 |
| reference | 17 | 12 | 12 |
| numbers | 20 | 4 | 5 |
| dates | 16 | 3 | 6 |
| no_call | 18 | 5 | 8 |
| place_names | 17 | 16 | 15 |
| new_road_vs_road | 21 | 11 | 12 |
| shocks | 18 | 6 | 12 |
| **all** | **188** | **66 (35.1%)** | **95 (50.5%)** |

56 cases are read by both, 39 by the baseline only, 10 by the keyword reader only, 83 by neither.

## Limits

- 188 cases split over eleven categories: a category score moves by 5 to 7 points per case, so small differences between readers within a category mean little.
- English with light Singlish. No Malay, Mandarin or Tamil, no voice-transcription errors.
- Typos never touch a place name, as in the training data.
- The cases use places around Jurong East and a handful elsewhere; the readers are not place-specific, but a fine-tuned model might be.
