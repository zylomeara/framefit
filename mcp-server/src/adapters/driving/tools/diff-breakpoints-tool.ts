import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolDeps } from './get-comments-tool.js';
import { runTool, textResult } from './shared-error-handler.js';
import { parseFileKey } from '../../../domain/parse-file-key.js';
import {
  normalizeCompoundNodeId, normalizeScopedResponseRoot, COMPOUND_NODE_ID_RE,
  isCompoundInstanceId, compoundOuterInstanceId, findNodesResponseEntry, findCompoundDescendant,
} from '../../../domain/node-id.js';
import { diffBreakpoints, type BreakpointFrameInput, type BreakpointNodeDelta } from '../../../domain/breakpoint-diff.js';
import { buildSetNames } from './component-set-names.js';
import { buildVariableIndex, type VariableIndex } from '../../../domain/variables.js';
import { collectSubtreeChains, hasBoundPaintColor, buildExactModeEvidence, buildGraphModeEvidence, modeIds } from '../../../domain/mode-resolve.js';
import { makeColorTokenResolver, prefetchSnapshotHits, VARIABLES_FETCH_CAP_MS } from './color-token-resolver.js';
import { FigmaApiError } from '../../../ports/errors.js';
import type { RawSceneNode } from '../../../domain/figma-raw.js';
import { clampToBudget, responseTooLargeResult } from './response-budget.js';
import { serializeForDelivery } from './serialize.js';

const InputSchema = {
  file: z.string().min(1).describe('Figma file URL or raw key'),
  node_ids: z.array(z.string().regex(COMPOUND_NODE_ID_RE, 'expected "1:42", "1-42", or a nested-instance id like "I12:340;56:7890"')).min(2).max(4)
    .describe('Breakpoint frame node ids to compare (e.g. desktop/laptop/tablet/mobile), 2 to 4 per call. Fetched in one batch.'),
  depth: z.number().int().min(1).max(8).default(5)
    .describe('Subtree depth fetched and compared per breakpoint frame (default 5, max 8).'),
  include_variables: z.boolean().default(false)
    .describe('Resolve bound color variables to include token deltas across breakpoints (default false - skips the variables stage for fast layout/typography diffing).'),
  figma_token: z.string().min(1).optional().describe('Override Figma PAT'),
};

export function registerDiffBreakpointsTool(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    'diff_breakpoints',
    {
      description: 'Compare 2 to 4 breakpoint frames (e.g. desktop/laptop/tablet/mobile) in one batch and return ONLY compact deltas between breakpoints: auto-layout axis (row -> col), padding, gap, alignment, size (width/minW/maxW), typography (fontSize/lineHeightPx/fontWeight/textAlign), component/variant swaps, and visibility changes. Matches corresponding nodes across frames by name, structure, component identity, and text, and includes canonical figma_url links on every changed node. Defaults to include_variables:false so callers skip the Figma variables stage unless token deltas are needed.',
      inputSchema: InputSchema,
      annotations: { readOnlyHint: true },
    },
    async (args) =>
      runTool('diff_breakpoints', deps.logger, args.figma_token ?? deps.defaultToken, async (token) => {
        const parsed = parseFileKey(args.file);
        if (!parsed.ok) throw new Error(parsed.error);
        const ids = args.node_ids.map(normalizeCompoundNodeId);
        const reqDepth = args.depth ?? 5;
        const includeVariables = args.include_variables === true;
        const api = deps.buildApi(token);

        const frameRes = await api.getFrameRaw(parsed.value, ids, reqDepth);
        const res = frameRes.raw;
        const effDepth = frameRes.effectiveMaxDepth;

        type NodesEntry = NonNullable<(typeof res.nodes)[string]>;
        const resolvedEntries: Array<{ id: string; entry?: NodesEntry; root?: RawSceneNode }> = ids.map((id) => {
          const found = findNodesResponseEntry(res.nodes, id);
          const root = normalizeScopedResponseRoot(found?.document, id);
          return { id, entry: found ?? undefined, root };
        });

        // Deterministic compound-instance fallback when a compound id misses directly.
        const missingCompound = resolvedEntries
          .map((r, i) => ({ r, i }))
          .filter(({ r }) => !r.root && isCompoundInstanceId(r.id));
        if (missingCompound.length > 0) {
          const outerIds = [...new Set(
            missingCompound
              .map(({ r }) => compoundOuterInstanceId(r.id))
              .filter((id): id is string => id !== undefined),
          )];
          if (outerIds.length > 0) {
            try {
              const fallbackRes = await api.getFrameRaw(parsed.value, outerIds, Math.min(8, reqDepth + 4));
              for (const { r, i } of missingCompound) {
                const outerId = compoundOuterInstanceId(r.id)!;
                const parentEntry = findNodesResponseEntry(fallbackRes.raw.nodes, outerId);
                if (!parentEntry?.document) continue;
                const hit = findCompoundDescendant(parentEntry.document, r.id);
                if (!hit) continue;
                const normalized = normalizeScopedResponseRoot(hit.node, r.id);
                if (normalized) {
                  resolvedEntries[i] = { id: r.id, entry: { ...parentEntry, document: normalized }, root: normalized };
                }
              }
            } catch (err) {
              if (err instanceof FigmaApiError && err.kind === 'rate_limited') throw err;
              deps.logger.info({ err: (err as Error).message }, 'diff_breakpoints.compound_parent_fallback_unavailable');
            }
          }
        }

        const missingIds = resolvedEntries.filter((r) => !r.root).map((r) => r.id);
        const valid = resolvedEntries.filter((r): r is { id: string; entry: NodesEntry; root: RawSceneNode } => !!r.entry && !!r.root);
        if (valid.length < 2) {
          throw new Error(
            `diff_breakpoints requires at least 2 resolved frames (got ${valid.length}; missing: ${missingIds.join(', ')})`,
          );
        }

        const frames: BreakpointFrameInput[] = await Promise.all(valid.map(async ({ id, entry, root }) => {
          const setNames = await buildSetNames(api, entry, deps.logger);
          const box = root.absoluteBoundingBox;
          return {
            id,
            name: root.name,
            ...(box ? { width: box.width, height: box.height } : {}),
            document: root,
            components: entry.components,
            setNames,
          };
        }));

        const degradedStages: Array<{ stage: 'variables'; reason: 'error'; ms: number; detail: string }> = [];
        let resolveColorToken: ((bpIndex: number, node: RawSceneNode, key: 'fills' | 'strokes') => ReturnType<ReturnType<typeof makeColorTokenResolver>>) | undefined;
        if (includeVariables && frames.some((f) => hasBoundPaintColor(f.document))) {
          let variableIndex: VariableIndex | undefined;
          let snapHits: Map<string, { value: unknown; name?: string }> | undefined;
          await deps.variableGraph?.ensureReady?.();
          const varsStart = Date.now();
          try {
            variableIndex = buildVariableIndex(await deps.buildApi(token, VARIABLES_FETCH_CAP_MS).getVariablesLocal(parsed.value));
          } catch (err) {
            if (err instanceof FigmaApiError && err.kind === 'rate_limited') throw err;
            deps.logger.info({ err: (err as Error).message }, 'diff_breakpoints.variables_unavailable');
            degradedStages.push({ stage: 'variables', reason: 'error', ms: Date.now() - varsStart, detail: (err as Error).message });
          }
          try {
            snapHits = await prefetchSnapshotHits(deps, variableIndex, frames.map((f) => f.document));
          } catch (err) {
            if (err instanceof FigmaApiError && err.kind === 'rate_limited') throw err;
            deps.logger.info({ err: (err as Error).message }, 'diff_breakpoints.snapshot_prefetch_unavailable');
          }
          const perFrameResolvers = frames.map((f) => {
            const chains = collectSubtreeChains(f.document);
            const chainFor = (n: RawSceneNode): RawSceneNode[] => chains.get(n.id) ?? [n];
            return makeColorTokenResolver({
              variableIndex,
              snapHits,
              variableGraph: deps.variableGraph,
              stackFor: (n: RawSceneNode) => modeIds(buildExactModeEvidence(chainFor(n), n.id)),
              graphStackFor: (n: RawSceneNode) => modeIds(buildGraphModeEvidence(chainFor(n), n.id)),
              exactEvidenceFor: (n: RawSceneNode) => buildExactModeEvidence(chainFor(n), n.id),
              graphEvidenceFor: (n: RawSceneNode) => buildGraphModeEvidence(chainFor(n), n.id),
              coverageComplete: false,
              omitAllModes: true,
            });
          });
          resolveColorToken = (bpIndex, node, key) => perFrameResolvers[bpIndex]?.(node, key);
        }

        const diff = diffBreakpoints(frames, {
          fileKey: parsed.value,
          maxDepth: effDepth,
          ...(resolveColorToken ? { resolveColorToken } : {}),
        });

        const budget = deps.maxResultChars ?? 40000;
        const serialize = (kept: BreakpointNodeDelta[]): string => {
          const omitted = diff.deltas.length - kept.length;
          return serializeForDelivery({
            file: parsed.value,
            depth: effDepth,
            breakpoints: diff.breakpoints,
            ...(missingIds.length ? { missing_node_ids: missingIds } : {}),
            summary: diff.summary,
            deltas: kept,
            ...(diff.truncation_note ? { truncation_note: diff.truncation_note } : {}),
            ...(degradedStages.length ? { degraded_stages: degradedStages } : {}),
            ...(omitted > 0 ? {
              result_truncated: true,
              omitted_deltas: omitted,
              result_truncated_note: `result exceeded the response budget (${omitted} delta(s) omitted) - lower depth or pass narrower container node_ids`,
            } : {}),
          });
        };

        const result = clampToBudget(diff.deltas, budget, serialize);
        if (result.kind === 'first_item_oversize' || result.kind === 'envelope_oversize') {
          return responseTooLargeResult(result.kind);
        }
        return textResult(result.serialized);
      }, deps.noTokenHint),
  );
}
