// Figma node ids are "<page>:<node>" in REST/client_meta, "<page>-<node>" in URLs.
export const NODE_ID_RE = /^\d+[:\-]\d+$/;

export function normalizeNodeId(id: string): string {
  return id.replace('-', ':');
}

// A nested-instance id is a ';'-joined chain of plain ids, optionally prefixed 'I'
// (Figma's instance-path form), e.g. "I12:340;56:7890". Also accepts a plain id.
export const COMPOUND_NODE_ID_RE = /^I?\d+[:\-]\d+(?:;\d+[:\-]\d+)*$/;

// Normalize URL dashes to REST colons across every segment, preserving a leading 'I'.
// Each segment has at most one dash, so a per-segment single replace is correct.
export function normalizeCompoundNodeId(id: string): string {
  const hasI = id.startsWith('I');
  const core = hasI ? id.slice(1) : id;
  const norm = core.split(';').map((seg) => seg.replace('-', ':')).join(';');
  return hasI ? `I${norm}` : norm;
}

/** Convert a plain or compound REST node id ("12:340", "I12:340;56:7890") into Figma URL dash form ("12-340", "I12-340;56-7890"). */
export function formatNodeIdForUrl(id: string): string {
  const norm = normalizeCompoundNodeId(id);
  const hasI = norm.startsWith('I');
  const core = hasI ? norm.slice(1) : norm;
  const dashed = core.split(';').map((seg) => seg.replace(':', '-')).join(';');
  return hasI ? `I${dashed}` : dashed;
}

/** Build the canonical Figma design deep link for a node: https://www.figma.com/design/<fileKey>/?node-id=<dashed-id>. */
export function buildFigmaUrl(fileKey: string, nodeId: string): string {
  return `https://www.figma.com/design/${encodeURIComponent(fileKey)}/?node-id=${formatNodeIdForUrl(nodeId)}`;
}

const stripLeadingI = (id: string): string => (id.startsWith('I') ? id.slice(1) : id);

/** True when the normalized id is a semicolon-joined nested-instance path ("I<outer>;<inner>"). */
export function isCompoundInstanceId(id: string): boolean {
  return normalizeCompoundNodeId(id).includes(';');
}

/** Extract the outermost plain instance id from a compound id ("I12:340;56:7890" -> "12:340"), or undefined for non-compound ids. */
export function compoundOuterInstanceId(id: string): string | undefined {
  const norm = normalizeCompoundNodeId(id);
  const core = stripLeadingI(norm);
  const sep = core.indexOf(';');
  return sep === -1 ? undefined : core.slice(0, sep);
}

/**
 * Look up a requested id in a Figma `/nodes` response map. Checks exact key first, then falls back
 * to normalized I/no-I compound equivalence (never collapses a compound id to its terminal segment).
 */
export function findNodesResponseEntry<T>(
  nodes: Record<string, T | null | undefined>,
  requestedId: string,
): T | undefined {
  const exact = nodes[requestedId];
  if (exact != null) return exact;
  const want = stripLeadingI(normalizeCompoundNodeId(requestedId));
  for (const [k, v] of Object.entries(nodes)) {
    if (v == null) continue;
    if (stripLeadingI(normalizeCompoundNodeId(k)) === want) return v;
  }
  return undefined;
}

/**
 * Deterministically locate a compound nested-instance node inside a fetched parent instance tree.
 * Matches only full normalized compound equality (I/no-I equivalent) so sibling instances sharing
 * the same component definition never collide.
 */
export function findCompoundDescendant<T extends { id: string; children?: T[] }>(
  root: T,
  targetId: string,
): { node: T; ancestors: T[]; depth: number } | undefined {
  const want = stripLeadingI(normalizeCompoundNodeId(targetId));
  const walk = (n: T, ancestors: T[], depth: number): { node: T; ancestors: T[]; depth: number } | undefined => {
    if (stripLeadingI(normalizeCompoundNodeId(n.id)) === want) {
      return { node: n, ancestors, depth };
    }
    for (const c of n.children ?? []) {
      const hit = walk(c, [...ancestors, n], depth + 1);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  return walk(root, [], 0);
}

/**
 * Validate a root already selected from a scoped /nodes response entry and return a fresh root
 * object carrying the requested id. Besides full I/no-I equality, Figma may return only a compound
 * request's exact terminal id at this boundary. That compatibility does not apply to
 * documentary-tree matching. The copy is shallow: descendants stay shared with the (possibly
 * cached) response, so a caller that rewrites descendants must copy them itself.
 */
export function normalizeScopedResponseRoot<T extends object>(
  root: T | null | undefined,
  requestedId: string,
): T | undefined {
  const rawId = (root as { id?: unknown } | null)?.id;
  if (typeof rawId !== 'string') return undefined;
  const requested = normalizeCompoundNodeId(requestedId);
  const returned = normalizeCompoundNodeId(rawId);
  const requestedCore = requested.startsWith('I') ? requested.slice(1) : requested;
  const returnedCore = returned.startsWith('I') ? returned.slice(1) : returned;
  const fullMatch = requestedCore === returnedCore;
  const terminalMatch = COMPOUND_NODE_ID_RE.test(requested)
    && COMPOUND_NODE_ID_RE.test(returned)
    && requestedCore.includes(';')
    && !returned.startsWith('I')
    && !returnedCore.includes(';')
    && returnedCore === requestedCore.slice(requestedCore.lastIndexOf(';') + 1);
  if (!fullMatch && !terminalMatch) return undefined;
  return { ...root, id: requested } as T;
}
