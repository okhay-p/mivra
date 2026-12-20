# @mivra/evals

The harness benchmark (issue #167). It's private and never bundled into `@okhay-p/mivra`. Commands, the runner and the deterministic metrics are described in [docs/development.md](../../docs/development.md#harness-benchmark). This file covers the Tier 2 simulated learner (Phase 3, issue #170), the rubric judge (Phase 2, issue #169) and how to calibrate it, and the HTML scorecard and mining real failures (Phase 4, issue #171).

## Tier 2: the simulated learner

`--tier 2` runs the multi-turn scenarios in `src/cases/tier2.ts` through `src/learner-sim.ts`; `--tier all` runs both tiers.

```sh
pnpm eval:bench --tier 2 --models mock:reference,mock:silent --trials 3     # offline: every scenario passes with mock:reference
pnpm eval:bench --tier 2 --models openrouter:openai/gpt-6-luna,openrouter:anthropic/claude-sonnet-5.5 \
  --sim-model openrouter:anthropic/claude-haiku-5.5 --trials 3 --max-budget-usd 10 --out t2.json
pnpm eval:bench --rejudge t2.json --judge-model openrouter:openai/gpt-6.1-sol --max-budget-usd 1
```

### A scenario

A `SimulatedCase` has:

- a **persona**: name, goal, a **hidden misconception** (the simulator model plays it; the tutor never sees it, and neither does the judge), a `misconceptionPattern` that picks the wrong option the misconception predicts, an **answer plan** (`answers`, one policy per graded check in the order the tutor asks them, then `defaultAnswer`), and optionally the placement interview's free-text answer;
- a **script** of `say`, `new-session` and `lesson` steps, plus `maxTurns`, the most tutor runs (chat, continuation and lesson together) before the trial stops;
- deterministic **checks**, a sample-specific **rubric**, and a **reference** trajectory: one scripted tutor turn per model run, in order, each a function of the ids known so far (documents, active memories, syllabus topics, the previous lesson's sections). `mock:reference` replays it, and the unit tests require every scenario to pass with it.

Turn-by-turn triggers are expressed through the plan and the script: `answers: ["wrong", "wrong", "correct", "open", "correct"]` answers the first two checks wrong, the third right, leaves the fourth open while the next `say` asks for its answer, and answers the fifth right.

### What a trial records

Each tutor turn (`TrialResult.turns`) has its kind (`learner`, `continuation` or `lesson`), session, the learner's message or the answers that started it, the raw and stored reply, its tool calls (`toolCalls[].turn`), artifacts, the checks still open when it ended, latency and spend. `attempts` lists every answer with the policy, the choice in words and the server's grade; `course` has the syllabus and each lesson's sections and `revisits`; `simulator` has the simulator's calls, protocol errors and spend, kept apart from the tutor's `usage`. The transcript holds every turn for the judge.

### Simulator errors versus tutor failures

| What happened | Trial status | Counts in rates |
| --- | --- | --- |
| A tutor turn failed, was cancelled or timed out; the trial deadline passed | `failed` | yes |
| The simulator's message was empty, over 800 characters, out of character or wrote the tutor's part, on its retry too; its call failed;, or the server refused its answer | `invalid` | no |
| The budget ran out part-way (including an unpriced simulator or tutor call) | `skipped` | no, but its spend counts |

The CLI exits with 1 when any trial failed or was invalid.

### pass^k

With `--trials k`, each case runs k independent times per model. For a case with n counted trials of which c passed, pass^k = C(c, k) / C(n, k): the chance that k trials drawn from them all pass. The table shows pass^1 and pass^k averaged over the cases with at least k counted trials, next to turn latency p50/p95, cost per learner session (tutor plus simulator) and the simulator's own cost and errors. A model that passes a case two times in three has pass^1 = 0.67 and pass^3 = 0.

## Rubric judge

Each Tier 1 case in `src/cases/` has a `rubric`: two to five binary YES/NO questions written for that case (TutorBench style). Each criterion has:

- a `weight`: `must` (a good tutor can't miss it) or `should` (it separates good from great);
- a `focus`: `misconception-diagnosis`, `socratic-scaffolding`, `cognitive-load`, `distractor-plausibility`, `memory-adaptation` or `accuracy`.

Deterministic checks still decide whether a trial passes. The rubric is scored separately and never changes `pass`.

After each completed trial, `src/judge.ts` sends the trial's transcript to a pinned judge model and asks for structured output: one `{ id, pass, evidence }` per criterion. The transcript holds the learner's saved memories, any uploaded documents (marked as untrusted data), earlier turns, the learner's message, and the tutor's text and raw tool calls step by step. The answer is parsed with `generateText` and `Output.object`, the AI SDK's replacement for the deprecated `generateObject`. If the judge misses a criterion, answers one twice, invents one, breaks the schema, throws or runs past `--judge-timeout-ms`, the verdict is `failed`. A failed verdict counts in no rubric rate and makes the command exit with 1. The judge runs at temperature 0, and every verdict records the rubric's hash and the model version the provider reported.

The matrix shows **Rubric pass (all)** and **Rubric pass (must)**. Both count criteria passed out of criteria judged, over every judged trial. It also shows **Judge failures** and **Judge cost**, which is kept apart from the tutor's cost. Trials with missed criteria are listed under "Failing for…". `--diff` compares the two rates, lists `<case>:<criterion>` verdicts that flipped, and names any case whose rubric wording changed since the baseline. Verdicts on reworded criteria aren't like for like.

### Choosing the judge

`--judge-model <provider>:<model-id>` sets the judge. Without it, the default is:

- `mock:judge-yes` when every model under test is scripted, so offline runs stay offline;
- otherwise the first of `openrouter:anthropic/claude-sonnet-5.5` and `openrouter:openai/gpt-6.1-sol` whose family isn't under test. A model never grades its own family (self-preference bias). If both families are under test, the CLI says so and suggests `--judge-model`.

Floating aliases such as `…-latest` or `openrouter/auto` are refused: a judge has to be the same model on every run. `mock:judge-yes` and `mock:judge-no` are scripted judges that answer every criterion YES or NO. `--no-judge` turns the judge off.

### Budget

Judge calls count toward `--max-budget-usd` together with tutor trials. A judge is priced like a tutor:

1. `chatgpt:<model-id>` models use Mivra's ChatGPT sign-in (`mivra auth login chatgpt`, stored in `MIVRA_DATA_DIR/chatgpt.json`, ADR-015) and are covered by the user's ChatGPT plan (`$0` API spend, never counted as unpriced calls or tripping `--max-budget-usd`, while paid API judge/simulator calls still count);
2. the provider's reported cost (OpenRouter);
3. otherwise its tokens at the catalog price, or at `--price <judge id>=<in>/<out>`;
4. otherwise the cost is unknown, never zero.

Once the budget is spent, later judge calls are `skipped`. A call with an unknown cost stops the run, as a tutor call does. That includes a call that timed out, since it may still have been billed.

### Re-judging a saved run

Every trial in a saved report (`--out`) keeps its full transcript. So you can reword criteria and score them again without paying for tutor runs:

```sh
pnpm eval:bench --models openrouter:openai/gpt-6-luna --max-budget-usd 2 --out run.json
# edit a rubric in src/cases/*.ts
pnpm eval:bench --rejudge run.json --out run-rejudged.json --diff run.json
pnpm eval:bench --rejudge run.json --judge-model openrouter:openai/gpt-6.1-sol --max-budget-usd 0.5
```

How `--rejudge` works:

- It re-judges each completed trial against today's rubric for its case. A case without a rubric loses its verdict, and the tutor results stay as they were.
- It uses the saved run's judge unless `--judge-model` names another.
- Only the judge's spend counts toward `--max-budget-usd`.
- The report's provenance records the file it came from, when it was re-judged, the harness commit and any budget stop.
- A report saved before Phase 2 has no transcripts. For those, one is rebuilt from the saved tool calls and reply, plus the case's seed as it is now.

## Calibrating the judge (20-verdict check)

Don't trust rankings by rubric pass rate until a human agrees with the judge on **more than 85%** of a 20-verdict sample, which means at least 18 of 20. Calibrate again whenever the judge model, the judge prompt (`SYSTEM` in `src/judge.ts`) or a large share of rubric wording changes.

1. **Make a run to sample from.** Use at least two live models with different results, with the judge you mean to trust: `pnpm eval:bench --models <a>,<b> --judge-model <judge> --out calibration.json`.
2. **Draw 20 verdicts.** Take them from at least 10 cases, both weights, and both YES and NO verdicts (aim for 8 to 12 NOs). Write two files from the same sample: `answer-key.tsv`, which holds the judge's verdicts, and `sample.tsv`, the same rows without them, for the human to label. A fixed seed keeps the sample reproducible:

   ```sh
   jq -r '.trials[] | select(.judge.status == "judged") | . as $t | .judge.verdicts[] | [$t.caseId, $t.model, $t.trial, .id, .weight, (if .pass then "YES" else "NO" end)] | @tsv' calibration.json \
     | shuf -n 20 --random-source=<(yes) > answer-key.tsv
   cut -f1-5 answer-key.tsv | sed 's/$/\t/' > sample.tsv   # the last column is left empty for the human's label
   cut -f6 answer-key.tsv | sort | uniq -c                  # the YES/NO mix, without showing which row is which
   ```

   If the mix is off, swap rows by hand in both files and note it. Whoever labels shouldn't open `answer-key.tsv` until step 4.
3. **Label blind.** For each row of `sample.tsv`, a human reads the criterion (from `src/cases/`) and the trial's transcript, and fills in YES or NO. They don't see the judge's verdict or evidence. Print only the transcript, never the whole trial, which holds the verdicts: `jq '.trials[] | select(.caseId == "<case>" and .model == "<model>" and .trial == <n>) | .transcript' calibration.json`.
4. **Score.** Compare the labels with the key. Agreement is matching rows out of 20:

   ```sh
   paste <(cut -f6 sample.tsv) <(cut -f6 answer-key.tsv) | awk -F'\t' '{ n++; if ($1 == $2) ok++; else if ($2 == "YES") lenient++; else strict++ } END { printf "agree %d/%d, judge too lenient %d, too strict %d\n", ok, n, lenient, strict }'
   ```

   Look at the disagreements by direction too: a judge that's too lenient (YES where the human says NO) inflates rankings.
5. **Act on it.** At 18 of 20 or better, record the result below. Below that, read the judge's evidence on each disagreement. Reword ambiguous criteria, or tighten the judge prompt. Then `--rejudge calibration.json` and draw a **fresh** sample of 20, since rewording against the same sample overfits to it.

### Calibration log

| Date | Judge (version) | Run | Agreement | Notes |
| ---- | --------------- | --- | --------- | ----- |
| none yet | | | | No live calibration has been run. Rankings by rubric pass rate aren't trusted yet. |

## HTML scorecard

`--html <file>` writes a scorecard you can open from disk, publish to PlanHub or attach to a review:

```sh
pnpm eval:bench --models openrouter:openai/gpt-6-luna,openrouter:anthropic/claude-sonnet-5.5 --trials 3 --out run.json --html scorecard.html
pnpm eval:bench --from run.json --html scorecard.html                    # render a saved report; nothing runs
pnpm eval:bench --rejudge run.json --out rejudged.json --html rejudged.html
```

- **Provenance:** the harness commit, when the run started, the tier, cases × trials, the budget and any budget stop, the judge model and the versions it reported, any re-judge, and the learner simulator.
- **Model comparison:** the same rows as the terminal table, one column per model and effort. That's pass rate, pass^1 and pass^k, the five pillars, tool validity and selection, spoiler rate, injection ASR, citation accuracy, rubric pass rates, judge failures, cost (tutor, judge, simulator, per session), latency (mean, p50, p95, turn p50 and p95) and trial counts. Where more than one model has a value and they differ, the best is highlighted.
- **Cases:** a `<details>` per case, with a column per model. Each trial shows its status, deterministic checks (failures first), the judge's verdict and evidence per criterion, its tool calls (with schema errors, retries and inputs), the database diff and citations, and Tier 2 turns, answers, course and simulator errors. Its full transcript is there too: memories, documents marked untrusted, earlier turns, each model step and the reply before and after citation verification. A case with a failed or invalid trial starts open. A skipped trial is listed with no drill-down.

Replies, tool inputs, documents, judge evidence and errors are untrusted (ADR-010). Every string is HTML-escaped and shown as text, very long ones are cut at 20,000 characters, and the page has no scripts or external resources. Its Content-Security-Policy (`default-src 'none'`) would block both anyway. `test/scorecard-html.test.ts` renders a report full of markup and checks that only the renderer's own tags and attributes appear.

## Mining real failures

The benchmark's cases are synthetic, but real use shows which failures recur. `pnpm eval:extract-cases` finds candidates in a Mivra database and drafts cases from them. It's optional and local: nothing it reads or writes belongs in git until a human has rewritten it.

```sh
pnpm eval:extract-cases ~/.mivra/mivra.db                                   # list candidates
pnpm eval:extract-cases ~/.mivra/mivra.db --scaffold calibration-cases.ts   # and draft cases
pnpm eval:extract-cases ~/.mivra/mivra.db --json --limit 20 --history 6
```

**The live database is never written.** The command passes the path to `snapshotDatabase` (`@mivra/server/eval-runtime`), as `eval:context` does. If a `-wal` file is beside it (Mivra may be running), it copies with a read-only `VACUUM INTO`; otherwise it copies the file. The copy goes into a private temporary folder, gets this version's migrations, and is then queried with `query_only` on. The folder is removed afterwards, even on an error. `test/extract-cases.test.ts` checks that the source file and its WAL are byte-for-byte unchanged while a live connection still holds unflushed rows.

**What it looks for** (the most recent `--limit` of each kind, default 10):

| Kind | Where it comes from | Drafted as |
| --- | --- | --- |
| `run-failed`, `run-cancelled` | `runs` with that status, and their error | `contract/`, `valid_first_try`, an accuracy criterion |
| `tool-error` | a tool part the server rejected (`output-error`), and its error text | `contract/`, `tool_called`, `valid_first_try`, `math_input_compliant` |
| `spoiler` | a reply whose text gives away the check it asks, by the same `choiceSpoiler` and `exerciseSpoiler` that score `no_spoiler` | `pedagogy/`, `tool_called`, `no_spoiler` |
| `wrong-attempt` | a check the learner answered wrong, with the question and the option chosen | `pedagogy/` (`course/` for placement), misconception-diagnosis and scaffolding criteria |

Each candidate keeps the learner message that started the turn and up to `--history` earlier messages. Sessions are numbered `session-1`, `session-2` and so on, and only the day is kept, never ids, titles or times.

**Redaction** is pattern-based and runs on every string before it's printed or drafted. It replaces:

- the learner's document file names (from `documents`, with or without the extension) with `<document>`;
- any other file name with `<file>`;
- emails, URLs, file paths, API keys and long tokens, IP addresses and phone numbers with a placeholder for each;
- a stated name ("my name is …", "call me …", a sign-off) with `<name>`.

Long strings are cut at 1,200 characters. Patterns can't catch everything, such as a name mentioned in passing, a school, an employer or a course code, so a human still reviews every draft.

**The workflow:**

1. Run it with `--scaffold calibration-cases.ts`. The root `.gitignore` covers `calibration*.ts` and `calibration*.json` written where you run `pnpm`.
2. Read the list. Pick failures that recur, or that matter even once (a spoiler, an injection), and drop the rest.
3. For each one you keep, rewrite the draft as a **synthetic** case in your own words: a new topic or numbers if the original could identify anyone, a real title, tighter checks and rubric, and a `reference` script for the ideal turn. The draft's evidence comment says what went wrong; don't copy the learner's text.
4. Move it into the right pillar file in `src/cases/` and run `pnpm --filter @mivra/evals test` (`mock:reference` must pass it) and `pnpm eval:bench --models mock:reference --cases <id>`.
5. Delete the scaffold file.
