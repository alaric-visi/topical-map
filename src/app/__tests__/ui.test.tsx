import './setup';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';
import TopicalMapBuilder from '../TopicalMapBuilder';
import { useMapStore, useUiStore, STORAGE_KEY, LEGACY_KEY, BACKUP_KEY } from '../store';
import { createDoc } from '../model';
import { EMPTY_FILTERS, docFromOutline } from '../tree-ops';
import { encodeShareHash } from '../io';
import { resetAiClient } from '../ai';

const tick = (ms = 20) => act(() => new Promise(r => setTimeout(r, ms)));
const doc = () => useMapStore.getState().doc;
const titles = (ids = doc().rootIds): unknown => ids.map(id => [doc().nodes[id].title, titles(doc().nodes[id].childIds)]);
const row = (title: string) => screen.getAllByRole('treeitem').find(r => r.getAttribute('aria-label')?.startsWith(title + '.'))!;
const key = (k: string, opts: Record<string, unknown> = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...opts });
const openTab = (panel: HTMLElement, name: RegExp) => fireEvent.click(within(panel).getByRole('tab', { name }));

function reset() {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  useMapStore.setState({ doc: createDoc() });
  useMapStore.temporal.getState().clear();
  useUiStore.setState({ selectedId: null, editingId: null, panelOpen: false, pending: null, view: 'outline', colorBy: 'intent', collapsed: {}, filters: EMPTY_FILTERS, toasts: [], saveFailed: false, mapFocus: null, dialog: null, mapSize: 'medium', generation: null, busy: {}, ai: null });
  resetAiClient();
}

async function generate(k: string) {
  fireEvent.change(screen.getByLabelText('Seed keyword'), { target: { value: k } });
  fireEvent.click(screen.getByText('Generate map'));
  await tick(60);
}

beforeEach(reset);
afterEach(cleanup);

describe('generation and stats', () => {
  it('builds a map from an example, names the map, and refuses duplicates', async () => {
    render(<TopicalMapBuilder />);
    fireEvent.click(screen.getByText('espresso machines'));
    await tick(60);
    expect(screen.getByText('1 pillar, 4 clusters, 13 articles')).toBeTruthy();
    expect(doc().name).toBe('espresso machines');
    expect(doc().centralEntity).toBe('espresso machines');
    await generate('Espresso Machines');
    expect(screen.getByText(/already in your map/)).toBeTruthy();
    expect(doc().rootIds).toHaveLength(1);
  });
});

describe('outline keyboard model', () => {
  it('navigates, adds topics by typing, indents with Tab, and finishes with Escape', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    const pillar = row('tea');
    pillar.focus();
    fireEvent.click(pillar);
    key('ArrowDown');
    await tick();
    expect(useUiStore.getState().selectedId).toBe(doc().nodes[doc().rootIds[0]].childIds[0]);
    key('ArrowLeft'); // collapses the expanded cluster first
    await tick();
    expect(useUiStore.getState().collapsed[doc().nodes[doc().rootIds[0]].childIds[0]]).toBe(true);
    key('ArrowLeft'); // then moves to the parent
    await tick();
    expect(useUiStore.getState().selectedId).toBe(doc().rootIds[0]);
    key('ArrowLeft'); // and collapses it
    await tick();
    expect(useUiStore.getState().collapsed[doc().rootIds[0]]).toBe(true);
    key('Enter'); // new pillar below
    await tick();
    let input = screen.getByLabelText('New pillar topic');
    fireEvent.change(input, { target: { value: 'Coffee' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    input = screen.getByLabelText('New pillar topic');
    fireEvent.keyDown(input, { key: 'Tab' });
    await tick();
    input = screen.getByLabelText('New cluster topic');
    fireEvent.change(input, { target: { value: 'Brewing' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    input = screen.getByLabelText('New cluster topic');
    fireEvent.keyDown(input, { key: 'Tab' });
    await tick();
    input = screen.getByLabelText('New supporting topic');
    fireEvent.change(input, { target: { value: 'French press' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    await tick();
    expect(screen.queryByLabelText(/^New .* topic$/)).toBeNull();
    expect((titles() as unknown[])[1]).toEqual(['Coffee', [['Brewing', [['French press', []]]]]]);
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^French press\./);
  });

  it('moves with Alt+arrows, explains blocked moves, and deletes with a working Undo', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    const p = doc().rootIds[0];
    const [c1, c2] = doc().nodes[p].childIds;
    row('How to Use Tea').focus();
    fireEvent.click(row('How to Use Tea'));
    key('ArrowUp', { altKey: true });
    await tick();
    expect(doc().nodes[p].childIds.slice(0, 2)).toEqual([c2, c1]);
    key('ArrowRight', { altKey: true }); // first sibling now: nothing to indent under
    await tick();
    expect(screen.getByText(/Can’t indent/)).toBeTruthy();
    key('Delete');
    await tick();
    expect(doc().nodes[c2]).toBeUndefined();
    expect(screen.getByText('Deleted “How to Use Tea” and 4 topics under it.')).toBeTruthy();
    fireEvent.click(screen.getByText('Undo'));
    await tick();
    expect(doc().nodes[p].childIds[0]).toBe(c2);
    expect(doc().nodes[c2].childIds).toHaveLength(4);
  });

  it('renames with F2 and supports undo and redo buttons', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    row('tea').focus();
    fireEvent.click(row('tea'));
    key('F2');
    const input = screen.getByLabelText('Topic title');
    fireEvent.change(input, { target: { value: 'Tea guide' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(doc().nodes[doc().rootIds[0]].title).toBe('Tea guide');
    fireEvent.click(screen.getByLabelText('Undo'));
    expect(doc().nodes[doc().rootIds[0]].title).toBe('tea');
    fireEvent.click(screen.getByLabelText('Redo'));
    expect(doc().nodes[doc().rootIds[0]].title).toBe('Tea guide');
  });

  it('pastes an indented outline after the selected topic', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    row('tea').focus();
    fireEvent.click(row('tea'));
    fireEvent.paste(screen.getByRole('tree'), { clipboardData: { getData: () => 'Coffee\n  Beans\n  Brewing\nCocoa' } });
    await tick();
    expect((titles() as unknown[]).slice(1)).toEqual([['Coffee', [['Beans', []], ['Brewing', []]]], ['Cocoa', []]]);
    expect(screen.getByText('Added 4 topics from the clipboard.')).toBeTruthy();
  });

  it('filters by search and keeps ancestors for context', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    fireEvent.change(screen.getByLabelText('Search topics and keywords'), { target: { value: 'mistakes' } });
    await tick();
    const rows = screen.getAllByRole('treeitem').map(r => r.getAttribute('aria-label')!.split('.')[0]);
    expect(rows).toEqual(['tea', 'How to Use Tea', 'Common Tea Mistakes']);
    expect(row('tea').querySelector('button[aria-label^="Drag"]')?.getAttribute('title')).toMatch(/Clear search/);
  });
});

describe('detail panel', () => {
  it('edits fields, saves on blur, and saves a half-typed field when switching topics', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    fireEvent.click(row('What Is Tea'));
    const panel = screen.getByRole('complementary', { name: 'Topic details' });
    openTab(panel, /^SEO/);
    const kw = within(panel).getByLabelText('Target keyword');
    fireEvent.focus(kw);
    fireEvent.change(kw, { target: { value: 'what is tea' } });
    fireEvent.blur(kw);
    const id = doc().nodes[doc().rootIds[0]].childIds[0];
    expect(doc().nodes[id].targetKeyword).toBe('what is tea');
    openTab(panel, /^Details/);
    fireEvent.click(within(panel).getByText('Use “what-is-tea”'));
    expect(doc().nodes[id].slug).toBe('what-is-tea');
    fireEvent.change(within(panel).getByLabelText('Status'), { target: { value: 'writing' } });
    expect(doc().nodes[id].status).toBe('writing');
    const notes = within(panel).getByLabelText('Notes');
    fireEvent.focus(notes);
    fireEvent.change(notes, { target: { value: 'Half typed' } });
    fireEvent.click(row('History of Tea'));
    await tick();
    expect(doc().nodes[id].notes).toBe('Half typed');
    expect(within(screen.getByRole('complementary')).getByLabelText('Title')).toHaveProperty('value', 'History of Tea');
  });

  it('edits map settings when nothing is selected', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByText('Map settings'));
    const panel = screen.getByRole('complementary', { name: 'Map settings' });
    const ctx = within(panel).getByLabelText('About your site (source context)');
    fireEvent.focus(ctx);
    fireEvent.change(ctx, { target: { value: 'A tea shop selling loose-leaf tea in the UK' } });
    fireEvent.blur(ctx);
    expect(doc().sourceContext).toBe('A tea shop selling loose-leaf tea in the UK');
  });
});

describe('storage, import, export and sharing', () => {
  it('saves to v2 storage and migrates Phase 0 data once', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).state.doc.rootIds).toHaveLength(1);
    cleanup();
    reset();
    localStorage.removeItem(STORAGE_KEY); // a first visit after Phase 0 has only the v1 key
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ version: 1, hasGenerated: true, nodes: [{ id: 'a', title: 'Old pillar', contentType: 'pillar', intent: 'commercial', children: [{ id: 'b', title: 'Old cluster', contentType: 'cluster', intent: 'informational', children: [] }] }] }));
    await useMapStore.persist.rehydrate();
    expect(titles()).toEqual([['Old pillar', [['Old cluster', []]]]]);
    expect(doc().nodes[doc().rootIds[0]].intent).toBe('commercial');
  });

  it('keeps unreadable stored data instead of overwriting it', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { doc: { nonsense: true } }, version: 2 }));
    await useMapStore.persist.rehydrate();
    expect(localStorage.getItem('topical-map-builder:unreadable')).toContain('nonsense');
  });

  it('imports pasted text in add and replace modes, keeping a backup', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    fireEvent.click(screen.getByText('Import'));
    fireEvent.click(screen.getByText('Topics or an outline…'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Paste here'), { target: { value: 'Coffee\n  Beans' } });
    expect(within(dialog).getByText('Found 2 topics (outline).')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(doc().rootIds).toHaveLength(2);
    fireEvent.click(screen.getByText('Import'));
    fireEvent.click(screen.getByText('Topics or an outline…'));
    const d2 = screen.getByRole('dialog');
    fireEvent.change(within(d2).getByLabelText('Paste here'), { target: { value: 'title,level\nCocoa,1\nHot chocolate,2' } });
    fireEvent.click(within(d2).getByLabelText(/Replace it/));
    fireEvent.click(within(d2).getByRole('button', { name: 'Replace map' }));
    expect(titles()).toEqual([['Cocoa', [['Hot chocolate', []]]]]);
    expect(JSON.parse(localStorage.getItem(BACKUP_KEY)!).doc.rootIds).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(doc().rootIds).toHaveLength(2);
  });

  it('exports CSV with a file name from the map', async () => {
    const names: string[] = [];
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    render(<TopicalMapBuilder />);
    await generate('content marketing');
    fireEvent.click(screen.getByText('Export'));
    fireEvent.click(screen.getByText('CSV (spreadsheets)'));
    expect(names[0]).toMatch(/^topical-map-content-marketing-\d{4}-\d{2}-\d{2}\.csv$/);
    spy.mockRestore();
  });

  it('opens a shared link: loads straight in when empty, asks first when a map exists', async () => {
    const shared = docFromOutline([{ title: 'Shared pillar', children: [{ title: 'Shared cluster', children: [] }] }], { name: 'Their map' });
    window.history.replaceState(null, '', '/#' + encodeShareHash(shared));
    render(<TopicalMapBuilder />);
    await tick();
    expect(titles()).toEqual([['Shared pillar', [['Shared cluster', []]]]]);
    expect(window.location.hash).toBe('');
    cleanup();
    reset();
    useMapStore.setState({ doc: docFromOutline([{ title: 'Mine', children: [] }]) });
    window.history.replaceState(null, '', '/#' + encodeShareHash(shared));
    render(<TopicalMapBuilder />);
    await tick();
    const dialog = screen.getByRole('dialog', { name: 'Open “Their map”?' });
    fireEvent.click(within(dialog).getByText('Add to my map'));
    expect((titles() as unknown[]).map(t => (t as unknown[])[0])).toEqual(['Mine', 'Shared pillar']);
  });

  it('shows the keyboard shortcuts on ?', async () => {
    render(<TopicalMapBuilder />);
    fireEvent.keyDown(document.body, { key: '?' });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
  });
});

describe('map view', () => {
  it('draws every topic around the central entity and opens details on click', async () => {
    render(<TopicalMapBuilder />);
    await generate('tea');
    fireEvent.click(screen.getByRole('tab', { name: 'Map' }));
    await screen.findByLabelText('Colour by');
    const nodes = document.querySelectorAll('[data-map-id]');
    expect(nodes).toHaveLength(18);
    fireEvent.change(screen.getByLabelText('Colour by'), { target: { value: 'status' } });
    expect(screen.getByLabelText('Colour key').textContent).toContain('Needs refresh');
    const target = Array.from(nodes).find(n => n.querySelector('title')?.textContent === 'Best Tea Tools')!;
    // Dragging a topic moves it without opening it; a press and release opens it.
    const before = target.getAttribute('transform');
    fireEvent.pointerDown(target, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(target, { clientX: 40, clientY: 0 });
    fireEvent.pointerUp(target);
    expect(target.getAttribute('transform')).not.toBe(before);
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.pointerDown(target, { button: 0 });
    fireEvent.pointerUp(target);
    expect(screen.getByRole('complementary', { name: 'Topic details' })).toBeTruthy();
    expect(within(screen.getByRole('complementary')).getByLabelText('Title')).toHaveProperty('value', 'Best Tea Tools');
  });
});
