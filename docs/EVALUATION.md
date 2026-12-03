# Evaluation

[Cross-domain studies and offline replay](TRANSFER-STUDIES.md)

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
