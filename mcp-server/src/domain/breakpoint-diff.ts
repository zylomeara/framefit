// Pure responsive breakpoint diff engine. Matches corresponding nodes across 2-4 Figma
// breakpoint frames (by name, structure, component identity, and text content) and emits
// ONLY compact deltas: auto-layout, size/constraints, typography, component/variant, and
// visibility changes, with canonical figma_url links on every changed node.
import type { RawSceneNode, ComponentRefMeta } from './figma-raw.js';
import type { ResolvedColorToken } from './layout-spec/types.js';
import { buildFigmaUrl } from './node-id.js';

export interface BreakpointFrameInput {
  id: string;
  name: string;
  width?: number;
  height?: number;
  document: RawSceneNode;
  components?: Record<string, ComponentRefMeta>;
  setNames?: Map<string, string>;
}

export interface BreakpointMeta {
  key: string;
  node_id: string;
  name: string;
  width?: number;
  height?: number;
  figma_url: string;
}

export interface BreakpointNodeDelta {
  path: string;
  name: string;
  type: string;
  node_ids: Record<string, string>;
  figma_url: string;
  figma_urls?: Record<string, string>;
  changes: Record<string, Record<string, unknown>>;
}

export interface BreakpointDiffSummary {
  matched_nodes: number;
  unchanged_nodes: number;
  changed_nodes: number;
  visibility_changes: number;
  truncated_nodes: number;
}

export interface BreakpointDiffResult {
  breakpoints: BreakpointMeta[];
  summary: BreakpointDiffSummary;
  deltas: BreakpointNodeDelta[];
  truncation_note?: string;
}

export interface BreakpointDiffOptions {
  fileKey: string;
  maxDepth: number;
  resolveColorToken?: (bpIndex: number, node: RawSceneNode, key: 'fills' | 'strokes') => ResolvedColorToken | undefined;
}

interface ComponentDescriptor {
  set?: string;
  name?: string;
  id: string;
  props?: Record<string, unknown>;
}

interface NodeProps {
  visible: boolean;
  type: string;
  axis: 'row' | 'col' | 'none';
  padding: string | null;
  gap: number | null;
  primaryAlign: string | null;
  counterAlign: string | null;
  width?: number;
  minW: number | null;
  maxW: number | null;
  sizingH: string | null;
  fontSize?: number;
  lineHeightPx?: number;
  fontWeight?: number;
  textAlign?: string;
  fontFamily?: string;
  letterSpacing?: number;
  component: ComponentDescriptor | null;
  fillToken?: string;
}

const BREAKPOINT_STOP_WORDS = new Set([
  'desktop', 'laptop', 'tablet', 'mobile', 'phone', 'web', 'touch',
  'xs', 'sm', 'md', 'lg', 'xl', 'xxl', '2xl', 'small', 'medium', 'large',
  'wide', 'narrow', 'compact', 'expanded',
]);

const BREAKPOINT_WIDTH_TOKEN_RE = /^(?:\d{3,4}(?:px)?|w\d{3,4})$/;

const MATCH_THRESHOLD = 50;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function tokenizeName(name: string): string[] {
  return normName(name)
    .split(/[\s/_.:,()-]+/)
    .filter((t) => t.length >= 2 && !BREAKPOINT_STOP_WORDS.has(t) && !BREAKPOINT_WIDTH_TOKEN_RE.test(t));
}

function stripBreakpointName(name: string): string {
  return tokenizeName(name).join(' ');
}

function normText(node: RawSceneNode): string | undefined {
  if (node.type !== 'TEXT' || typeof node.characters !== 'string') return undefined;
  const trimmed = node.characters.trim().replace(/\s+/g, ' ');
  return trimmed.length > 0 ? trimmed.toLowerCase() : undefined;
}

function componentSetKey(node: RawSceneNode, frame: BreakpointFrameInput): string | undefined {
  if (!node.componentId) return undefined;
  const ref = frame.components?.[node.componentId];
  if (!ref?.componentSetId) return undefined;
  return frame.setNames?.get(ref.componentSetId) ?? ref.componentSetId;
}

function extractComponent(node: RawSceneNode, frame: BreakpointFrameInput): ComponentDescriptor | null {
  if (!node.componentId) return null;
  const ref = frame.components?.[node.componentId];
  const setName = ref?.componentSetId ? frame.setNames?.get(ref.componentSetId) : undefined;
  const props: Record<string, unknown> = {};
  for (const [rawKey, entry] of Object.entries(node.componentProperties ?? {})) {
    // Keep structural/variant/boolean/swap properties; omit free-text copy overrides so identical
    // variants with localized/placeholder text do not emit spurious component diffs.
    if (entry.type === 'TEXT') continue;
    const cleanKey = rawKey.replace(/#[0-9:]*/g, '');
    props[cleanKey] = entry.value;
  }
  const sortedKeys = Object.keys(props).sort();
  const sortedProps = sortedKeys.length
    ? Object.fromEntries(sortedKeys.map((k) => [k, props[k]]))
    : undefined;
  return {
    ...(setName ? { set: setName } : {}),
    ...(ref?.name ? { name: ref.name } : {}),
    id: node.componentId,
    ...(sortedProps ? { props: sortedProps } : {}),
  };
}

function extractProps(
  node: RawSceneNode,
  frame: BreakpointFrameInput,
  bpIndex: number,
  opts: BreakpointDiffOptions,
): NodeProps {
  const axis: 'row' | 'col' | 'none' =
    node.layoutMode === 'HORIZONTAL' ? 'row'
    : node.layoutMode === 'VERTICAL' ? 'col'
    : 'none';
  const hasPadding =
    node.paddingTop !== undefined || node.paddingRight !== undefined
    || node.paddingBottom !== undefined || node.paddingLeft !== undefined;
  const padding = axis !== 'none' || hasPadding
    ? `${node.paddingTop ?? 0} ${node.paddingRight ?? 0} ${node.paddingBottom ?? 0} ${node.paddingLeft ?? 0}`
    : null;
  const gap = axis !== 'none' ? (node.itemSpacing ?? 0) : null;
  const primaryAlign = axis !== 'none' ? (node.primaryAxisAlignItems ?? 'MIN') : null;
  const counterAlign = axis !== 'none' ? (node.counterAxisAlignItems ?? 'MIN') : null;

  const box = node.absoluteBoundingBox;
  const width = box ? round1(box.width) : undefined;
  const minW = node.minWidth != null ? round1(node.minWidth) : null;
  const maxW = node.maxWidth != null ? round1(node.maxWidth) : null;
  const sizingH = node.layoutSizingHorizontal ?? null;

  const style = node.type === 'TEXT' ? node.style : undefined;
  const fillToken = opts.resolveColorToken?.(bpIndex, node, 'fills')?.token;

  return {
    visible: node.visible !== false,
    type: node.type,
    axis,
    padding,
    gap,
    primaryAlign,
    counterAlign,
    width,
    minW,
    maxW,
    sizingH,
    ...(style?.fontSize !== undefined ? { fontSize: style.fontSize } : {}),
    ...(style?.lineHeightPx !== undefined ? { lineHeightPx: round1(style.lineHeightPx) } : {}),
    ...(style?.fontWeight !== undefined ? { fontWeight: style.fontWeight } : {}),
    ...(style?.textAlignHorizontal !== undefined ? { textAlign: style.textAlignHorizontal } : {}),
    ...(style?.fontFamily !== undefined ? { fontFamily: style.fontFamily } : {}),
    ...(style?.letterSpacing !== undefined ? { letterSpacing: round2(style.letterSpacing) } : {}),
    component: extractComponent(node, frame),
    ...(fillToken !== undefined ? { fillToken } : {}),
  };
}

function jaccard(a: Iterable<string>, b: Iterable<string>): number {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function scorePair(
  a: RawSceneNode,
  b: RawSceneNode,
  aIdx: number,
  bIdx: number,
  aLen: number,
  bLen: number,
  aFrame: BreakpointFrameInput,
  bFrame: BreakpointFrameInput,
): number {
  let score = 0;
  const na = normName(a.name);
  const nb = normName(b.name);
  const sa = stripBreakpointName(a.name);
  const sb = stripBreakpointName(b.name);

  if (na.length > 0 && na === nb) {
    score += 60;
  } else if (sa.length > 0 && sa === sb) {
    score += 55;
  } else {
    const tokSim = jaccard(tokenizeName(a.name), tokenizeName(b.name));
    if (tokSim > 0) score += Math.round(30 * tokSim);
  }

  if (a.type === b.type) {
    score += 20;
    if (a.type === 'INSTANCE') score += 10;
  }

  const setA = componentSetKey(a, aFrame);
  const setB = componentSetKey(b, bFrame);
  if (a.componentId && a.componentId === b.componentId) {
    score += 30;
  } else if (setA && setB && setA === setB) {
    score += na === nb ? 25 : 55;
  }

  const ta = normText(a);
  const tb = normText(b);
  if (ta && tb && ta === tb) {
    score += 70;
  }

  const kidsA = (a.children ?? []).map((c) => stripBreakpointName(c.name)).filter(Boolean);
  const kidsB = (b.children ?? []).map((c) => stripBreakpointName(c.name)).filter(Boolean);
  if (kidsA.length > 0 && kidsB.length > 0) {
    score += Math.round(45 * jaccard(kidsA, kidsB));
  }

  const relA = aLen > 1 ? aIdx / (aLen - 1) : 0.5;
  const relB = bLen > 1 ? bIdx / (bLen - 1) : 0.5;
  score += Math.round(12 * (1 - Math.abs(relA - relB)));

  return score;
}

/** Deterministic greedy highest-score bipartite assignment between two child lists. */
function matchChildLists(
  anchorKids: RawSceneNode[],
  targetKids: RawSceneNode[],
  anchorFrame: BreakpointFrameInput,
  targetFrame: BreakpointFrameInput,
): Map<number, number> {
  const candidates: Array<{ a: number; b: number; score: number }> = [];
  for (let i = 0; i < anchorKids.length; i++) {
    for (let j = 0; j < targetKids.length; j++) {
      const score = scorePair(
        anchorKids[i], targetKids[j],
        i, j, anchorKids.length, targetKids.length,
        anchorFrame, targetFrame,
      );
      if (score >= MATCH_THRESHOLD) {
        candidates.push({ a: i, b: j, score });
      }
    }
  }
  candidates.sort((x, y) => y.score - x.score || x.a - y.a || x.b - y.b);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const mapping = new Map<number, number>();
  for (const c of candidates) {
    if (usedA.has(c.a) || usedB.has(c.b)) continue;
    usedA.add(c.a);
    usedB.add(c.b);
    mapping.set(c.a, c.b);
  }
  return mapping;
}

function buildBreakpointMeta(frames: BreakpointFrameInput[], fileKey: string): BreakpointMeta[] {
  const counts = new Map<string, number>();
  const baseKeys = frames.map((f) => {
    const rounded = f.width !== undefined ? Math.round(f.width) : undefined;
    const base = rounded !== undefined && !f.name.includes(String(rounded))
      ? `${f.name} (${rounded})`
      : f.name;
    counts.set(base, (counts.get(base) ?? 0) + 1);
    return base;
  });

  const seen = new Map<string, number>();
  return frames.map((f, i) => {
    const base = baseKeys[i];
    let key = base;
    if ((counts.get(base) ?? 0) > 1) {
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      key = `${base} #${n}`;
    }
    return {
      key,
      node_id: f.id,
      name: f.name,
      ...(f.width !== undefined ? { width: round1(f.width) } : {}),
      ...(f.height !== undefined ? { height: round1(f.height) } : {}),
      figma_url: buildFigmaUrl(fileKey, f.id),
    };
  });
}

function valuesDiffer<T>(
  entries: Array<{ key: string; value: T }>,
  equals: (a: T, b: T) => boolean = (a, b) => a === b,
): boolean {
  if (entries.length < 2) return false;
  const first = entries[0].value;
  return entries.some((e) => !equals(e.value, first));
}

function toRecord<T>(entries: Array<{ key: string; value: T }>): Record<string, T> {
  return Object.fromEntries(entries.map((e) => [e.key, e.value]));
}

function canonicalJson(v: unknown): string {
  return JSON.stringify(v);
}

function computeChanges(
  aligned: Array<RawSceneNode | undefined>,
  bpKeys: string[],
  frames: BreakpointFrameInput[],
  opts: BreakpointDiffOptions,
): { changes: Record<string, Record<string, unknown>>; visibilityChanged: boolean; allHidden: boolean } {
  const extracted = aligned.map((node, i) => (node ? extractProps(node, frames[i], i, opts) : undefined));
  const anyVisible = extracted.some((p) => p?.visible === true);
  if (!anyVisible) {
    return { changes: {}, visibilityChanged: false, allHidden: true };
  }

  const changes: Record<string, Record<string, unknown>> = {};
  const visStates = extracted.map((p, i) => ({
    key: bpKeys[i],
    value: p === undefined ? 'absent' : p.visible ? 'visible' : 'hidden',
  }));
  const visibilityChanged = visStates.some((s) => s.value !== 'visible');
  if (visibilityChanged) {
    changes.visibility = toRecord(visStates);
  }

  // Compare geometry, layout, typography, and component properties only across visible instances
  // so an absent/hidden breakpoint does not flood every property with nulls.
  const visibleEntries = extracted
    .map((props, i) => (props?.visible ? { key: bpKeys[i], props } : undefined))
    .filter((e): e is { key: string; props: NodeProps } => e !== undefined);

  if (visibleEntries.length >= 2) {
    const types = visibleEntries.map((e) => ({ key: e.key, value: e.props.type }));
    if (valuesDiffer(types)) changes.type = toRecord(types);

    const axes = visibleEntries.map((e) => ({ key: e.key, value: e.props.axis }));
    if (valuesDiffer(axes)) changes.axis = toRecord(axes);

    const anyAutoLayout = visibleEntries.some((e) => e.props.axis !== 'none');

    const paddings = visibleEntries.map((e) => ({ key: e.key, value: e.props.padding }));
    const nonTrivialPadding = paddings.some((p) => p.value !== null && p.value !== '0 0 0 0');
    if (nonTrivialPadding && valuesDiffer(paddings, (a, b) => (a ?? '0 0 0 0') === (b ?? '0 0 0 0'))) {
      changes.padding = toRecord(paddings);
    }

    if (anyAutoLayout) {
      const gaps = visibleEntries.map((e) => ({ key: e.key, value: e.props.gap }));
      if (valuesDiffer(gaps)) changes.gap = toRecord(gaps);

      const primaryAligns = visibleEntries.map((e) => ({ key: e.key, value: e.props.primaryAlign }));
      if (valuesDiffer(primaryAligns)) changes.primaryAlign = toRecord(primaryAligns);

      const counterAligns = visibleEntries.map((e) => ({ key: e.key, value: e.props.counterAlign }));
      if (valuesDiffer(counterAligns)) changes.counterAlign = toRecord(counterAligns);
    }

    const widths = visibleEntries
      .filter((e) => e.props.width !== undefined)
      .map((e) => ({ key: e.key, value: e.props.width! }));
    if (valuesDiffer(widths, (a, b) => Math.abs(a - b) < 1)) {
      changes.width = toRecord(widths);
    }

    const minWs = visibleEntries.map((e) => ({ key: e.key, value: e.props.minW }));
    if (minWs.some((e) => e.value !== null) && valuesDiffer(minWs)) {
      changes.minW = toRecord(minWs);
    }

    const maxWs = visibleEntries.map((e) => ({ key: e.key, value: e.props.maxW }));
    if (maxWs.some((e) => e.value !== null) && valuesDiffer(maxWs)) {
      changes.maxW = toRecord(maxWs);
    }

    const sizingHs = visibleEntries.map((e) => ({ key: e.key, value: e.props.sizingH }));
    if (sizingHs.some((e) => e.value !== null) && valuesDiffer(sizingHs)) {
      changes.sizingH = toRecord(sizingHs);
    }

    const fontSizes = visibleEntries
      .filter((e) => e.props.fontSize !== undefined)
      .map((e) => ({ key: e.key, value: e.props.fontSize! }));
    if (valuesDiffer(fontSizes)) changes.fontSize = toRecord(fontSizes);

    const lineHeights = visibleEntries
      .filter((e) => e.props.lineHeightPx !== undefined)
      .map((e) => ({ key: e.key, value: e.props.lineHeightPx! }));
    if (valuesDiffer(lineHeights, (a, b) => Math.abs(a - b) < 0.5)) {
      changes.lineHeightPx = toRecord(lineHeights);
    }

    const fontWeights = visibleEntries
      .filter((e) => e.props.fontWeight !== undefined)
      .map((e) => ({ key: e.key, value: e.props.fontWeight! }));
    if (valuesDiffer(fontWeights)) changes.fontWeight = toRecord(fontWeights);

    const textAligns = visibleEntries
      .filter((e) => e.props.textAlign !== undefined)
      .map((e) => ({ key: e.key, value: e.props.textAlign! }));
    if (valuesDiffer(textAligns)) changes.textAlign = toRecord(textAligns);

    const fontFamilies = visibleEntries
      .filter((e) => e.props.fontFamily !== undefined)
      .map((e) => ({ key: e.key, value: e.props.fontFamily! }));
    if (valuesDiffer(fontFamilies)) changes.fontFamily = toRecord(fontFamilies);

    const letterSpacings = visibleEntries
      .filter((e) => e.props.letterSpacing !== undefined)
      .map((e) => ({ key: e.key, value: e.props.letterSpacing! }));
    if (valuesDiffer(letterSpacings)) changes.letterSpacing = toRecord(letterSpacings);

    const components = visibleEntries.map((e) => ({ key: e.key, value: e.props.component }));
    if (components.some((e) => e.value !== null) && valuesDiffer(components, (a, b) => canonicalJson(a) === canonicalJson(b))) {
      changes.component = toRecord(components);
    }

    const fillTokens = visibleEntries
      .filter((e) => e.props.fillToken !== undefined)
      .map((e) => ({ key: e.key, value: e.props.fillToken! }));
    if (fillTokens.length >= 2 && valuesDiffer(fillTokens)) {
      changes.fillToken = toRecord(fillTokens);
    }
  }

  return { changes, visibilityChanged, allHidden: false };
}

/**
 * Diff 2-4 Figma breakpoint frames and return only compact deltas across matched nodes.
 */
export function diffBreakpoints(
  frames: BreakpointFrameInput[],
  opts: BreakpointDiffOptions,
): BreakpointDiffResult {
  const breakpoints = buildBreakpointMeta(frames, opts.fileKey);
  const bpKeys = breakpoints.map((b) => b.key);
  const deltas: BreakpointNodeDelta[] = [];
  const summary: BreakpointDiffSummary = {
    matched_nodes: 0,
    unchanged_nodes: 0,
    changed_nodes: 0,
    visibility_changes: 0,
    truncated_nodes: 0,
  };

  const visitAligned = (
    aligned: Array<RawSceneNode | undefined>,
    parentPath: string[],
    depth: number,
    segmentOverride?: string,
  ): void => {
    const anchorIdx = aligned.findIndex((n) => n !== undefined);
    if (anchorIdx === -1) return;
    const anchor = aligned[anchorIdx]!;

    const { changes, visibilityChanged, allHidden } = computeChanges(aligned, bpKeys, frames, opts);
    if (allHidden) return;

    const presentCount = aligned.filter((n) => n !== undefined).length;
    if (presentCount >= 2) summary.matched_nodes += 1;

    const pathSegments = depth === 0 ? [] : [...parentPath, segmentOverride ?? anchor.name];
    const pathLabel = depth === 0 ? '<root>' : pathSegments.join(' / ');

    if (Object.keys(changes).length > 0) {
      const nodeIds: Record<string, string> = {};
      const figmaUrls: Record<string, string> = {};
      let primaryUrl = '';
      for (let i = 0; i < aligned.length; i++) {
        const n = aligned[i];
        if (!n) continue;
        const url = buildFigmaUrl(opts.fileKey, n.id);
        nodeIds[bpKeys[i]] = n.id;
        figmaUrls[bpKeys[i]] = url;
        if (!primaryUrl) primaryUrl = url;
      }
      deltas.push({
        path: pathLabel,
        name: anchor.name,
        type: anchor.type,
        node_ids: nodeIds,
        figma_url: primaryUrl,
        ...(Object.keys(figmaUrls).length > 1 ? { figma_urls: figmaUrls } : {}),
        changes,
      });
      summary.changed_nodes += 1;
      if (visibilityChanged) summary.visibility_changes += 1;
    } else if (presentCount >= 2) {
      summary.unchanged_nodes += 1;
    }

    // Do not recurse into nodes that are visible in fewer than 2 breakpoints: once a subtree is
    // absent or hidden on every other breakpoint, its root visibility delta already explains it.
    const visibleBps = aligned
      .map((n, i) => (n && n.visible !== false ? i : -1))
      .filter((i) => i >= 0);
    if (visibleBps.length < 2) return;

    if (depth >= opts.maxDepth) {
      const hasCutChildren = visibleBps.some((i) => (aligned[i]!.children?.length ?? 0) > 0);
      if (hasCutChildren) summary.truncated_nodes += 1;
      return;
    }

    // Group children across visible breakpoints by matching sequentially from earliest breakpoint.
    const childLists = aligned.map((n) => (n && n.visible !== false ? (n.children ?? []) : []));
    const consumed: Array<Set<number>> = aligned.map(() => new Set<number>());
    const childGroups: Array<Array<RawSceneNode | undefined>> = [];

    for (let baseBp = 0; baseBp < aligned.length; baseBp++) {
      const baseKids = childLists[baseBp];
      if (baseKids.length === 0) continue;

      const remainingBaseIndices: number[] = [];
      for (let idx = 0; idx < baseKids.length; idx++) {
        if (!consumed[baseBp].has(idx)) remainingBaseIndices.push(idx);
      }
      if (remainingBaseIndices.length === 0) continue;

      const remainingBaseNodes = remainingBaseIndices.map((idx) => baseKids[idx]);
      const matchMaps = new Map<number, Map<number, number>>();

      for (let otherBp = baseBp + 1; otherBp < aligned.length; otherBp++) {
        const otherKids = childLists[otherBp];
        const remainingOtherIndices: number[] = [];
        for (let idx = 0; idx < otherKids.length; idx++) {
          if (!consumed[otherBp].has(idx)) remainingOtherIndices.push(idx);
        }
        if (remainingOtherIndices.length === 0) continue;

        const remainingOtherNodes = remainingOtherIndices.map((idx) => otherKids[idx]);
        const localMap = matchChildLists(remainingBaseNodes, remainingOtherNodes, frames[baseBp], frames[otherBp]);
        const origMap = new Map<number, number>();
        for (const [localA, localB] of localMap) {
          origMap.set(remainingBaseIndices[localA], remainingOtherIndices[localB]);
        }
        matchMaps.set(otherBp, origMap);
      }

      for (const baseChildIdx of remainingBaseIndices) {
        consumed[baseBp].add(baseChildIdx);
        const group: Array<RawSceneNode | undefined> = new Array(aligned.length).fill(undefined);
        group[baseBp] = baseKids[baseChildIdx];
        for (const [otherBp, origMap] of matchMaps) {
          const matchedOtherIdx = origMap.get(baseChildIdx);
          if (matchedOtherIdx !== undefined) {
            consumed[otherBp].add(matchedOtherIdx);
            group[otherBp] = childLists[otherBp][matchedOtherIdx];
          }
        }
        childGroups.push(group);
      }
    }

    // Disambiguate repeated sibling names in path labels when multiple groups share one anchor name.
    const nameCounts = new Map<string, number>();
    for (const g of childGroups) {
      const a = g.find((n) => n !== undefined);
      if (a) nameCounts.set(a.name, (nameCounts.get(a.name) ?? 0) + 1);
    }
    const nameSeen = new Map<string, number>();
    for (const g of childGroups) {
      const a = g.find((n) => n !== undefined);
      if (!a) continue;
      if ((nameCounts.get(a.name) ?? 0) > 1) {
        const occ = nameSeen.get(a.name) ?? 0;
        nameSeen.set(a.name, occ + 1);
        visitAligned(g, pathSegments, depth + 1, `${a.name}[${occ}]`);
      } else {
        visitAligned(g, pathSegments, depth + 1);
      }
    }
  };

  visitAligned(frames.map((f) => f.document), [], 0);

  return {
    breakpoints,
    summary,
    deltas,
    ...(summary.truncated_nodes > 0
      ? {
          truncation_note: `${summary.truncated_nodes} container(s) had children beyond depth ${opts.maxDepth}; raise depth (max 8) or pass inner container node_ids to inspect deeper.`,
        }
      : {}),
  };
}
