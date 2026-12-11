# Design QA tools

Deterministic Figma ↔ DOM verification: project a Figma frame into a diff-ready spec, capture the
rendered DOM with the canonical extractor, pair the two sides, and get a machine-readable metric
diff with an honest verification receipt.

## The cycle

Stated once, here. The server's own MCP `instructions`, the
[agent skill](../agents/design-qa-skill.md) and the [tutorial](../design-qa-tutorial.md) point at
this list and add detail to it; none of them redefines it.

1. [`find_breakpoint_variant`](#find_breakpoint_variant) — pick the frame whose **content** width
   matches your render width. Skip it when you already know the frame id.
2. [`get_layout_spec`](#get_layout_spec) with `include_extractor: true` — the Figma side of the
   comparison, plus the canonical DOM extractor.
3. **In the browser, not in a framefit tool** — run that extractor over your CSS selectors and keep
   the snapshot it returns for each one. No tool on this page can do this step: it needs a rendered
   page, and the server never sees one. This is where an agent uses its browser automation.
4. [`suggest_pairs`](#suggest_pairs) — propose `node_id` ↔ selector pairs out of the frame-root
   snapshot, with honest `unmatched_figma` / `unmatched_dom` lists. Skip it when you already know
   which node each selector renders: it is the answer to "I do not know the node ids", not a toll
   gate on the compare.
5. [`compare_node_to_dom`](#compare_node_to_dom) — the measurement, and the verdict.

Then read `verification.complete` — the done-gate. Never claim the UI matches the design while it is
`false` or `blocking[]` is non-empty: each blocking item names the action that closes it. Work those
actions, re-capture the pairs they name (step 3), and run step 5 again. `complete: false` with an
EMPTY `blocking[]` and ZERO ❌ rows means only inherent caveats remain (demotes, out-of-reach axes,
a depth-ceiling tail) — verify those by eye, then you may proceed. If an ordinary response-budget
note says omitted pairs carry FAILing rows, replay `originalArgs.pairs[i]` for each zero-based `i` in
`omitted_pair_indices`; clean omitted pairs are already included in the aggregate verdict and may
stay complete. `omitted_pair_ids` is display-only and may repeat. If the response instead carries
`code:"response_budget"` with `pairs: []`, the prefix-preserving clamp retained no complete pair
detail; a later pair may still fit unchanged when replayed alone. That compact receipt is always
incomplete. Replay every listed position in smaller calls or re-capture smaller DOM roots before
retrying; the clean-omission exception does not apply to this no-detail fallback.

[`get_view`](#get_view) is not a step in that sequence — it is orientation inside a large frame, at
any point. [`examples/first-verdict.mjs`](../../examples/first-verdict.mjs) is the same five steps
as a runnable stdio client, and the [tutorial](../design-qa-tutorial.md) walks them end to end with
a worked example.

To understand *how a node is built* (auto-layout, fills, tokens, component structure) rather than
to verify it against a rendered page, use
[`get_design_context`](navigation.md#get_design_context) — the code-oriented extraction tool.

**Which deployment the examples on this page need.** Every request example below is shaped for the
stdio server the [quickstart](../../README.md#quickstart) installs - substitute your own file key
and node ids and it runs there. Stdio starts a loopback-only browser sidecar, then registers all
tools with that sidecar's one shared `DomSnapshotStore` and its ephemeral public base URL. With
`include_extractor:true`, `get_layout_spec` returns a short loader and an `upload_url` under that
origin. Run the returned `upload_hint` in the browser: the extractor loads from the sidecar, POSTs
the captures there, and returns `{snapshot_ref,summaries}`. Pass that ref as `dom_ref` to
`suggest_pairs`, `compare_node_to_dom`, or `compare_dom_to_dom`; the same store resolves it.

**Fail-soft fallback.** If the loopback bridge cannot bind, stdio still starts. A layout-spec call
that requests the extractor returns the full inline script, no `upload_url`, and
`browser_bridge:{status:"unavailable",reason:"loopback bridge could not start; using inline extractor"}`.
Run the inline extractor and pass its snapshot object as `dom_snapshot`/`dom`. This fallback keeps
the workflow available but sends the large extractor and snapshots over the MCP wire. The
[`examples/first-verdict.mjs`](../../examples/first-verdict.mjs) file-based path remains useful when
a browser client cannot use `dom_ref` directly.

**Where the response examples come from.** Each one below is a real return of that tool's handler,
captured from the request shown above it against a stub of one small Figma file (a `Product card`
section holding a `Desktop` and a `Mobile` frame, the Desktop one holding the 320x420 card the other
examples measure). They are then **trimmed, never edited**: an elided array or object tail is marked
`/* ... */`, and two strings too long to print — the short loader and the report markdown — are
replaced by a `<..., N chars - elided>` placeholder. Nothing is added.
`mcp-server/tests/unit/docs-response-examples.test.ts` rebuilds every capture from the handler on
each test run and fails if a key or a value on this page is not in it.

---

### get_layout_spec

Diff-ready layout spec of nodes: rect, auto-layout axis/gap/padding, in-flow children geometry,
typography, fill hex, component identity. A shallow node fetch, plus one cached ancestor lookup when
a color is bound to a variable - use it to pick the target frame width and build node<->selector
pairs before `compare_node_to_dom`.

A requested id the file does not contain comes back as `{ node_id, error: "not found" }`; one
whose response root is a different node comes back as `{ node_id, error: "malformed scoped root" }`
instead of a spec.

`include_extractor:true` returns the DOM extractor (schema-versioned with the server) as
`extractor_js`: the loader thunk that fetches the canonical script (`extractor_mode:"loader"`, the
default) is returned when the server has a public base URL - including stdio's ephemeral loopback
sidecar. The same sidecar store returns an `upload_url` that the extractor can POST snapshots to,
yielding a `dom_ref`. Whenever `extractor_mode:"inline"` is passed, the full script comes back
inline. If stdio's sidecar could not start, loader mode also falls back to the full inline script,
adds `extractor_note`, omits `upload_url`, and adds the `browser_bridge` receipt shown above.

The exact delivered `content[0].text` is capped at 1 MiB (`1_048_576` UTF-8 bytes), including
hydration, degradation, extractor and upload guidance. When a batch is too large, the tool keeps the
largest contiguous prefix of complete `specs` entries and reports the positional suffix in
`omitted_node_ids`; duplicate ids remain duplicated, so re-request that suffix as given. If even the
first complete entry plus the required suffix metadata cannot fit, or the fixed envelope alone is too
large, the tool returns the bounded static `isError:true` `response_too_large` result instead of a
partial entry. `first_item_oversize` means the first retained entry plus required omitted-suffix
metadata cannot fit in this batch. The entry may fit when replayed alone: retry the first input
position by itself or with fewer `node_ids`, lower `max_depth`, or no inline extractor. For
`envelope_oversize`, fixed response metadata — including `file`, `omitted_node_ids`, and
extractor/upload guidance — cannot fit even without a `specs` entry. First retry without
`include_extractor` or with fewer `node_ids`, then verify or correct the `file` and node ids. If the
minimal request metadata is already correct, this request cannot be represented under the fixed
limit.

**Parameters**

| Parameter | Type | Description |
| --- | --- | --- |
| `file` | string, **required** | Figma file URL or raw key |
| `node_ids` | string[], **required** | Node ids to project into diff-ready layout specs, up to 20 per call (batched in one REST call). |
| `include_extractor` | boolean (default `false`) | Include the canonical DOM extractor script (paste it VERBATIM into chrome-devtools `evaluate_script`). |
| `extractor_mode` | `"loader"` \| `"inline"` (default `"loader"`) | `loader`: a short thunk that fetches the versioned extractor from the server (`GET /api/dom-snapshots/extractor.js`) instead of inlining the whole script every call; stdio serves it from its loopback sidecar and falls back inline only if that bridge is unavailable. `inline`: always return the full extractor script (e.g. if the loader's script-tag injection is CSP-blocked). |
| `max_depth` | integer 1–8 (default 4) | Capture depth for BOTH sides (Figma projection + emitted extractor). Drill into a `childrenTruncated` branch by re-fetching it deeper (e.g. `max_depth:6`) - pass the SAME `max_depth` to `compare_node_to_dom` for that pair, or the Figma/DOM sides desync. |
| `text_leaves` | boolean (default `false`) | Instead of the full spec tree, return a flat list of leaf TEXT nodes (id/name/path/text_snippet/typography) under each node_id - one call to enumerate typography for pair-building/inspection, no manual frame->children->text drill. Respects `max_depth`; `text_leaves_truncated` flags leaves beyond the depth cut (raise `max_depth` to reach them). |
| `include_variables` | boolean (default `true`) | Resolve bound color variables and ancestor variable modes. Set `false` to skip the variables and ancestor-mode stages when only geometry/typography are needed, avoiding latency on large files. |
| `figma_token` | string | Override Figma PAT |

**Example**

```json
{
  "file": "https://www.figma.com/design/AbCdEf012345/Product-Page",
  "node_ids": ["12:340"],
  "include_extractor": true,
  "max_depth": 4
}
```

Response (abridged), from a healthy stdio loopback sidecar:

```jsonc
{
  "file": "AbCdEf012345",
  "snapshot_schema": 7,
  "specs": [
    {
      "node_id": "12:340",
      "spec": {
        "node": { "id": "12:340", "name": "Product card", "type": "FRAME" },
        "children": [
          { "id": "12:341", "name": "title", "type": "TEXT",
            "rect": { "x": 16, "y": 16, "w": 288, "h": 24 },
            "text": { "fontFamily": "Inter", "fontWeight": 600, "fontSize": 16 },
            "textSnippet": "Product card", "children": [] }
          /* ... then "price" (12:344) and the "list" frame (12:350) with its eight items */
        ],
        "rect": { "x": 0, "y": 0, "w": 320, "h": 420 },
        "axis": "col",
        "autoLayout": { "gap": 12, "padding": { "top": 16, "right": 16, "bottom": 16, "left": 16 } }
      }
    }
  ],
  "hydration": [
    { "node_id": "12:340", "held_depth": 5, "hydrated": true, "drill_free_upto": 4,
      "cause_breakdown": { "depth": 0, "breadth": 0, "budget": 0 } }
  ],
  "extractor_js": "<loader thunk, 495 chars - elided>",
  "upload_url": "http://127.0.0.1:3846/api/dom-snapshots/<capToken>",
  "upload_hint": "call the extractor as: async () => { const extract = <extractor_js VERBATIM>; return await extract([\"<sel>\", …], \"<upload_url>\", 3, 90); } — extractor_js decides for itself whether to load the canonical script from the server (loader) or is already the full script (inline); it returns {snapshot_ref, summaries}; pass pairs to compare_node_to_dom as dom_ref:{ref, index} (selector position, 0-based, disambiguates duplicates) or {ref, selector}; a batch >2MB — split it into several POSTs under the same upload_url (the limit is per-POST, not per-session)"
  /* If the stdio bridge cannot start, upload_url/upload_hint are absent; extractor_js is the full
     inline script and the response adds extractor_note, extractor_hint, and the browser_bridge
     unavailable receipt documented above. */
}
```

The spec keeps flow children only. When a node's direct children include rendered but absolutely
positioned layers (`layoutPositioning: ABSOLUTE` - overlays, modals, pins), that node carries
`outOfFlow: N` (mirroring the DOM snapshot's field of the same name) instead of listing them:
raising `max_depth` will NOT reveal such a child - request its node id directly, or pair it as its
own pair in `compare_node_to_dom`.

**Variable-bound colors carry their token name.** `fillHex`/`strokeHex` (and a TEXT child's
`text.colorHex`) are the RAW paint values from the REST response - for a color bound to a Figma
variable that raw hex is a snapshot in the library's default mode and may legitimately differ in
the app under another mode. When the binding can be resolved, the spec carries a sibling
`fillToken`/`strokeToken`/`text.colorToken` object: `{ token, defaultHex?, effectiveHex,
effectiveModes?, effectiveModeSource? }`. `token` is the variable name (the thing to write into
code); `effectiveHex` is the evidenced rendered value. A multi-mode token whose mode no proven pin
decides has `effectiveHex: null` and `effectiveModeSource: "unverifiable"`; `defaultHex` remains
diagnostic only. Pins above the requested node are read the way `compare_node_to_dom` and
`get_design_context` read them: for the nodes with a variable-bound color, one targeted projection
of the file per call (at most three requests, at depths 4, 8 and 16, pinned to the file version of
the node fetch) proves each node's path from the page down. Without the file's own variables the
lookup runs only for colors bound to a published library variable, and only on a server with the
library graph or snapshot fallback - otherwise nothing could use the mode. A pin on that path is
reported as `ancestor_chain`; a proven path with no pin confirms the default mode
(`confirmed_default`). When the path cannot be proven - for example the time or size budget, a node
deeper than 16, a changed file version, an ambiguous or malformed path - the value stays
`unverifiable` and `degraded_stages` carries `{ stage: "ancestor_discovery", reason, ms, node_ids }`.
On a large file the cold projection can take tens of seconds. Projection responses that match the
pinned version are cached per file, version, node set and depth (for `FILE_STRUCTURE_TTL_SEC`, 5
minutes by default), so a repeat call for the same nodes reuses them; a request that failed or timed
out is not cached and is paid again. When both tools name a binding they name it identically - one
shared resolver - but today `get_design_context` does not name every binding this tool can: a
single-mode variable bound at the PAINT level renders there as its raw hex (a legacy naming path
that predates paint-level reads), and a name recovered from the snapshot-DB tier is likewise
known here and not there. When the fill is bound but
NO resolver can name it (stdio without variables access, non-Enterprise file, unpublished
variable), the spec keeps the raw `fillBoundVar` alias id and no token object; if the variables
fetch itself failed or timed out, the response says so in `degraded_stages` (stage `variables`,
with the ms spent) - an absent token with no degradation entry means "nothing can name it", not
"the fetch broke".

---

### suggest_pairs

Propose Figma-node <-> DOM-element pairs (by text/size/order/role) with confidence + ambiguous flags
+ honest unmatched, so you review proposed pairs instead of hand-building them (compound `I...;...`
ids come dug out of the frame). Two-step: capture the frame-root DOM subtree with the extractor,
pass it here, feed confirmed pairs to `compare_node_to_dom`.

Under an unpaired parent (or once one side of a pair is a leaf), its descendants are not
inspected - the top is reported honestly in `unmatched_figma` / `unmatched_dom` instead, and you
drill in by hand.

Every proposal carries the receipt the ranking ran on: `score`, `margin` over the runner-up, both
rects, the DOM `dom_tag`, and `dom_selector` - the capture-root selector (which the extractor
already refused to accept unless it matched exactly one element) `:is()`-scoped over the
`dom_path`. It is pasteable as the *extractor's* root selector to re-capture that element -
`compare_node_to_dom` itself takes a snapshot or a `dom_ref`, never a selector, and a `dom_ref`
selector has to match the string the extractor was given byte-for-byte. No root selector in the
snapshot means no `dom_selector` field: an address is never synthesized. Each entry of
`candidates[]` carries the same `dom_tag` and `dom_rect` as the pair row: two near-tied candidates
print the same rounded `score`, and the tie then falls to document order, so the identity fields
are what actually decide it. A `children_skipped` row carries the list too, even when the runner-up
was too weak to be called an alternative - if it was decisive enough to withdraw a subtree, it is
named. Read the receipt, not the word - an
exact text match is worth +100 of a ~145 scale, so on a frame of containers every proposal reads
`low`, which says *no text on either side here*, not *bad geometry*. Those are yours to confirm,
and the two rects are usually enough to do it by eye. `children_skipped: true` means the lead over
the runner-up was inside the ambiguity band and no text below could settle it, so the subtree was
**not** matched underneath a parent that may be wrong - confirm or retarget the pair, then re-run
rooted on the confirmed element. A withheld subtree appears in *neither* unmatched list, on
purpose: an unmatched row asserts "no counterpart here", and we did not look. `summary.
children_skipped` counts those pairs, so an all-zero unmatched summary is not read as full
coverage over a frame where some nodes were never judged.

An address is only as fresh as the capture it came from. An `nth-child` chain always resolves to
*something*: after a navigation or a re-render the same chain can land on a different element, the
extractor answers `ok`, and `compare_node_to_dom` then reports the difference between two unrelated
elements as a design defect. Measured on an in-app route change, a pair scored against a 1280x348
grid re-resolved to a 44x44 button - silently, with `status: "ok"`. That is what `dom_rect` is for:
if the element you are about to compare no longer matches the rect on the row, re-capture instead
of trusting the verdict.

**Parameters**

| Parameter | Type | Description |
| --- | --- | --- |
| `file` | string, **required** | Figma file URL or raw key |
| `frame_node_id` | string, **required** | Frame/root node to align against the DOM subtree |
| `dom_snapshot` | object | `DomSnapshot` object from the canonical extractor (`get_layout_spec include_extractor:true`) - the WHOLE frame-root subtree (root selector), carrying per-node `path`. Pass the OBJECT (same shape as `compare_node_to_dom.dom`), not a stringified JSON. Pass exactly one of `dom_snapshot` \| `dom_ref`. |
| `dom_ref` | object `{ ref, selector?, index? }` | Reference to a browser-uploaded snapshot (`get_layout_spec` `upload_url` flow) instead of inlining the whole-frame DOM JSON. HTTP deployments and stdio's healthy loopback sidecar construct the shared snapshot store; only degraded stdio needs `dom_snapshot` inline. `ref` = the `snapshot_ref` from the extractor POST; `selector` must match byte-for-byte the root selector passed to the extractor, OR `index` addresses it by position (safe on duplicate selectors). Pass exactly one of `dom_snapshot` \| `dom_ref`. |
| `max_depth` | integer ≥ 1 | Bound matching depth (large frames - pair a subtree at a time). Levels 0..max_depth inclusive are processed. |
| `figma_token` | string | Override Figma PAT |

**Example**

```json
{
  "file": "https://www.figma.com/design/AbCdEf012345/Product-Page",
  "frame_node_id": "12:340",
  "dom_snapshot": {
    "schema": 7,
    "selector": ".card",
    "innerWidth": 320,
    "rect": { "x": 0, "y": 0, "w": 320, "h": 420 },
    "borders": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
    "paddings": { "top": 16, "right": 16, "bottom": 16, "left": 16 },
    "scroll": { "top": 0, "left": 0 },
    "children": [
      {
        "kind": "element",
        "tag": "h3",
        "classList": ["card__title"],
        "path": "> :nth-child(1)",
        "rect": { "x": 16, "y": 16, "w": 288, "h": 24 },
        "text": "Product card"
      }
    ]
  }
}
```

The `dom_snapshot` above is a two-node snapshot cut down to fit the page; the real one is whatever
the extractor printed for the frame root, pasted whole.

Response (abridged):

```jsonc
{
  "file": "AbCdEf012345",
  "frame": { "id": "12:340", "name": "Product card", "type": "FRAME" },
  "pairs": [
    { "node_id": "12:341", "name": "title", "type": "TEXT", "dom_path": "> :nth-child(1)",
      "dom_selector": ":is(.card) > :nth-child(1)",
      "confidence": "high", "signals": ["text-exact", "size", "order"],
      "score": 100, "figma_rect": { "w": 288, "h": 24 }, "dom_rect": { "w": 288, "h": 24 },
      "dom_tag": "h3", "figma_text": "Product card", "dom_text": "Product card" }
    /* score 100 = the unique-text bijection, which is not ranked against a runner-up, hence no
       margin. A container proposal instead reads confidence low, score ~30, margin ~3 and
       children_skipped: geometry only, unresolved, yours to confirm */
  ],
  "unmatched_figma": [
    { "node_id": "12:344", "name": "price", "reason": "no DOM candidate", "rect": { "w": 288, "h": 20 } }
    /* ... then the "list" frame (12:350), same shape */
  ],
  "unmatched_dom": [],
  "summary": { "paired": 1, "ambiguous": 0, "unmatched_figma": 2, "unmatched_dom": 0 }
}
```

---

### compare_node_to_dom

Deterministic metric diff between Figma nodes and DOM computed snapshots: sizes, inter-child gaps
(derived from geometry - insensitive to margin/padding/gap implementation), effective paddings,
cross-axis offsets, typography, colors, component identity (warn-only). Returns machine-readable
rows `{prop, figma, dom, delta, status}` per pair + a ready "Verified against Figma" markdown block.
Snapshots come from the canonical extractor
(`get_layout_spec include_extractor:true`).

Token rows with status `review` carry `figma`/`dom` token names - judge them: return **same
token** (-> resolved) only if the names denote the same concept; **wrong token** (-> report) ONLY
when they denote clearly-DIFFERENT concepts (e.g. error vs success); when the names cannot be
bridged either way (a possible rename), answer **unsure** and escalate - never call it wrong. A
matched `review` row with two concrete values is advisory unless it is `semantic-diverged` or
`bound-unresolved`: equal `mode-unconfirmed` and `semantic-confirm` reviews stay visible but do
not enter `blocking` or hold `complete` false. Missing values still block. A `semantic-diverged`
row was measured against the authored codeSyntax mappings (the file's own variables and its synced
libraries') - the DOM var is the authored name of a DIFFERENT variable - and blocks even when the
hexes match; align the code with the authored var (or fix the mapping in Figma). A
`bound-unresolved` row cannot establish the Figma variable's identity or effective mode, so equal
raw hexes cannot confirm the token.

The response also carries a `verification` receipt - a machine gate with `complete: true|false`
and an actionable `blocking` list - plus per-pair `source` hints (CSS-module file candidates) and
a `fix_plan` (grouped edits derived from fail rows). See the
[Design QA tutorial](../design-qa-tutorial.md) for how to read them.

Token wiring is checked against the authored `codeSyntax.WEB` mappings when they exist - the
file's own variables and, for cross-library bindings, the synced libraries' (scoped to the
libraries the compared subtrees actually reference; ambiguous names and alias tiers across the
library boundary never gate):
a DOM custom property that exactly matches the bound variable's authored name (and no other
variable mints that name) passes outright, and one that is the authored name of a DIFFERENT,
non-alias-related variable becomes `semantic-diverged` - a matched-value exception that blocks
even when the two hexes match, because the wiring itself was measured against the DS's own mapping
and diverged. Everything without such evidence keeps the value-based rule above. This evidence
lives in the variables payload, so it is only as available as the fetch that carries it.

Colors are enriched from the file's variables, and that fetch is the slowest thing this tool does on
a large file. When it fails or times out, the run degrades honestly - the library graph and snapshot
fallbacks (where this server has them) may still resolve some token rows; rows they cannot resolve
read as unresolved, and a `confirm_token` blocker appears for every `bound-unresolved` row and every row whose two
values did not already match byte-for-byte (an equal `mode-unconfirmed` or `semantic-confirm` pair
stays a visible `review` row without blocking) - and the codeSyntax evidence above dies with the
same fetch - and says so in two places a caller sees: a
`degraded_stages: [{ stage, reason, ms, detail }]` key, and one `ℹ️` line in `report_markdown`. The
unresolved-token blockers among them (no token name in the detail) name the escalation road when
the failure class allows one - run `get_variables {timeout_ms: 120000}` on the file (the largest
budget the tool allows), then re-run the compare; the detail also names the ceiling (a
failed 120s call is itself cached for ~10 minutes). A larger budget only retries the local
variables index; it does not guarantee that index, and it does not supply ancestor mode evidence. `ms`
is the point. Measured on this transport, that one endpoint took 90 seconds of a 93-second call, and
without it the caller has a two-minute silence and no way to tell a slow call from a hung one.

A bound color's effective mode can also be pinned on an ancestor of the paired node (its frame,
section or page). The tool reads those ancestors from version-pinned targeted projections of the
paired nodes - 4, then 8, then 16 levels from the document root, one request per depth for the
whole batch; with `frame_node_id`, a same-version depth-2 document that proves the frame's own path
is used first. An ancestor chain counts only when it is a single unambiguous
`DOCUMENT -> page -> ... -> node` path of the same file version as the pair. When it cannot be
proven, `degraded_stages` carries `{ stage: "ancestor_discovery", reason, affected_pairs:
[{ pair_index, node_id, label?, selector? }] }` plus one `ℹ️` line in `report_markdown`: the
mode-dependent token rows of those pairs stay unconfirmed, while geometry and frame coverage are
unaffected. `reason` is one of `missing_version`, `version_mismatch`, `missing_target`,
`ambiguous_target`, `malformed_chain`, `invalid_projection`, `scan_cap`, `depth_cap` (the node is
deeper than 16 levels), `byte_budget`, `time_budget` or `error`. Retrying `get_variables` does not
change this stage.

Every color verdict consumes only `effectiveHex`. `defaultHex` is diagnostic evidence and never
feeds a `pass`, `fail`, or measured Figma value. When a bound token has `effectiveHex:null` (or an
`effectiveModeSource` of `"unverifiable"`), the row is `review` with
`tokenReason:"mode-unconfirmed"` even when `defaultHex` happens to equal the DOM color. Confirm the
node's effective mode; do not promote the diagnostic default to an on-screen value.

The example below submits one pair out of the frame's three children and measures a font-weight
mismatch, so its receipt reports `complete: false`. `blocking` names the uncovered regions;
`fix_plan` names the font-weight edit. The proven direct TEXT leaf keeps its visible `children`
skip with `coverageSkipped: true`: inter-element geometry is inapplicable, not an unresolved
coverage hole. Containers and uncertain text structure still follow the normal coverage gate.

**Parameters**

| Parameter | Type | Description |
| --- | --- | --- |
| `file` | string, **required** | Figma file URL or raw key |
| `pairs` | array, **required** | `node_id` <-> DOM snapshot pairs - up to 20 per call, all fetched in ONE REST call. Each item: `{ node_id, dom?, dom_ref?, label?, expected_component? }` - pass `dom` (extractor snapshot object) or `dom_ref` (uploaded-snapshot reference from HTTP or stdio's loopback sidecar; degraded stdio uses inline `dom`). |
| `frame_node_id` | string | The breakpoint frame you resized the viewport to - enables the viewport guard |
| `exclude_regions` | string[] | Frame regions to EXCLUDE from the coverage demand - up to 50 ids per call (chrome outside your task: page footer, global tabs). An excluded region stops being demanded as uncovered, the receipt lists it under `frame_coverage.excluded` and the report prints "excluded by the caller", and any measurement from a pair you submitted inside it still counts - exclusion can never hide a measured fail. What is NOT demanded is the excluded container's own derived between-children audit: excluding a container renounces its internal spacing question along with the rest of its scope. Ids that match no coverage region come back loud in `excluded_not_found`. Meaningful only together with `frame_node_id`. Exclude ONLY what is outside YOUR task. |
| `expected_overlay_width` | number | The actual rendered width of a fixed-width overlay (drawer/modal) whose DOM box does not scale with the viewport. Decouples `size.w` and the viewport guard from `frame_node_id`, adds a dedicated `overlay_width` row, and - when `frame_node_id` is ALSO given - a preflight check that the chosen breakpoint frame actually matches this width. |
| `tolerance_px` | number 0–10 | A delta below this is a pass (px metrics); omitted -> 1 (token-aware/layout) or 0 (strict); an explicit >0 is rejected under strict |
| `match_profile` | `"strict"` \| `"layout"` \| `"token-aware"` | Named strictness/scope preset (omitted -> `token-aware`). `strict` = tolerance 0 (exact equality after 0.05px rounding). `token-aware` = default behaviour, `tolerance_px` default 1. `layout` = only visual-geometry axes are measured (typography/colors/styles/component out of scope). |
| `max_depth` | integer 1–8 (default 4) | Capture depth for BOTH sides (Figma projection + expected DOM snapshot depth). Drill into a `childrenTruncated` branch by re-fetching/re-extracting it deeper (e.g. `max_depth:6`) - pass the SAME `max_depth` used for the `get_layout_spec` extractor call that produced these dom snapshots, or the Figma side stays shallow while the DOM side is deep (or vice versa). |
| `figma_token` | string | Override Figma PAT |

**Example**

```json
{
  "file": "https://www.figma.com/design/AbCdEf012345/Product-Page",
  "frame_node_id": "12:340",
  "pairs": [
    {
      "node_id": "12:341",
      "dom": {
        "schema": 7,
        "selector": ".card__title",
        "innerWidth": 320,
        "rect": { "x": 16, "y": 16, "w": 288, "h": 24 },
        "borders": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
        "paddings": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
        "scroll": { "top": 0, "left": 0 },
        "styles": { "fontFamily": "Inter", "fontWeight": 400, "fontSize": 16 },
        "componentHints": { "tag": "h3", "classList": ["ProductCard_title__a1b2c3"], "data": {} },
        "children": [ { "kind": "text", "rect": { "x": 16, "y": 16, "w": 288, "h": 24 }, "text": "Product card" } ]
      },
      "label": "title"
    }
  ],
  "match_profile": "token-aware"
}
```

Two fields of that snapshot decide what comes back. `innerWidth` is the window width you captured
at: it must come within `max(24, 5% of the frame width)` of the `frame_node_id` frame's width (320
here, so 296 through 344), or the viewport guard turns every geometry row `unchecked` and adds a
`fix_viewport` blocking item. `componentHints.classList` is what
the code address is parsed from — a CSS-modules class gives you the `source` and `fix_plan[].target`
below; without one there is no `source` key at all, `target` is `null`, and the plan can only say
"address not resolved".

Response (abridged — see the [tutorial](../design-qa-tutorial.md) for a full annotated example):

```jsonc
{
  "file": "AbCdEf012345",
  "tolerance_px": 1,
  "frame": { "node_id": "12:340", "width": 320 },
  "pairs": [
    {
      "node_id": "12:341",
      "label": "title",
      "selector": ".card__title",
      "rows": [
        { "prop": "viewport", "figma": 320, "dom": 320, "status": "pass" },
        { "prop": "size.w", "figma": 288, "dom": 288, "status": "pass" },
        { "prop": "size.h", "figma": 24, "dom": 24, "status": "pass" },
        { "prop": "children", "status": "skip", "coverageSkipped": true,
          "note": "node without auto-layout — inter-element metrics are not computed" },
        { "prop": "font-size", "figma": 16, "dom": 16, "status": "pass" },
        { "prop": "font-weight", "figma": 600, "dom": 400, "status": "fail", "srcChannel": { "kind": "root", "editKind": "property" } },
        { "prop": "font-family", "figma": "inter", "dom": "inter", "status": "pass" }
      ],
      "summary": { "pass": 5, "fail": 1, "warn": 0, "skip": 1, "info": 0, "demoted": 0, "unchecked": 0, "review": 0 },
      "coverage": { "measured": ["font-family", "font-size", "font-weight", "size", "viewport"], "skipped": [] },
      "source": { "root": { "module": "ProductCard", "local": "title", "raw": "ProductCard_title__a1b2c3" } },
      "fix_plan": [
        { "target": { "module": "ProductCard", "local": "title", "raw": "ProductCard_title__a1b2c3" },
          "channel": "root",
          "edits": [{ "prop": "font-weight", "kind": "property", "expected": 600, "actual": 400 }] }
      ]
    }
  ],
  "summary": { "pass": 5, "fail": 1, "warn": 0, "skip": 1, "info": 0, "demoted": 0, "unchecked": 0, "review": 0 },
  "verification": {
    "complete": false,
    "scope": "frame",
    "pairs": { "checked": 1, "clean": 0 },
    "match_profile": "token-aware",
    "frame_coverage": { "worthy": 3, "covered": 1, "uncovered": ["12:344", "12:350"], "partial": [],
      "enumeration_truncated": false, "enumeration_depth": 4, "enumeration_source": "pair_fetch" },
    "blocking": [
      { "kind": "uncovered_region", "node_id": "12:344", "action": "add_pair",
        "detail": "frame region unpaired — the region's layout is not verified" }
      /* ... then the same for the "list" frame (12:350) */
    ]
  },
  /* successful pairs add a "hydration" receipt in get_layout_spec's shape; each also carries
     pair_index, the zero-based position in the submitted pairs array */
  "not_covered_by_tool": ["icon-glyph (shape/path geometry - verify visually or by screenshot crop)", "icon-font/mask-image icons (the color is visible but not compared)"],
  "report_markdown": "<verification report markdown, 1319 chars - elided>"
}
```

When the response budget cannot fit every pair even after bulk-pass condensation, whole pairs are
dropped from `pairs[]`: `omitted_pairs` counts them; `omitted_pair_ids` gives display labels that may
repeat; and the positionally aligned `omitted_pair_indices` gives zero-based indices into the exact
submitted `pairs` array. A `verification.notes` line counts omitted pairs carrying FAILing rows when
any do (a note with no FAIL clause means none were). A dropped fail keeps the report verdict at
"discrepancies found"; replay it with
`omitted_pair_indices.map(i => originalArgs.pairs[i])` in a smaller call to see its rows. Clean
omitted pairs were already processed and included in the aggregate verdict, so ordinary omission
alone does not make a green receipt red.

A different compact shape means the prefix-preserving clamp retained no complete pair detail:
`code:"response_budget"`, `pairs: []`, `omitted_pairs`, and every submitted position in
`omitted_pair_indices`. A later pair may still fit unchanged when replayed alone. The response
deliberately omits labels, selectors, ids, reports, notes, hydration and degradation details. Its
receipt is always incomplete with a fixed `response_budget` blocker: replay the listed positions in
smaller calls or re-capture smaller DOM roots. Do not infer clean omission from the absence of rows
or notes. Both comparators share these two contracts.

These comparator rules cover the configurable response budget. `get_layout_spec` and `get_view`
use the separate fixed 1 MiB UTF-8 contract documented in their sections. Neither contract is a
server-wide response-size guarantee.

---

### compare_dom_to_dom

Deterministic metric diff between TWO DOM states of one screen: reference (what geometry should
hold - e.g. the loaded page) vs candidate (what is checked - e.g. its skeleton). Same row
machinery as the Figma comparator - sizes, inter-child gaps, effective paddings, cross-axis
offsets, typography, colors - plus symmetric presence checks (a background or text present on
exactly one side is named, never silent) and a fill token-provenance drift row (var()-anchored on
one side, literal on the other = review). Makes ZERO Figma calls: no file and no `figma_token`
parameter.

The primary use is skeleton verification - the point of a skeleton is that content does not jump
on swap, and the reference for a skeleton is the loaded state of its own page. Capture both
states with the SAME extractor and the SAME selectors (freeze the skeleton by delaying its data
requests in DevTools if it swaps too fast), then submit them as one pair. The same engine serves
before/after edit checks, hover-vs-default, and breakpoint-vs-breakpoint - for the latter the
unequal capture widths become one loud viewport row instead of thirty confident deltas.

Both snapshots are DOM captures, so neither declares a flex direction: the layout axis is
INFERRED from the reference children's geometry. When the children do not progress in a single
clear direction (grids, overlays), the gap/offset rows are honestly skipped with a visible
`children` note - sizes and styles are still compared, and the receipt stays `complete: false`
with a `resolve_skip` item: inter-child geometry the tool cannot measure must be verified
visually, deliberately (the gate does not pretend it was) - and the per-child `child-size` rows
are skipped along with it, so a grid whose cards all shrank in place is held by that gate, not
by numbers. When the axis IS inferred, each index-paired child gets its own
`child-size.w/h` rows: gaps and cross-offsets are blind to a child whose extent changed in place,
and skeleton placeholders are exactly boxes with the right position and the wrong extent. A count
mismatch between the two states salvages by text anchors when they exist; textless skeletons fall
back to a geometry-rank zip that says `LOW confidence` out loud in the `structure_mismatch` note.

Presence asymmetries gate the verdict: a background, border or text that the CANDIDATE declares
and the REFERENCE does not is a `review` row (the receipt stays incomplete until confirmed). The
notes carry one deliberate caveat: the extractor emits nothing for a color it cannot reduce to
hex (oklch()/color()), so "declares none" and "paints in an unreadable color space" arrive
identically - the row says so instead of claiming the stronger reading. An axis neither side can
prove (a partial/non-uniform/unreadable reference border, a non-hex reference background) is an
`unchecked` row that keeps the receipt incomplete with a `resolve_skip` item - "was not compared"
never coexists with a green done-gate. The reverse text
direction - the reference has text where the candidate has none - is an `info` row, because for
the primary skeleton use case that is the expected shape; a content-state check must read it
deliberately. Per-child PAINT (a child's own background/radius/shadow) is not compared in either
mode - `not_covered_by_tool` names it; compare such a child as its own pair.

There are no Figma node ids anywhere: the pair's REQUIRED `label` is the identity every row,
blocking item and report line uses. The receipt aggregates ALL pairs - three defects in three
pairs are ONE `complete: false`, and `verification.complete` is the done-gate exactly as in the
Figma comparator: never claim the states match while it is false or `blocking[]` is non-empty.

A stale capture on EITHER side trips its own named gate (`snapshot_schema` naming REFERENCE or
CANDIDATE). A reference captured under a CSS transform, scrolled, or with a degenerate rect is
REFUSED as a baseline: no numeric rows are produced and the pair blocks the receipt with a
re-capture action (numbers over a broken baseline are worse than no numbers). Unloaded reference
fonts are an advisory `info` row - geometry still compares.

**Parameters**

| Parameter | Type | Description |
| --- | --- | --- |
| `pairs` | array, **required** | reference/candidate snapshot pairs - up to 10 per call. Each item: `{ label, reference: { dom? \| dom_ref? }, candidate: { dom? \| dom_ref? } }` - `label` is required (it IS the pair's identity), each side passes exactly one of `dom` (extractor snapshot object) or `dom_ref` (uploaded-snapshot reference, same store and TTLs as `compare_node_to_dom`; HTTP and healthy stdio sidecar support refs, degraded stdio uses inline `dom`). |
| `tolerance_px` | number 0-10 | A delta below this is a pass (px metrics); omitted -> 1 |
| `max_depth` | integer 1-8 (default 4) | The `max_depth` BOTH captures were made with. This tool captures nothing itself - the value bounds the nested-text descent and the drill advice in the receipt, so pass the SAME `max_depth` the extractor ran with for both states. |

**Example**

```json
{
  "pairs": [
    {
      "label": "product-shelf",
      "reference": { "dom_ref": { "ref": "snap_9f2c", "selector": ".shelf" } },
      "candidate": { "dom_ref": { "ref": "snap_a41d", "selector": ".shelf" } }
    }
  ],
  "tolerance_px": 1
}
```

Response (abridged):

```jsonc
{
  "tolerance_px": 1,
  "pairs": [
    {
      "node_id": "product-shelf",       // the label IS the identity - no Figma ids exist here
      "label": "product-shelf",
      "selector": ".shelf",
      "rows": [
        { "prop": "size.w", "figma": 734, "dom": 734, "status": "pass" },
        // the `figma` field carries the REFERENCE value, `dom` the CANDIDATE (serialized field
        // names are a wire contract shared with compare_node_to_dom; the report prose says
        // reference/candidate)
        { "prop": "padding-top", "figma": 341, "dom": 281, "delta": 60, "status": "fail" },
        { "prop": "fill-token-drift", "figma": "var(--bg)", "dom": "literal", "status": "review",
          "note": "the background tokenization changed between states - ..." }
      ],
      "summary": { "pass": 9, "fail": 1, "review": 1 /* ... */ }
    }
  ],
  "verification": {
    "scope": "pairs",
    "complete": false,                  // the aggregate done-gate across ALL submitted pairs
    "blocking": [ /* names the failing pair by its label */ ]
  },
  "report_markdown": "Verified reference vs candidate (tolerance 1px): ..."
}
```

### find_breakpoint_variant

Resolve which breakpoint variant frame matches your rendered width. Works from a bare text query
(no node_id required - avoids a whole-file `find_nodes` on files with many near-duplicate variant
frames). Rank is by CONTENT frame width, not the variant frame's own width (a variant named
"desktop" (w1280) whose inner drawer content is w420 matches `render_width` 420). The walk
enumerates top-level containers and searches each to a bounded depth under a time budget; the
response always carries a coverage ledger (searched/total/skipped, plus `depth_cut` for
containers deeper than the walk) - an empty variants list claims absence ONLY over the searched
slice. Pass `parent_node_id` (a section or page) to scope the walk, or to drill one container
named in `coverage.skipped`. Each variant (and its content candidates) may carry
`placeholders`: the number of visible placeholder (skeleton) layers found in that node's
fetched slice, the node itself included - a lower bound over that slice, never a proof of a
loaded frame; `match.placeholders` and a leading note surface it when the width race lands on
one; `match.variant_placeholders` marks a clean matched candidate inside a placeholder-bearing
FRAME variant.

**Parameters**

| Parameter | Type | Description |
| --- | --- | --- |
| `file` | string, **required** | Figma file URL or raw key |
| `query` | string, **required** | Substring to match against a breakpoint-variant frame's own name OR its nearest section/page (container) name, case-insensitive. |
| `render_width` | number, **required** | The width you rendered the DOM at - variants are ranked by how close a CONTENT frame's width is to this. |
| `parent_node_id` | string | Scope the walk to this node's subtree (its direct children become the searched containers). Use on huge files to narrow the walk or to drill one container from `coverage.skipped` (its entries carry the `node_id` to pass). One scoped fetch, one level deeper than the per-container walk. |
| `figma_token` | string | Override Figma PAT |

**Example**

```json
{
  "file": "https://www.figma.com/design/AbCdEf012345/Product-Page",
  "query": "product card",
  "render_width": 320
}
```

Response (abridged):

```jsonc
{
  "query": "product card",
  "render_width": 320,
  "tolerance": 24,
  "variants": [
    { "node_id": "12:300", "name": "Desktop", "container": "Product card", "frame_w": 1280,
      "content": [
        { "node_id": "12:340", "name": "Product card", "w": 320, "isBestMatch": true }
        /* ... then the "list" frame (12:350), w 288 */
      ] }
    /* ... then the "Mobile" variant (12:320), frame_w 375 */
  ],
  "match": { "node_id": "12:340", "w": 320, "variant_node_id": "12:300" },
  // the coverage ledger is on EVERY answer: an empty variants list claims absence only when
  // searched === total and no depth_cut remains; skipped entries carry the node_id to pass
  // as parent_node_id
  "coverage": { "searched": 1, "total": 1, "skipped": [], "skippedTotal": 0 }
}
```

---

### get_view

Single-root navigation over a held frame: one `node_id`, five pure lenses
(skeleton/branch/coverage/typography/spacing) sliced from one deep-fetch, zero re-fetch across
views/depths.

A view is one atomic response under the same fixed 1 MiB (`1_048_576` UTF-8-byte) ceiling as
`get_layout_spec`, measured against the exact delivered `content[0].text`. If the complete view or
its fixed envelope cannot fit, the tool returns the bounded static `isError:true`
`response_too_large` result with `action:"narrow_request"`; it never emits a successful oversized
view. For `first_item_oversize`, lower `max_depth` or request a narrower `node_id` and retry. For
`envelope_oversize`, fixed response metadata — including `file`, `node_id`, `effective_max_depth`,
and `hydration` — cannot fit even without the view payload. Retry with lower `max_depth` first
because the depth-dependent hydration receipt may shrink; then verify or correct `file` and
`node_id`. If the depth-1 envelope with correct identifiers still fails, this request cannot be
represented under the fixed limit.

**Parameters**

| Parameter | Type | Description |
| --- | --- | --- |
| `file` | string, **required** | Figma file URL or raw key |
| `node_id` | string, **required** | Single node to view (globally unique). `get_layout_spec` keeps the `node_ids[]` batch for pairs. |
| `view` | enum, **required** | `skeleton` (default depth 6): collapsed structural map (single-child wrappers collapsed, repeated siblings summarized). `branch` (default depth 4): the compare-compatible layout spec. `coverage` (default depth 6): per-container which children will yield gap rows. `typography` (default depth 8): flat TEXT leaves (single-root -> reaches deep DS text). `spacing` (default depth 6): gaps/paddings per container. |
| `max_depth` | integer 1–8 | Projection depth (per-view default 4-8). |
| `figma_token` | string | Override Figma PAT |

**Example**

```json
{
  "file": "https://www.figma.com/design/AbCdEf012345/Product-Page",
  "node_id": "12:340",
  "view": "skeleton"
}
```

Response (abridged):

```jsonc
{
  "file": "AbCdEf012345",
  "view": "skeleton",
  "effective_max_depth": 6,
  "node_id": "12:340",
  "skeleton": {
    "node_id": "12:340", "type": "FRAME", "name": "Product card", "child_count": 3, "axis": "col",
    "children": [
      { "node_id": "12:341", "type": "TEXT", "name": "title", "child_count": 0 },
      { "node_id": "12:344", "type": "TEXT", "name": "price", "child_count": 0 },
      { "node_id": "12:350", "type": "FRAME", "name": "list", "child_count": 8, "axis": "col",
        "children": [
          { "node_id": "12:351", "type": "INSTANCE", "name": "item", "child_count": 0,
            "repeated": { "count": 8, "of": "item", "signature": "INSTANCE|item|" } }
        ] }
    ]
  },
  "hydration": { "node_id": "12:340", "held_depth": 7, "hydrated": true, "drill_free_upto": 6,
    "cause_breakdown": { "depth": 0, "breadth": 0, "budget": 0 } }
}
```
