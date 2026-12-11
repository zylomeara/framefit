import { describe, it, expect, vi } from 'vitest';
import { registerGetLayoutSpecTool } from '../../src/adapters/driving/tools/get-layout-spec-tool.js';
import { registerGetDesignContextTool } from '../../src/adapters/driving/tools/get-design-context-tool.js';
import { registerGetViewTool } from '../../src/adapters/driving/tools/get-view-tool.js';
import { registerFindNodesTool } from '../../src/adapters/driving/tools/find-nodes-tool.js';
import { registerGetMetadataTool } from '../../src/adapters/driving/tools/get-metadata-tool.js';
import { registerGetNodeAncestryTool } from '../../src/adapters/driving/tools/get-node-ancestry-tool.js';
import { registerCompareBreakpointsTool } from '../../src/adapters/driving/tools/compare-breakpoints-tool.js';
import { createLogger } from '../../src/infrastructure/logger.js';
import type { FigmaApi } from '../../src/ports/figma-api.js';
import { FigmaApiError } from '../../src/ports/errors.js';
import type { ToolDeps } from '../../src/adapters/driving/tools/get-comments-tool.js';
import type { RawSceneNode, RawNodesResponse } from '../../src/domain/figma-raw.js';
import { withFrameRaw } from './helpers/frame-raw.js';
import { makeFakeMcpServer } from '../helpers/fake-mcp-server.js';

const logger = createLogger({ level: 'silent' });

const boundCard: RawSceneNode = {
  id: '12:340',
  name: 'Promo Card',
  type: 'FRAME',
  absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 180 },
  layoutMode: 'VERTICAL',
  itemSpacing: 12,
  paddingTop: 16,
  paddingRight: 16,
  paddingBottom: 16,
  paddingLeft: 16,
  fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:1' } } }],
  children: [
    {
      id: '12:341',
      name: 'Title',
      type: 'TEXT',
      characters: 'Featured Plan',
      absoluteBoundingBox: { x: 16, y: 16, width: 288, height: 24 },
      style: { fontFamily: 'Inter', fontWeight: 600, fontSize: 18, lineHeightPx: 24 },
    },
  ],
};

describe('include_variables parameter on get_layout_spec and get_design_context', () => {
  it('get_layout_spec with include_variables:false skips variables and ancestor discovery completely', async () => {
    const getVariablesLocal = vi.fn(async () => { throw new Error('must not be called'); });
    const getDocumentByIdsRaw = vi.fn(async () => { throw new Error('must not be called'); });
    const ensureReady = vi.fn(async () => { throw new Error('must not be called'); });
    const lookup = vi.fn(async () => { throw new Error('must not be called'); });
    const getNodesRaw = vi.fn(async () => ({ version: '42', nodes: { '12:340': { document: boundCard } } }));

    const { server, callParsed } = makeFakeMcpServer();
    const deps: ToolDeps = {
      buildApi: () => withFrameRaw({ getNodesRaw, getVariablesLocal, getDocumentByIdsRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
      maxResultChars: 40000,
      variableGraph: { ensureReady, resolve: () => undefined } as never,
      variableSnapshot: { lookup } as never,
    };
    registerGetLayoutSpecTool(server, deps);

    const res = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['12:340'],
      include_variables: false,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(getVariablesLocal).not.toHaveBeenCalled();
    expect(getDocumentByIdsRaw).not.toHaveBeenCalled();
    expect(ensureReady).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(out.degraded_stages).toBeUndefined();
    expect(out.specs[0].figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-340');
    expect(out.specs[0].spec.rect.w).toBe(320);
    expect(out.specs[0].spec.fillHex).toBe('#3366cc');
    expect(out.specs[0].spec.fillBoundVar).toBe('V:1');
    expect(out.specs[0].spec.fillToken).toBeUndefined();
    expect(out.specs[0].spec.children[0].text.fontSize).toBe(18);
  });

  it('get_layout_spec defaults include_variables to true (backwards-compatible)', async () => {
    const getVariablesLocal = vi.fn(async () => ({
      meta: {
        variableCollections: { 'VC:1': { id: 'VC:1', name: 'Surface', defaultModeId: 'm1', modes: [{ modeId: 'm1', name: 'Light' }] } },
        variables: {
          'V:1': { id: 'V:1', name: 'surface/accent', resolvedType: 'COLOR' as const, variableCollectionId: 'VC:1', valuesByMode: { m1: { r: 0.2, g: 0.4, b: 0.8 } } },
        },
      },
    }));
    const getDocumentByIdsRaw = vi.fn(async () => ({
      name: 'File', lastModified: '2026-01-01T00:00:00Z', version: '42',
      document: { id: '0:0', name: 'Doc', type: 'DOCUMENT', children: [{ id: '0:1', name: 'Page', type: 'CANVAS', children: [boundCard] }] },
    }));
    const getNodesRaw = vi.fn(async () => ({ version: '42', nodes: { '12:340': { document: boundCard } } }));

    const { server, callParsed } = makeFakeMcpServer();
    registerGetLayoutSpecTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw, getVariablesLocal, getDocumentByIdsRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_layout_spec', { file: 'AbCdEf012345', node_ids: ['12:340'] });
    const out = JSON.parse(res.content[0].text as string);

    expect(getVariablesLocal).toHaveBeenCalledTimes(1);
    expect(out.specs[0].spec.fillToken?.token).toBe('surface/accent');
  });

  it('get_design_context with include_variables:false skips variables, library graph, and ancestor discovery', async () => {
    const getVariablesLocal = vi.fn(async () => { throw new Error('must not be called'); });
    const getDocumentByIdsRaw = vi.fn(async () => { throw new Error('must not be called'); });
    const ensureReady = vi.fn(async () => { throw new Error('must not be called'); });
    const lookup = vi.fn(async () => { throw new Error('must not be called'); });
    const getNodesRaw = vi.fn(async () => ({ version: '42', nodes: { '12:340': { document: boundCard } } }));

    const { server, callParsed } = makeFakeMcpServer();
    registerGetDesignContextTool(server, {
      buildApi: () => ({ getNodesRaw, getVariablesLocal, getDocumentByIdsRaw }) as unknown as FigmaApi,
      defaultToken: 'figd_test',
      logger,
      maxResultChars: 40000,
      variableGraph: { ensureReady, resolve: () => undefined } as never,
      variableSnapshot: { lookup } as never,
    });

    const res = await callParsed('get_design_context', {
      file: 'AbCdEf012345',
      node_id: '12:340',
      include_variables: false,
      include_component_docs: false,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(getVariablesLocal).not.toHaveBeenCalled();
    expect(getDocumentByIdsRaw).not.toHaveBeenCalled();
    expect(ensureReady).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(out.degraded_stages).toBeUndefined();
    expect(out.mode_context).toBeUndefined();
    expect(out.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-340');
    expect(out.node.size).toEqual({ w: 320, h: 180 });
    expect(Object.values(out.globalVars)).toContain('#3366cc');
  });

  it('get_design_context defaults include_variables to true (backwards-compatible)', async () => {
    const getVariablesLocal = vi.fn(async () => ({
      meta: {
        variableCollections: { 'VC:1': { id: 'VC:1', name: 'Surface', defaultModeId: 'm1', modes: [{ modeId: 'm1', name: 'Light' }] } },
        variables: {
          'V:1': { id: 'V:1', name: 'surface/accent', resolvedType: 'COLOR' as const, variableCollectionId: 'VC:1', valuesByMode: { m1: { r: 0.2, g: 0.4, b: 0.8 } } },
        },
      },
    }));
    const nodeWithNodeLevelBind: RawSceneNode = {
      ...boundCard,
      fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.8 } }],
      boundVariables: { fills: { type: 'VARIABLE_ALIAS', id: 'V:1' } },
    };
    const getNodesRaw = vi.fn(async () => ({ version: '42', nodes: { '12:340': { document: nodeWithNodeLevelBind } } }));

    const { server, callParsed } = makeFakeMcpServer();
    registerGetDesignContextTool(server, {
      buildApi: () => ({ getNodesRaw, getVariablesLocal }) as unknown as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_design_context', {
      file: 'AbCdEf012345',
      node_id: '12:340',
      include_component_docs: false,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(getVariablesLocal).toHaveBeenCalledTimes(1);
    expect(out.node.fill).toBe('surface/accent');
    expect(out.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-340');
  });
});

describe('composite instance node ID handling (I<outer>;<inner>) in get_layout_spec', () => {
  it('resolves inner compound id via outer parent instance fallback when direct /nodes returns null', async () => {
    const innerChild: RawSceneNode = {
      id: 'I12:340;56:7890',
      name: 'Action Row',
      type: 'FRAME',
      absoluteBoundingBox: { x: 16, y: 80, width: 288, height: 40 },
      layoutMode: 'HORIZONTAL',
      itemSpacing: 8,
      children: [
        {
          id: 'I12:340;56:7890;78:1',
          name: 'Label',
          type: 'TEXT',
          characters: 'Continue',
          absoluteBoundingBox: { x: 24, y: 90, width: 80, height: 20 },
          style: { fontFamily: 'Inter', fontWeight: 500, fontSize: 14, lineHeightPx: 20 },
        },
      ],
    };
    const outerInstance: RawSceneNode = {
      id: '12:340',
      name: 'Dialog Instance',
      type: 'INSTANCE',
      componentId: '5:10',
      absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 200 },
      children: [
        { id: 'I12:340;56:1', name: 'Wrapper', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 200 }, children: [innerChild] },
      ],
    };

    const getNodesRaw = vi.fn(async (_file: string, ids: string[]): Promise<RawNodesResponse> => {
      if (ids.includes('I12:340;56:7890')) {
        return { version: '10', nodes: { 'I12:340;56:7890': null } };
      }
      if (ids.includes('12:340')) {
        return {
          version: '10',
          nodes: {
            '12:340': {
              document: outerInstance,
              components: { '5:10': { key: 'pub1', name: 'Dialog' } },
              styles: { 'S:1': { name: 'Brand/Primary', styleType: 'FILL' } },
            },
          },
        };
      }
      return { version: '10', nodes: {} };
    });

    const { server, callParsed } = makeFakeMcpServer();
    registerGetLayoutSpecTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12-340;56-7890'],
      include_variables: false,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(getNodesRaw).toHaveBeenCalledTimes(2);
    expect(getNodesRaw).toHaveBeenNthCalledWith(1, 'AbCdEf012345', ['I12:340;56:7890'], 5);
    expect(getNodesRaw).toHaveBeenNthCalledWith(2, 'AbCdEf012345', ['12:340'], 9);
    expect(out.specs).toHaveLength(1);
    expect(out.specs[0]).toMatchObject({
      node_id: 'I12:340;56:7890',
      figma_url: 'https://www.figma.com/design/AbCdEf012345/?node-id=I12-340;56-7890',
      resolved_via_parent: '12:340',
    });
    expect(out.specs[0].spec.node).toEqual({ id: 'I12:340;56:7890', name: 'Action Row', type: 'FRAME' });
    expect(out.specs[0].spec.axis).toBe('row');
    expect(out.specs[0].spec.autoLayout.gap).toBe(8);
    expect(out.specs[0].spec.children[0].textSnippet).toBe('Continue');
  });

  it('deterministically distinguishes sibling nested instances sharing the same terminal id', async () => {
    const outer: RawSceneNode = {
      id: '12:340',
      name: 'Toolbar',
      type: 'INSTANCE',
      absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 48 },
      children: [
        {
          id: 'I12:340;56:1',
          name: 'First Button',
          type: 'INSTANCE',
          absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 48 },
          children: [
            { id: 'I12:340;56:1;78:2', name: 'Label', type: 'TEXT', characters: 'Save', absoluteBoundingBox: { x: 8, y: 12, width: 40, height: 20 }, style: { fontSize: 14 } },
          ],
        },
        {
          id: 'I12:340;56:2',
          name: 'Second Button',
          type: 'INSTANCE',
          absoluteBoundingBox: { x: 110, y: 0, width: 100, height: 48 },
          children: [
            { id: 'I12:340;56:2;78:2', name: 'Label', type: 'TEXT', characters: 'Cancel', absoluteBoundingBox: { x: 118, y: 12, width: 50, height: 20 }, style: { fontSize: 14 } },
          ],
        },
      ],
    };
    const getNodesRaw = vi.fn(async (_file: string, ids: string[]) => ({
      nodes: Object.fromEntries(ids.map((id) => [id, id === '12:340' ? { document: outer } : null])),
    }));

    const { server, callParsed } = makeFakeMcpServer();
    registerGetLayoutSpecTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12:340;56:2;78:2'],
      include_variables: false,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(out.specs[0].resolved_via_parent).toBe('12:340');
    expect(out.specs[0].spec.node.id).toBe('I12:340;56:2;78:2');
    expect(out.specs[0].spec.rect.w).toBe(50);

    const leavesRes = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12:340;56:2'],
      include_variables: false,
      text_leaves: true,
    });
    const leavesOut = JSON.parse(leavesRes.content[0].text as string);
    expect(leavesOut.specs[0].resolved_via_parent).toBe('12:340');
    expect(leavesOut.specs[0].text_leaves[0]).toMatchObject({
      id: 'I12:340;56:2;78:2',
      text_snippet: 'Cancel',
    });
  });

  it('preserves explicitVariableModes on outer instance ancestors during compound fallback', async () => {
    const innerBound: RawSceneNode = {
      id: 'I12:340;56:7890',
      name: 'Badge',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 80, height: 24 },
      fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:1' } } }],
    };
    const outerWithMode: RawSceneNode = {
      id: '12:340',
      name: 'Dark Card',
      type: 'INSTANCE',
      explicitVariableModes: { 'VC:1': 'm_dark' },
      absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 120 },
      children: [innerBound],
    };

    const getNodesRaw = vi.fn(async (_file: string, ids: string[]) => ({
      version: '7',
      nodes: Object.fromEntries(ids.map((id) => [id, id === '12:340' ? { document: outerWithMode } : null])),
    }));
    const getVariablesLocal = vi.fn(async () => ({
      meta: {
        variableCollections: {
          'VC:1': {
            id: 'VC:1', name: 'Theme', defaultModeId: 'm_light',
            modes: [{ modeId: 'm_light', name: 'Light' }, { modeId: 'm_dark', name: 'Dark' }],
          },
        },
        variables: {
          'V:1': {
            id: 'V:1', name: 'bg/badge', resolvedType: 'COLOR' as const, variableCollectionId: 'VC:1',
            valuesByMode: {
              m_light: { r: 1, g: 1, b: 1 },
              m_dark: { r: 0.1, g: 0.1, b: 0.1 },
            },
          },
        },
      },
    }));
    const getDocumentByIdsRaw = vi.fn(async () => ({
      name: 'F', lastModified: '2026-01-01T00:00:00Z', version: '7',
      document: { id: '0:0', name: 'Doc', type: 'DOCUMENT', children: [{ id: '0:1', name: 'Page', type: 'CANVAS', children: [outerWithMode] }] },
    }));

    const { server, callParsed } = makeFakeMcpServer();
    registerGetLayoutSpecTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw, getVariablesLocal, getDocumentByIdsRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12:340;56:7890'],
      include_variables: true,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(out.specs[0].resolved_via_parent).toBe('12:340');
    expect(out.specs[0].spec.fillToken).toMatchObject({
      token: 'bg/badge',
      effectiveHex: '#1a1a1a',
      effectiveModeSource: 'ancestor_chain',
    });
  });

  it('matches I/no-I normalized keys directly in primary /nodes response without extra fetch', async () => {
    const inner: RawSceneNode = {
      id: '12:340;56:7890',
      name: 'Chip',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 64, height: 24 },
    };
    const getNodesRaw = vi.fn(async () => ({
      nodes: { '12:340;56:7890': { document: inner } },
    }));

    const { server, callParsed } = makeFakeMcpServer();
    registerGetLayoutSpecTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12:340;56:7890'],
      include_variables: false,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(getNodesRaw).toHaveBeenCalledTimes(1);
    expect(out.specs[0].resolved_via_parent).toBeUndefined();
    expect(out.specs[0].spec.node.id).toBe('I12:340;56:7890');
  });

  it('reports honest not found with parent_checked when inner child is absent from parent instance', async () => {
    const outer: RawSceneNode = {
      id: '12:340',
      name: 'Empty Instance',
      type: 'INSTANCE',
      absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 80 },
      children: [],
    };
    const getNodesRaw = vi.fn(async (_file: string, ids: string[]) => ({
      nodes: Object.fromEntries(ids.map((id) => [id, id === '12:340' ? { document: outer } : null])),
    }));

    const { server, callParsed } = makeFakeMcpServer();
    registerGetLayoutSpecTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12:340;99:99'],
      include_variables: false,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(out.specs[0]).toMatchObject({
      node_id: 'I12:340;99:99',
      error: 'not found',
      parent_checked: '12:340',
    });
    expect(out.specs[0].note).toContain('12:340');
  });

  it('retries parent fallback at shallower depth on too_large and surfaces rate_limited', async () => {
    const inner: RawSceneNode = {
      id: 'I12:340;56:7890',
      name: 'Row',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 32 },
    };
    const outer: RawSceneNode = {
      id: '12:340',
      name: 'Large Instance',
      type: 'INSTANCE',
      absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 400 },
      children: [inner],
    };

    const getNodesRaw = vi.fn(async (_file: string, ids: string[], depth: number): Promise<RawNodesResponse> => {
      if (ids.includes('I12:340;56:7890')) return { nodes: { 'I12:340;56:7890': null } };
      if (depth > 5) throw new FigmaApiError('too_large', 0, 'too big');
      return { nodes: { '12:340': { document: outer } } };
    });

    const { server, callParsed } = makeFakeMcpServer();
    registerGetLayoutSpecTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12:340;56:7890'],
      include_variables: false,
    });
    const out = JSON.parse(res.content[0].text as string);
    expect(out.specs[0].resolved_via_parent).toBe('12:340');
    expect(out.specs[0].spec.rect.w).toBe(100);

    // rate_limited must surface as tool error, never silently swallowed into not found
    const rateLimitedServer = makeFakeMcpServer();
    registerGetLayoutSpecTool(rateLimitedServer.server, {
      buildApi: () => withFrameRaw({
        getNodesRaw: vi.fn(async (_file: string, ids: string[]) => {
          if (ids.includes('12:340')) throw new FigmaApiError('rate_limited', 429, 'slow down');
          return { nodes: { 'I12:340;56:7890': null } };
        }),
      }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });
    const rateRes = await rateLimitedServer.callParsed('get_layout_spec', {
      file: 'AbCdEf012345',
      node_ids: ['I12:340;56:7890'],
      include_variables: false,
    });
    expect(rateRes.isError).toBe(true);
  });
});

describe('canonical figma_url across navigation and diff tools', () => {
  it('returns canonical figma_url in get_view, find_nodes, get_metadata, get_node_ancestry, and compare_breakpoints', async () => {
    const titleNode: RawSceneNode = {
      id: '12:341', name: 'Title', type: 'TEXT', characters: 'Welcome',
      absoluteBoundingBox: { x: 16, y: 16, width: 200, height: 24 },
      style: { fontFamily: 'Inter', fontWeight: 600, fontSize: 18, lineHeightPx: 24 },
    };
    const frameNode: RawSceneNode = {
      id: '12:340', name: 'Desktop', type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 1280, height: 800 },
      children: [titleNode],
    };
    const mobileNode: RawSceneNode = {
      id: '12:400', name: 'Mobile', type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 375, height: 800 },
      children: [{ ...titleNode, id: '12:401', style: { fontFamily: 'Inter', fontWeight: 600, fontSize: 16, lineHeightPx: 22 } }],
    };
    const pageNode: RawSceneNode = { id: '0:1', name: 'Main', type: 'CANVAS', children: [frameNode, mobileNode] };
    const docRoot: RawSceneNode = { id: '0:0', name: 'Doc', type: 'DOCUMENT', children: [pageNode] };
    const byId: Record<string, RawSceneNode> = {
      '12:340': frameNode, '12:341': titleNode, '12:400': mobileNode, '12:401': mobileNode.children![0],
    };

    const api = withFrameRaw({
      getNodesRaw: vi.fn(async (_file: string, ids: string[]) => ({
        nodes: Object.fromEntries(ids.map((id) => [id, byId[id] ? { document: byId[id] } : null])),
      })),
      getDocumentRaw: vi.fn(async () => ({ name: 'F', lastModified: '2026-01-01T00:00:00Z', version: '1', document: docRoot })),
    }) as FigmaApi;

    const { server, callParsed } = makeFakeMcpServer();
    const deps: ToolDeps = { buildApi: () => api, defaultToken: 'figd_test', logger, maxResultChars: 40000 };
    registerGetViewTool(server, deps);
    registerFindNodesTool(server, deps);
    registerGetMetadataTool(server, deps);
    registerGetNodeAncestryTool(server, deps);
    registerCompareBreakpointsTool(server, deps);

    const viewOut = JSON.parse((await callParsed('get_view', { file: 'AbCdEf012345', node_id: '12:340', view: 'branch' })).content[0].text as string);
    expect(viewOut.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-340');

    const findOut = JSON.parse((await callParsed('find_nodes', { file: 'AbCdEf012345', node_id: '12:340', query: 'Welcome' })).content[0].text as string);
    expect(findOut.matches[0].figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-341');

    const metaOut = JSON.parse((await callParsed('get_metadata', { file: 'AbCdEf012345', node_id: '12:340', depth: 2 })).content[0].text as string);
    expect(metaOut.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-340');

    const ancestryOut = JSON.parse((await callParsed('get_node_ancestry', { file: 'AbCdEf012345', node_id: '12:341' })).content[0].text as string);
    expect(ancestryOut.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-341');

    const cmpOut = JSON.parse((await callParsed('compare_breakpoints', { file: 'AbCdEf012345', node_ids: ['12:340', '12:400'], name: 'Title' })).content[0].text as string);
    expect(cmpOut.breakpoints[0].figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-341');
    expect(cmpOut.breakpoints[1].figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-401');
  });
});
