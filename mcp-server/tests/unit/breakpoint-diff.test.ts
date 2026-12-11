import { describe, it, expect, vi } from 'vitest';
import { diffBreakpoints, type BreakpointFrameInput } from '../../src/domain/breakpoint-diff.js';
import { registerDiffBreakpointsTool } from '../../src/adapters/driving/tools/diff-breakpoints-tool.js';
import { createLogger } from '../../src/infrastructure/logger.js';
import type { FigmaApi } from '../../src/ports/figma-api.js';
import { FigmaApiError } from '../../src/ports/errors.js';
import type { ToolDeps } from '../../src/adapters/driving/tools/get-comments-tool.js';
import type { RawSceneNode } from '../../src/domain/figma-raw.js';
import { withFrameRaw } from './helpers/frame-raw.js';
import { makeFakeMcpServer } from '../helpers/fake-mcp-server.js';

const logger = createLogger({ level: 'silent' });
const FILE = 'AbCdEf012345';

describe('diffBreakpoints domain engine', () => {
  it('returns only compact deltas for auto-layout, size, typography, component/variant, and visibility changes', () => {
    const desktopDoc: RawSceneNode = {
      id: '12:100',
      name: 'Desktop',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 900 },
      layoutMode: 'VERTICAL',
      itemSpacing: 32,
      paddingTop: 40,
      paddingRight: 64,
      paddingBottom: 40,
      paddingLeft: 64,
      children: [
        {
          id: '12:101',
          name: 'Hero',
          type: 'FRAME',
          absoluteBoundingBox: { x: 64, y: 40, width: 1312, height: 200 },
          layoutMode: 'HORIZONTAL',
          itemSpacing: 24,
          paddingTop: 24,
          paddingRight: 24,
          paddingBottom: 24,
          paddingLeft: 24,
          primaryAxisAlignItems: 'SPACE_BETWEEN',
          counterAxisAlignItems: 'CENTER',
          minWidth: 960,
          maxWidth: 1312,
          layoutSizingHorizontal: 'FILL',
          children: [
            {
              id: '12:102',
              name: 'Heading',
              type: 'TEXT',
              characters: 'Build Faster Together',
              absoluteBoundingBox: { x: 88, y: 64, width: 600, height: 48 },
              style: {
                fontFamily: 'Inter',
                fontSize: 36,
                lineHeightPx: 44,
                fontWeight: 700,
                textAlignHorizontal: 'LEFT',
              },
            },
            {
              id: '12:103',
              name: 'Primary Action',
              type: 'INSTANCE',
              componentId: '5:1',
              componentProperties: {
                'Style#1:1': { type: 'VARIANT', value: 'Text' },
                'Label#1:2': { type: 'TEXT', value: 'Get Started' },
              },
              absoluteBoundingBox: { x: 1100, y: 64, width: 140, height: 44 },
            },
            {
              id: '12:104',
              name: 'Static Badge',
              type: 'FRAME',
              absoluteBoundingBox: { x: 700, y: 64, width: 80, height: 24 },
              layoutMode: 'HORIZONTAL',
              itemSpacing: 4,
              paddingTop: 4,
              paddingRight: 8,
              paddingBottom: 4,
              paddingLeft: 8,
              children: [],
            },
          ],
        },
        {
          id: '12:105',
          name: 'Sidebar',
          type: 'FRAME',
          absoluteBoundingBox: { x: 64, y: 272, width: 280, height: 500 },
          children: [],
        },
        {
          id: '12:106',
          name: 'Desktop Helper',
          type: 'FRAME',
          visible: true,
          absoluteBoundingBox: { x: 64, y: 780, width: 200, height: 20 },
        },
        {
          id: '12:107',
          name: 'Always Hidden Layer',
          type: 'FRAME',
          visible: false,
          absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 20 },
        },
      ],
    };

    const mobileDoc: RawSceneNode = {
      id: '12:300',
      name: 'Mobile',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 375, height: 900 },
      layoutMode: 'VERTICAL',
      itemSpacing: 16,
      paddingTop: 20,
      paddingRight: 16,
      paddingBottom: 20,
      paddingLeft: 16,
      children: [
        {
          id: '12:301',
          name: 'Hero',
          type: 'FRAME',
          absoluteBoundingBox: { x: 16, y: 20, width: 343, height: 260 },
          layoutMode: 'VERTICAL',
          itemSpacing: 12,
          paddingTop: 16,
          paddingRight: 16,
          paddingBottom: 16,
          paddingLeft: 16,
          primaryAxisAlignItems: 'MIN',
          counterAxisAlignItems: 'MIN',
          minWidth: 320,
          maxWidth: null,
          layoutSizingHorizontal: 'FILL',
          children: [
            {
              id: '12:302',
              name: 'Heading',
              type: 'TEXT',
              characters: 'Build Faster Together',
              absoluteBoundingBox: { x: 32, y: 36, width: 311, height: 64 },
              style: {
                fontFamily: 'Inter',
                fontSize: 24,
                lineHeightPx: 32,
                fontWeight: 600,
                textAlignHorizontal: 'CENTER',
              },
            },
            {
              id: '12:303',
              name: 'Primary Action',
              type: 'INSTANCE',
              componentId: '5:2',
              componentProperties: {
                'Style#1:1': { type: 'VARIANT', value: 'Icon' },
                'Label#1:2': { type: 'TEXT', value: 'Go' },
              },
              absoluteBoundingBox: { x: 32, y: 112, width: 44, height: 44 },
            },
            {
              id: '12:304',
              name: 'Static Badge',
              type: 'FRAME',
              // sub-pixel jitter (80.4 vs 80) must NOT emit a spurious width delta
              absoluteBoundingBox: { x: 32, y: 168, width: 80.4, height: 24 },
              layoutMode: 'HORIZONTAL',
              itemSpacing: 4,
              paddingTop: 4,
              paddingRight: 8,
              paddingBottom: 4,
              paddingLeft: 8,
              children: [],
            },
          ],
        },
        {
          id: '12:306',
          name: 'Desktop Helper',
          type: 'FRAME',
          visible: false,
          absoluteBoundingBox: { x: 16, y: 300, width: 200, height: 20 },
        },
        {
          id: '12:307',
          name: 'Always Hidden Layer',
          type: 'FRAME',
          visible: false,
          absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 20 },
        },
        {
          id: '12:308',
          name: 'Mobile Bottom Bar',
          type: 'FRAME',
          absoluteBoundingBox: { x: 0, y: 840, width: 375, height: 60 },
        },
      ],
    };

    const setNames = new Map([['4:1', 'Button']]);
    const components = {
      '5:1': { key: 'k1', name: 'Style=Text', componentSetId: '4:1' },
      '5:2': { key: 'k2', name: 'Style=Icon', componentSetId: '4:1' },
    };

    const frames: BreakpointFrameInput[] = [
      { id: '12:100', name: 'Desktop', width: 1440, height: 900, document: desktopDoc, components, setNames },
      { id: '12:300', name: 'Mobile', width: 375, height: 900, document: mobileDoc, components, setNames },
    ];

    const res = diffBreakpoints(frames, { fileKey: FILE, maxDepth: 5 });

    expect(res.breakpoints).toEqual([
      { key: 'Desktop (1440)', node_id: '12:100', name: 'Desktop', width: 1440, height: 900, figma_url: 'https://www.figma.com/design/AbCdEf012345/?node-id=12-100' },
      { key: 'Mobile (375)', node_id: '12:300', name: 'Mobile', width: 375, height: 900, figma_url: 'https://www.figma.com/design/AbCdEf012345/?node-id=12-300' },
    ]);

    // Unchanged Static Badge and Always Hidden Layer must NOT appear in deltas
    expect(res.deltas.find((d) => d.name === 'Static Badge')).toBeUndefined();
    expect(res.deltas.find((d) => d.name === 'Always Hidden Layer')).toBeUndefined();
    expect(res.summary.unchanged_nodes).toBe(1);

    // Hero: auto-layout axis (row -> col), padding, gap, alignment, width, minW, maxW
    const hero = res.deltas.find((d) => d.path === 'Hero');
    expect(hero).toBeDefined();
    expect(hero!.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-101');
    expect(hero!.figma_urls).toEqual({
      'Desktop (1440)': 'https://www.figma.com/design/AbCdEf012345/?node-id=12-101',
      'Mobile (375)': 'https://www.figma.com/design/AbCdEf012345/?node-id=12-301',
    });
    expect(hero!.changes).toEqual({
      axis: { 'Desktop (1440)': 'row', 'Mobile (375)': 'col' },
      padding: { 'Desktop (1440)': '24 24 24 24', 'Mobile (375)': '16 16 16 16' },
      gap: { 'Desktop (1440)': 24, 'Mobile (375)': 12 },
      primaryAlign: { 'Desktop (1440)': 'SPACE_BETWEEN', 'Mobile (375)': 'MIN' },
      counterAlign: { 'Desktop (1440)': 'CENTER', 'Mobile (375)': 'MIN' },
      width: { 'Desktop (1440)': 1312, 'Mobile (375)': 343 },
      minW: { 'Desktop (1440)': 960, 'Mobile (375)': 320 },
      maxW: { 'Desktop (1440)': 1312, 'Mobile (375)': null },
    });

    // Heading: typography + width
    const heading = res.deltas.find((d) => d.path === 'Hero / Heading');
    expect(heading!.changes).toEqual({
      width: { 'Desktop (1440)': 600, 'Mobile (375)': 311 },
      fontSize: { 'Desktop (1440)': 36, 'Mobile (375)': 24 },
      lineHeightPx: { 'Desktop (1440)': 44, 'Mobile (375)': 32 },
      fontWeight: { 'Desktop (1440)': 700, 'Mobile (375)': 600 },
      textAlign: { 'Desktop (1440)': 'LEFT', 'Mobile (375)': 'CENTER' },
    });

    // Primary Action: component/variant swap (Text button -> Icon button)
    const action = res.deltas.find((d) => d.path === 'Hero / Primary Action');
    expect(action!.changes.component).toEqual({
      'Desktop (1440)': { set: 'Button', name: 'Style=Text', id: '5:1', props: { Style: 'Text' } },
      'Mobile (375)': { set: 'Button', name: 'Style=Icon', id: '5:2', props: { Style: 'Icon' } },
    });

    // Visibility changes: explicit hidden toggle + absent-on-mobile + mobile-only addition
    const helper = res.deltas.find((d) => d.name === 'Desktop Helper');
    expect(helper!.changes).toEqual({
      visibility: { 'Desktop (1440)': 'visible', 'Mobile (375)': 'hidden' },
    });

    const sidebar = res.deltas.find((d) => d.name === 'Sidebar');
    expect(sidebar!.changes).toEqual({
      visibility: { 'Desktop (1440)': 'visible', 'Mobile (375)': 'absent' },
    });
    expect(sidebar!.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-105');

    const bottomBar = res.deltas.find((d) => d.name === 'Mobile Bottom Bar');
    expect(bottomBar!.changes).toEqual({
      visibility: { 'Desktop (1440)': 'absent', 'Mobile (375)': 'visible' },
    });
    expect(bottomBar!.figma_url).toBe('https://www.figma.com/design/AbCdEf012345/?node-id=12-308');
  });

  it('matches nodes across 3 breakpoints by stripped breakpoint name, component set, text, and groups non-desktop additions', () => {
    const mkFrame = (
      id: string,
      name: string,
      w: number,
      children: RawSceneNode[],
    ): BreakpointFrameInput => ({
      id,
      name,
      width: w,
      document: {
        id,
        name,
        type: 'FRAME',
        absoluteBoundingBox: { x: 0, y: 0, width: w, height: 800 },
        children,
      },
      components: {
        '5:1': { key: 'k1', name: 'Kind=Text', componentSetId: '4:1' },
        '5:2': { key: 'k2', name: 'Kind=Icon', componentSetId: '4:1' },
      },
      setNames: new Map([['4:1', 'ActionButton']]),
    });

    const desktop = mkFrame('1:1', 'Desktop', 1440, [
      {
        id: '1:2', name: 'Banner Desktop', type: 'FRAME', layoutMode: 'HORIZONTAL', itemSpacing: 24,
        absoluteBoundingBox: { x: 0, y: 0, width: 1200, height: 100 },
        children: [
          { id: '1:3', name: 'Title Layer A', type: 'TEXT', characters: 'Spring Sale', style: { fontSize: 32 }, absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 40 } },
          { id: '1:4', name: 'Text CTA', type: 'INSTANCE', componentId: '5:1', absoluteBoundingBox: { x: 320, y: 0, width: 120, height: 40 } },
        ],
      },
    ]);
    const tablet = mkFrame('2:1', 'Tablet', 768, [
      {
        id: '2:2', name: 'Banner Tablet', type: 'FRAME', layoutMode: 'HORIZONTAL', itemSpacing: 16,
        absoluteBoundingBox: { x: 0, y: 0, width: 720, height: 100 },
        children: [
          { id: '2:3', name: 'Title Layer B', type: 'TEXT', characters: 'Spring Sale', style: { fontSize: 28 }, absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 36 } },
          { id: '2:4', name: 'Icon CTA', type: 'INSTANCE', componentId: '5:2', absoluteBoundingBox: { x: 320, y: 0, width: 40, height: 40 } },
        ],
      },
      {
        id: '2:9', name: 'Drawer Toggle', type: 'FRAME',
        absoluteBoundingBox: { x: 0, y: 0, width: 40, height: 40 },
      },
    ]);
    const mobile = mkFrame('3:1', 'Mobile', 375, [
      {
        id: '3:2', name: 'Banner Mobile', type: 'FRAME', layoutMode: 'VERTICAL', itemSpacing: 12,
        absoluteBoundingBox: { x: 0, y: 0, width: 343, height: 140 },
        children: [
          { id: '3:3', name: 'Title Layer C', type: 'TEXT', characters: 'Spring Sale', style: { fontSize: 22 }, absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 28 } },
          { id: '3:4', name: 'Icon CTA', type: 'INSTANCE', componentId: '5:2', absoluteBoundingBox: { x: 0, y: 40, width: 40, height: 40 } },
        ],
      },
      {
        id: '3:9', name: 'Drawer Toggle', type: 'FRAME',
        absoluteBoundingBox: { x: 0, y: 0, width: 32, height: 32 },
      },
    ]);

    const res = diffBreakpoints([desktop, tablet, mobile], { fileKey: FILE, maxDepth: 5 });

    // Stripped breakpoint name matches Banner Desktop/Tablet/Mobile into one node
    const banner = res.deltas.find((d) => d.name === 'Banner Desktop');
    expect(banner!.changes.axis).toEqual({ 'Desktop (1440)': 'row', 'Tablet (768)': 'row', 'Mobile (375)': 'col' });
    expect(banner!.changes.gap).toEqual({ 'Desktop (1440)': 24, 'Tablet (768)': 16, 'Mobile (375)': 12 });

    // Matched by identical text content despite different layer names
    const title = res.deltas.find((d) => d.name === 'Title Layer A');
    expect(title!.changes.fontSize).toEqual({ 'Desktop (1440)': 32, 'Tablet (768)': 28, 'Mobile (375)': 22 });

    // Matched by shared component set despite Text CTA vs Icon CTA naming
    const cta = res.deltas.find((d) => d.name === 'Text CTA');
    expect(cta!.changes.component).toEqual({
      'Desktop (1440)': { set: 'ActionButton', name: 'Kind=Text', id: '5:1' },
      'Tablet (768)': { set: 'ActionButton', name: 'Kind=Icon', id: '5:2' },
      'Mobile (375)': { set: 'ActionButton', name: 'Kind=Icon', id: '5:2' },
    });

    // Drawer Toggle (absent on Desktop, visible on Tablet & Mobile) grouped into ONE delta row with width change
    const toggles = res.deltas.filter((d) => d.name === 'Drawer Toggle');
    expect(toggles).toHaveLength(1);
    expect(toggles[0].changes).toEqual({
      visibility: { 'Desktop (1440)': 'absent', 'Tablet (768)': 'visible', 'Mobile (375)': 'visible' },
      width: { 'Tablet (768)': 40, 'Mobile (375)': 32 },
    });
  });

  it('disambiguates repeated same-named siblings in path labels and reports depth truncation honestly', () => {
    const mkCards = (prefix: string, widths: [number, number]): RawSceneNode => ({
      id: `${prefix}:0`,
      name: `Frame ${prefix}`,
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: widths[0] + widths[1], height: 200 },
      children: [
        {
          id: `${prefix}:1`, name: 'Card', type: 'FRAME',
          absoluteBoundingBox: { x: 0, y: 0, width: widths[0], height: 100 },
          children: [{ id: `${prefix}:10`, name: 'Deep', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 50, height: 20 } }],
        },
        {
          id: `${prefix}:2`, name: 'Card', type: 'FRAME',
          absoluteBoundingBox: { x: 0, y: 110, width: widths[1], height: 100 },
        },
      ],
    });

    const res = diffBreakpoints(
      [
        { id: '1:0', name: 'Desktop', width: 1000, document: mkCards('1', [600, 400]) },
        { id: '2:0', name: 'Mobile', width: 640, document: mkCards('2', [320, 320]) },
      ],
      { fileKey: FILE, maxDepth: 1 },
    );

    expect(res.deltas.map((d) => d.path)).toContain('Card[0]');
    expect(res.deltas.map((d) => d.path)).toContain('Card[1]');
    expect(res.summary.truncated_nodes).toBe(1);
    expect(res.truncation_note).toContain('beyond depth 1');
  });
});

describe('diff_breakpoints MCP tool', () => {
  const desktop: RawSceneNode = {
    id: '12:100',
    name: 'Desktop',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 900 },
    layoutMode: 'HORIZONTAL',
    itemSpacing: 24,
    fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:1' } } }],
    children: [],
  };
  const mobile: RawSceneNode = {
    id: '12:300',
    name: 'Mobile',
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 375, height: 900 },
    layoutMode: 'VERTICAL',
    itemSpacing: 12,
    fills: [{ type: 'SOLID', color: { r: 0.95, g: 0.95, b: 0.95 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:2' } } }],
    children: [],
  };

  it('defaults include_variables to false (skips variables stage) and batches all frames in one call', async () => {
    const getNodesRaw = vi.fn(async () => ({
      nodes: { '12:100': { document: desktop }, '12:300': { document: mobile } },
    }));
    const getVariablesLocal = vi.fn(async () => { throw new Error('must not be called when include_variables defaults to false'); });

    const { server, callParsed } = makeFakeMcpServer();
    const deps: ToolDeps = {
      buildApi: () => withFrameRaw({ getNodesRaw, getVariablesLocal }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
      maxResultChars: 40000,
    };
    registerDiffBreakpointsTool(server, deps);

    const res = await callParsed('diff_breakpoints', {
      file: `https://www.figma.com/design/${FILE}/Responsive-Kit`,
      node_ids: ['12-100', '12-300'],
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(res.isError).toBeFalsy();
    expect(getNodesRaw).toHaveBeenCalledTimes(1);
    expect(getNodesRaw).toHaveBeenCalledWith(FILE, ['12:100', '12:300'], 6); // default depth 5 + 1 peek
    expect(getVariablesLocal).not.toHaveBeenCalled();
    expect(out.file).toBe(FILE);
    expect(out.deltas[0].figma_url).toBe(`https://www.figma.com/design/${FILE}/?node-id=12-100`);
    expect(out.deltas[0].changes.axis).toEqual({ 'Desktop (1440)': 'row', 'Mobile (375)': 'col' });
    expect(out.deltas[0].changes.fillToken).toBeUndefined();
  });

  it('resolves fillToken deltas when include_variables:true and degrades cleanly on non-rate-limit variable errors', async () => {
    const getNodesRaw = vi.fn(async () => ({
      nodes: { '12:100': { document: desktop }, '12:300': { document: mobile } },
    }));
    const getVariablesLocal = vi.fn(async () => ({
      meta: {
        variableCollections: { 'VC:1': { id: 'VC:1', name: 'Surface', defaultModeId: 'm1', modes: [{ modeId: 'm1', name: 'Default' }] } },
        variables: {
          'V:1': { id: 'V:1', name: 'surface/canvas', resolvedType: 'COLOR' as const, variableCollectionId: 'VC:1', valuesByMode: { m1: { r: 1, g: 1, b: 1 } } },
          'V:2': { id: 'V:2', name: 'surface/mobile', resolvedType: 'COLOR' as const, variableCollectionId: 'VC:1', valuesByMode: { m1: { r: 0.95, g: 0.95, b: 0.95 } } },
        },
      },
    }));

    const { server, callParsed } = makeFakeMcpServer();
    registerDiffBreakpointsTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw, getVariablesLocal }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });

    const res = await callParsed('diff_breakpoints', {
      file: FILE,
      node_ids: ['12:100', '12:300'],
      include_variables: true,
    });
    const out = JSON.parse(res.content[0].text as string);

    expect(getVariablesLocal).toHaveBeenCalledTimes(1);
    expect(out.deltas[0].changes.fillToken).toEqual({
      'Desktop (1440)': 'surface/canvas',
      'Mobile (375)': 'surface/mobile',
    });

    // Degraded variables fetch fails soft
    const degServer = makeFakeMcpServer();
    registerDiffBreakpointsTool(degServer.server, {
      buildApi: () => withFrameRaw({
        getNodesRaw,
        getVariablesLocal: vi.fn(async () => { throw new FigmaApiError('forbidden', 403, 'plan'); }),
      }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });
    const degOut = JSON.parse((await degServer.callParsed('diff_breakpoints', {
      file: FILE,
      node_ids: ['12:100', '12:300'],
      include_variables: true,
    })).content[0].text as string);
    expect(degOut.degraded_stages).toHaveLength(1);
    expect(degOut.degraded_stages[0].stage).toBe('variables');
  });

  it('handles partial missing frames, throws when <2 resolve, and clamps oversized delta lists', async () => {
    const getNodesRaw = vi.fn(async () => ({
      nodes: { '12:100': { document: desktop }, '12:300': { document: mobile }, '12:999': null },
    }));

    const { server, callParsed } = makeFakeMcpServer();
    registerDiffBreakpointsTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
      maxResultChars: 40000,
    });

    const partial = JSON.parse((await callParsed('diff_breakpoints', {
      file: FILE,
      node_ids: ['12:100', '12:300', '12:999'],
    })).content[0].text as string);
    expect(partial.missing_node_ids).toEqual(['12:999']);
    expect(partial.breakpoints).toHaveLength(2);

    const failServer = makeFakeMcpServer();
    registerDiffBreakpointsTool(failServer.server, {
      buildApi: () => withFrameRaw({
        getNodesRaw: vi.fn(async () => ({ nodes: { '12:100': { document: desktop }, '12:999': null } })),
      }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
    });
    const failed = await failServer.callParsed('diff_breakpoints', {
      file: FILE,
      node_ids: ['12:100', '12:999'],
    });
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toContain('at least 2 resolved frames');

    // Schema enforces 2..4 node_ids
    await expect(callParsed('diff_breakpoints', { file: FILE, node_ids: ['12:100'] })).rejects.toThrow();
    await expect(callParsed('diff_breakpoints', { file: FILE, node_ids: ['1:1', '1:2', '1:3', '1:4', '1:5'] })).rejects.toThrow();
  });

  it('clamps oversized delta output cleanly under a tight budget', async () => {
    const manyKidsA: RawSceneNode[] = Array.from({ length: 15 }, (_, i) => ({
      id: `1:${i + 10}`, name: `Row ${i}`, type: 'FRAME', layoutMode: 'HORIZONTAL', itemSpacing: 20,
      absoluteBoundingBox: { x: 0, y: i * 40, width: 1200, height: 32 },
    }));
    const manyKidsB: RawSceneNode[] = Array.from({ length: 15 }, (_, i) => ({
      id: `2:${i + 10}`, name: `Row ${i}`, type: 'FRAME', layoutMode: 'VERTICAL', itemSpacing: 8,
      absoluteBoundingBox: { x: 0, y: i * 40, width: 340, height: 64 },
    }));
    const getNodesRaw = vi.fn(async () => ({
      nodes: {
        '1:1': { document: { ...desktop, id: '1:1', children: manyKidsA } },
        '2:1': { document: { ...mobile, id: '2:1', children: manyKidsB } },
      },
    }));

    const { server, callParsed } = makeFakeMcpServer();
    registerDiffBreakpointsTool(server, {
      buildApi: () => withFrameRaw({ getNodesRaw }) as FigmaApi,
      defaultToken: 'figd_test',
      logger,
      maxResultChars: 2000,
    });

    const res = await callParsed('diff_breakpoints', { file: FILE, node_ids: ['1:1', '2:1'] });
    const text = res.content[0].text as string;
    const out = JSON.parse(text);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(out.result_truncated).toBe(true);
    expect(out.omitted_deltas).toBeGreaterThan(0);
    expect(out.deltas.length).toBeGreaterThan(0);
  });
});
