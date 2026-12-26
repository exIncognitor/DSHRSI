# Evaluation

[Cross-domain studies and offline replay](TRANSFER-STUDIES.md)

## Structured transfer

A business request contains a specification, one JSON block and an exact-output contract. No learning instruction, prewritten solver, shell or business-specific grader is exposed to the Actor. The sessions used the DSH AgentLoop in a test host, `deepseek-v4.1-flash-1214`, temperature 0, thinking off, at most four Actor steps and 900 output tokens per step. The full plugin had a separate cap of 19 model calls for built-in review, diagnosis and trial replay. Equal execution budgets do not imply equal total cost.

The main study used 12 rules and five independent empty projects per rule. Each trained on one request. The transfer condition used a different input in a fresh frozen session with the same rule. A correct result had to match the entire trimmed response. The empty baseline used the same plugin with an empty frozen project, not the original DSH host.

| Configuration | Correct on the same 60 new inputs |
|---|---:|
| A · DSH without the plugin | 4 |
| B · One reflection without persistence | 10 |
| C · May propose text or keep current state | 2 |
| D · May propose executable tools or keep current state | 49 |
| E · Full proposal options | 50 |
| Empty · Same plugin without learned resources | 3 |

Of 57 initial errors in E, 52 triggered a learning attempt. Five cases were inconclusive. Two proposals fixed the initial failure but added no target gain. The three correct answers did not trigger learning. Compared with D, E rescued eight cases but lost seven. On unrelated tasks E scored 37/60 versus 38/60 for empty. Learning cost 671 model requests. Transfer cost 110 for E versus 60 for empty.

The text ablation is restricted to the 50 projects that published a skill. With the same code provided only as text, 2/50 succeeded. Executing the tool gave 50/50. Arm C published no text in this run and answers a different question. A second cold-start panel used 60 distinct rules, one project per rule, with one new input per project. Its empty and learned scores were 11/60 and 32/60. Never combine these denominators.

### Offline checks

```bash
node experiments/scale/replay.mjs
# Optional independent scoring with Python 3.11+
node experiments/scale/replay.mjs --crosscheck
# After pnpm install --frozen-lockfile and pnpm run build
node experiments/scale/replay.mjs --tool
node --test experiments/scale/eligibility.test.mjs
```

The [public receipts](../evidence/structured-transfer-v1.json) bind each generated request to SHA-256 digests of the recorded replies. Interrupted sessions count as failures. The [replay](../experiments/scale/replay.mjs) recomputes expected answers from generated data, checks the request bindings and counts exact matches. It does not resample the model or independently authenticate the original sessions. The study source fingerprint identifies the frozen run, which predates the compact retry for truncated or duplicated checks. Raw prompts, local paths, credentials and provider transcripts are excluded.

The optional tool check executes the released p00 function through the plugin’s QuickJS runtime on both saved input distributions. Device 0 had no interval before second 11, but the original answer also attributed device 3’s [0,13) interval to it. This added 11 seconds to the first answer (401 instead of 390). On the transfer input the correct result was 360, versus 392 from the empty plugin. The opt-in compatibility experiment in `eligibility.mjs` is separate from default retrieval.

## HiTab column addressing

Given header cells, merge rectangles and a target label path, return a unique column index or abstain on ambiguity. We derive queries from the annotated header trees of [HiTab](https://github.com/microsoft/HiTab/tree/d179602662b490249baf068a76fbe4137029126e). Only the grader uses those trees. Results count an abstention on an ambiguous reference as correct. The confirmation panel uses all 540 dev tables, checked for overlap with train and test table IDs. Four invalid tables remain in the denominator.

The leaf-label baseline searches each column for the final label and requires a unique matching column. The full-path baseline searches the unexpanded header cells for the whole path. The frozen skill expands merged headers before matching a contiguous label path. The host selected from six implemented procedures using verified development failures. The hand-configured reference uses that same procedure. In this experiment the DSH host used a scripted model to exercise the learning and release flow. The table comparison replays the resulting programs deterministically.

With Node and pnpm as described in the README and Python 3.9+, run these commands from the repository root. The runner fetches the public data at a pinned revision and checks input hashes; no model key is needed.

```sh
pnpm install --frozen-lockfile
pnpm run build
python bench/hitab_columns.py --confirmation evidence/hitab-column-transfer-v2.json
python bench/hitab_columns.py evidence/hitab-column-transfer-v1.json
```

The [confirmation report](../evidence/hitab-column-transfer-v2.json) has all six arms, abstentions, whole-table scores and negative controls. The [earlier report](../evidence/hitab-column-transfer-v1.json) records a transfer failure on a separate panel of 538 test tables. These are comparisons on a derived addressing task. HiTab's published QA systems solve a different input-to-output task.

## AppWorld test-normal

The official Task Goal Completion metric scores each of 168 tasks by its final simulated state. The DSHRSI project's Python evaluation controller generated candidate trajectories in prior runs; the multi-trajectory study selected one end state per task before rescoring. Sixty-four tasks had a third candidate. On the same candidate pools the fixed first trajectory passed 137, first submitted passed 143, and the consensus selector passed the same 143 tasks. The scores describe this experimental controller. The native DSH plugin has its own paired evaluation below.

[Aggregate audit counts](../evidence/appworld-selection-summary.json) · [Official benchmark](https://github.com/StonyBrookNLP/appworld) · [FlashRSI author-reported results](https://github.com/RUC-NLPIR/FlashRSI/tree/42d2a30d36e307ed8dee9ebedefeb22b0f651362#overall-results)

A task provides a JSON batch of legal Excel ranges. The app must deliver the sum of their areas as a single `GRID[n]` receipt. Repeated ranges count separately. A fixed seed translates shapes drawn from public XlsxWriter workbooks to new legal coordinates. This is a derived application workload.

## Native DSH sessions

Each of the twelve inputs was run from two frozen project states. Both snapshots used the same DSHRSI plugin and the same four-level function library. In the public CSV, `parent` identifies the project configuration copied into the learning draft. It retrieved tools by description, used the existing Actor prompt and relied on the model to write the final receipt. The `released` rows use the configuration accepted after the change. Each fresh session had a four-step cap and a 1,200-token output limit per model request. The headless host used the real AgentLoop and ToolRuntime. The model was shown project extension and discovery schemas. The released configuration used typed lookup, a receipt-scoped prompt, original-input binding and terminal tool delivery.

The parent delivered 1/12 and hit the step limit nine times. The release delivered 12/12. Eleven completions were delivered by the host from a terminal tool result and one by the model. An independent geometry check validated the numeric deliveries. There were no transport failures. The measured gain belongs to the configuration acting with the shared library.

Run `python bench/check_panel.py` from a clone to recompute the geometry and headline counts from the [public rows](../evidence/native-panel.csv). An empty numeric delivery records the absence of a valid final receipt. The [aggregate](../evidence/host-resource-native-panel-summary-v1.json) includes the original frozen tree hashes. Public rows contain task inputs, numeric deliveries and counts. Session transcripts are private.

## Six conditions on a separate panel

This controller used the DSH model message protocol, up to two requests per input and up to 32 parallel tool calls in the first step. All conditions saw the same inputs. A per-range calculation could also earn full credit.

| Configuration | Correct / 12 | Tool calls | Model requests |
| :--- | ---: | ---: | ---: |
| Written algorithm as a text skill | 0 | 0 | 12 |
| Existing executable library and parent configuration | 10 | 174 | 24 |
| Typed lookup and old prompt, terminal delivery available | 12 | 12 | 24 |
| New prompt and old lookup, terminal delivery available | 2 | 12 | 22 |
| Typed lookup and new prompt, model rewrites the answer | 3 | 12 | 24 |
| Full release | 12 | 12 | 12 |

The written-algorithm arm exhausted its output budget on all twelve tasks. Typed lookup with the old prompt was a strong baseline at 18,680 tokens. The full release matched its accuracy at 10,194 tokens. A hand-coded resolver for this known geometry task can also achieve full accuracy.
