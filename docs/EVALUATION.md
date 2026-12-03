# Working through a worksheet receipt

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
