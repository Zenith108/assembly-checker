import test from 'node:test';
import assert from 'node:assert/strict';
import { makePart, makeGroup } from '../src/model.js';
import { historyReducer, newDocument, parseProject, serializeProject, startHistory } from '../src/project.js';
import { arrayCopies, placePart, surfacePose, worldBounds } from '../src/placement.js';
import * as THREE from 'three';

test('Projects persist modifiers, swept port settings, hierarchy and contact policy', () => {
  const group = makeGroup('assembly', 'PCB');
  const part = makePart('box', { parentId: group.id, modifiers: { level: 2, smooth: true } });
  const port = makePart('usbC', { params: { travel: 5, margin: 0.35 } });
  const doc = { ...newDocument([group, part, port], '工程'), includeTouch: true };
  const loaded = parseProject(serializeProject(doc));
  assert.equal(loaded.parts[1].modifiers.level, part.modifiers.level);
  assert.equal(loaded.parts[1].modifiers.smooth, true);
  assert.equal(loaded.parts[2].params.d, 30);
  assert.equal(loaded.parts[2].params.travel, 5);
  assert.equal(loaded.includeTouch, true);
  assert.equal(loaded.title, '工程');
});

test('Original three-shape project JSON retains IDs, hierarchy and defaults', () => {
  const legacy = JSON.stringify({
    version: 3, unit: 'mm', parts: [
      { id: 'body', name: 'body', kind: 'box', params: { w: 70, h: 8, d: 140 }, position: [0,4,0], rotation: [0,0,0], scale: [1,1,1] },
      { id: 'plug', name: 'plug', kind: 'clearance', params: { w: 12, h: 7, d: 30 }, position: [0,4,0], rotation: [0,0,0], scale: [1,1,1] },
    ],
  });
  const { parts } = parseProject(legacy);
  assert.equal(parts[0].id, 'body');
  assert.equal(parts[1].params.margin, 0);
  assert.equal(parts[1].parentId, null);
  assert.throws(() => parseProject('{'), SyntaxError);
  assert.throws(() => parseProject(JSON.stringify({ version: 4, unit: 'inch', parts: [] })), /毫米/);
  assert.throws(() => parseProject(JSON.stringify({ version: 99, parts: [] })), /较新/);
});

test('Reject broken model identities, links, cycles and triangle arrays', () => {
  const group = makeGroup('assembly', 'root');
  const leaf = makePart('box', { parentId: group.id });
  assert.throws(() => parseProject(JSON.stringify({ parts: [{ ...leaf }, { ...leaf }] })), /重复/);
  assert.throws(() => parseProject(JSON.stringify({ parts: [{ ...leaf, parentId: 'gone' }] })), /层级/);
  assert.throws(() => parseProject(JSON.stringify({ parts: [
    { ...group, parentId: 'child' }, { ...leaf, id: 'child' },
  ] })), /循环/);
  assert.throws(() => parseProject(JSON.stringify({ parts: [{
    ...makePart('imported'), params: { positions: [0,0,0,1,0,0,0,1] },
  }] })), /三角/);
});

test('Undo coalesces a drag, restores edits, redoes and limits the history', () => {
  const initial = startHistory(newDocument());
  const one = historyReducer(initial, { type: 'edit', patch: { parts: [makePart('box')] } });
  const twice = historyReducer(one, { type: 'edit', group: 'drag', patch: { title: 'A' } });
  const thrice = historyReducer(twice, { type: 'edit', group: 'drag', patch: { title: 'B' } });
  assert.equal(thrice.past.length, 2);
  const undo = historyReducer(thrice, { type: 'undo' });
  assert.equal(undo.doc.title, '未命名工程');
  assert.equal(undo.doc.parts.length, 1);
  assert.equal(historyReducer(undo, { type: 'redo' }).doc.title, 'B');
  let limited = initial;
  for (let i = 0; i < 70; i++) limited = historyReducer(limited, { type: 'edit', patch: { title: String(i) } });
  assert.equal(limited.past.length, 50);
});

test('Array copies preserve local transforms and parent links without duplicate names', () => {
  const root = makeGroup('assembly', 'root', { position: [2, 3, 4], rotation: [0, 0.5, 0] });
  const leaf = makePart('box', { name: 'plate', parentId: root.id, position: [5, 0, 0] });
  const result = arrayCopies([root, leaf], [root.id, leaf.id], 2, [12, 0, 0]);
  assert.deepEqual(result.selected.map((id) => result.parts.find((p) => p.id === id).position[0]), [14, 26]);
  assert.equal(result.parts.filter((p) => p.parentId && p.parentId !== root.id).length, 2);
  assert.equal(new Set(result.parts.map((p) => p.name)).size, result.parts.length);
});

test('Place ports flush on a face and surfaces aligned to any hit normal', () => {
  const panel = makePart('panel');
  const port = placePart('usbC', [panel], { target: panel });
  const bounds = worldBounds([panel, port]);
  assert.equal(bounds.max.z, 29);
  const pose = surfacePose(makePart('box'), new THREE.Vector3(3, 4, 5), new THREE.Vector3(0, 0, 1));
  assert.ok(Math.abs(pose.position[2] - 10) < 1e-9);
  assert.equal(placePart('box', []).name, '盒体');
});
