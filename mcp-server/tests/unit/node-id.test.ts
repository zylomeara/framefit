import { describe, it, expect } from 'vitest';
import {
  NODE_ID_RE, normalizeNodeId, COMPOUND_NODE_ID_RE, normalizeCompoundNodeId,
  normalizeScopedResponseRoot, formatNodeIdForUrl, buildFigmaUrl,
  isCompoundInstanceId, compoundOuterInstanceId, findNodesResponseEntry, findCompoundDescendant,
} from '../../src/domain/node-id.js';

describe('node-id', () => {
  it('NODE_ID_RE matches colon and dash forms', () => {
    expect(NODE_ID_RE.test('1:42')).toBe(true);
    expect(NODE_ID_RE.test('1-42')).toBe(true);
    expect(NODE_ID_RE.test('12:340')).toBe(true);
  });

  it('NODE_ID_RE rejects malformed', () => {
    expect(NODE_ID_RE.test('abc')).toBe(false);
    expect(NODE_ID_RE.test('1')).toBe(false);
    expect(NODE_ID_RE.test('')).toBe(false);
  });

  it('normalizeNodeId converts dash to colon', () => {
    expect(normalizeNodeId('1-42')).toBe('1:42');
  });

  it('normalizeNodeId leaves colon form unchanged', () => {
    expect(normalizeNodeId('1:42')).toBe('1:42');
  });
});

describe('compound node id', () => {
  it('accepts plain and nested-instance ids', () => {
    expect(COMPOUND_NODE_ID_RE.test('1:42')).toBe(true);
    expect(COMPOUND_NODE_ID_RE.test('1-42')).toBe(true);
    expect(COMPOUND_NODE_ID_RE.test('I12:340;56:7890')).toBe(true);
    expect(COMPOUND_NODE_ID_RE.test('I12-340;56-7890')).toBe(true);
  });

  it('rejects malformed compound ids', () => {
    expect(COMPOUND_NODE_ID_RE.test('abc')).toBe(false);
    expect(COMPOUND_NODE_ID_RE.test('I')).toBe(false);
    expect(COMPOUND_NODE_ID_RE.test('1:2;')).toBe(false);
    expect(COMPOUND_NODE_ID_RE.test(';1:2')).toBe(false);
  });

  it('normalizeCompoundNodeId converts dashes per segment, keeps leading I', () => {
    expect(normalizeCompoundNodeId('1-42')).toBe('1:42');
    expect(normalizeCompoundNodeId('I12:340;56:7890')).toBe('I12:340;56:7890');
    expect(normalizeCompoundNodeId('I12-340;56-7890')).toBe('I12:340;56:7890');
  });

  it.each([
    { name: 'plain exact', requested: '1-42', returned: '1:42', expected: '1:42' },
    { name: 'full compound I to no-I', requested: 'I12-340;56-7890', returned: '12:340;56:7890', expected: 'I12:340;56:7890' },
    { name: 'full compound no-I to I', requested: '12:340;56:7890', returned: 'I12:340;56:7890', expected: '12:340;56:7890' },
    { name: 'exact terminal scoped alias', requested: 'I12:340;56:7890', returned: '56:7890', expected: 'I12:340;56:7890' },
  ])('normalizes a valid scoped response root: $name', ({ requested, returned, expected }) => {
    const original = { id: returned, children: [{ id: '7:7' }] };
    const result = normalizeScopedResponseRoot(original, requested);
    expect(result).toEqual({ id: expected, children: [{ id: '7:7' }] });
    expect(result).not.toBe(original);
    // Shallow on purpose: only the root id changes, so large subtrees are shared, not copied.
    expect(result!.children).toBe(original.children);
    expect(original).toEqual({ id: returned, children: [{ id: '7:7' }] });
  });

  it.each([
    { name: 'plain mismatch', requested: '1:42', returned: '1:43' },
    { name: 'wrong terminal', requested: 'I12:340;56:7890', returned: '56:7891' },
    { name: 'foreign compound with same terminal', requested: 'I12:340;56:7890', returned: 'I99:1;56:7890' },
    { name: 'qualified terminal', requested: 'I12:340;56:7890', returned: 'I56:7890' },
    { name: 'malformed string id', requested: '1:42', returned: 'not-an-id' },
  ])('rejects an invalid scoped response root: $name', ({ requested, returned }) => {
    expect(normalizeScopedResponseRoot({ id: returned }, requested)).toBeUndefined();
  });

  it('rejects a missing or non-string scoped root id', () => {
    expect(normalizeScopedResponseRoot({}, '1:42')).toBeUndefined();
    expect(normalizeScopedResponseRoot({ id: 42 }, '1:42')).toBeUndefined();
  });
});

describe('figma_url formatting and compound instance helpers', () => {
  it('formatNodeIdForUrl converts colons to dashes for plain and compound ids', () => {
    expect(formatNodeIdForUrl('12:340')).toBe('12-340');
    expect(formatNodeIdForUrl('12-340')).toBe('12-340');
    expect(formatNodeIdForUrl('I12:340;56:7890')).toBe('I12-340;56-7890');
    expect(formatNodeIdForUrl('I12-340;56-7890')).toBe('I12-340;56-7890');
    expect(formatNodeIdForUrl('I1:2;3:4;5:6')).toBe('I1-2;3-4;5-6');
  });

  it('buildFigmaUrl builds canonical design URLs', () => {
    expect(buildFigmaUrl('AbCdEf012345', '12:340')).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-340');
    expect(buildFigmaUrl('AbCdEf012345', 'I12:340;56:7890')).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=I12-340;56-7890');
  });

  it('identifies compound instance ids and extracts outer instance id', () => {
    expect(isCompoundInstanceId('12:340')).toBe(false);
    expect(isCompoundInstanceId('I12:340;56:7890')).toBe(true);
    expect(isCompoundInstanceId('12-340;56-7890')).toBe(true);
    expect(compoundOuterInstanceId('12:340')).toBeUndefined();
    expect(compoundOuterInstanceId('I12:340;56:7890')).toBe('12:340');
    expect(compoundOuterInstanceId('I12-340;56-7890;78-90')).toBe('12:340');
  });

  it('findNodesResponseEntry handles I/no-I key variants without colliding on terminal ids', () => {
    const entry = { document: { id: '12:340;56:7890' } };
    expect(findNodesResponseEntry({ '12:340;56:7890': entry }, 'I12:340;56:7890')).toBe(entry);
    expect(findNodesResponseEntry({ 'I12:340;56:7890': entry }, '12:340;56:7890')).toBe(entry);
    expect(findNodesResponseEntry({ '56:7890': { document: { id: '56:7890' } } }, 'I12:340;56:7890')).toBeUndefined();
    expect(findNodesResponseEntry({ 'I12:340;56:7890': null }, 'I12:340;56:7890')).toBeUndefined();
  });

  it('findCompoundDescendant locates exact compound path and distinguishes sibling instances', () => {
    interface TreeNode { id: string; name: string; children?: TreeNode[] }
    const target: TreeNode = { id: 'I12:340;56:10;78:20', name: 'Target Label' };
    const siblingDecoy: TreeNode = { id: 'I12:340;56:20;78:20', name: 'Sibling Label' };
    const parent: TreeNode = {
      id: '12:340',
      name: 'Outer Instance',
      children: [
        { id: 'I12:340;56:20', name: 'Second', children: [siblingDecoy] },
        { id: 'I12:340;56:10', name: 'First', children: [target] },
      ],
    };
    const hit = findCompoundDescendant(parent, 'I12:340;56:10;78:20');
    expect(hit).toBeDefined();
    expect(hit!.node).toBe(target);
    expect(hit!.depth).toBe(2);
    expect(hit!.ancestors.map((a) => a.id)).toEqual(['12:340', 'I12:340;56:10']);
    expect(findCompoundDescendant(parent, 'I12:340;99:99')).toBeUndefined();
  });
});
