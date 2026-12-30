import test from 'node:test';
import assert from 'node:assert/strict';
import { makePart, makeGroup, runInterferenceCheck as check, demoParts } from '../src/model.js';

const at = (kind, x = 0, extras = {}) => makePart(kind, { position: [x, 0, 0], ...extras });
const hits = (a, b, includeTouch = false) => check([a, b], { includeTouch }).collidingIds.length !== 0;

test('Contact is optional and shallow overlap still counts at any angle', () => {
  const a = at('box');
  assert.equal(hits(a, at('box', 10)), false);
  assert.equal(hits(a, at('box', 10), true), true);
  assert.equal(hits(a, at('box', 9.999)), true);
  const rotation = [0, Math.PI / 4, 0];
  const rotated = { ...a, rotation };
  const b = at('box', 0, { rotation, position: [Math.sqrt(50), 0, -Math.sqrt(50)] });
  assert.equal(hits(rotated, b), false);
  assert.equal(hits(rotated, b, true), true);
});

test('A plug passes through a real opening and detects the rounded corners', () => {
  const square = at('panel', 0, { params: { corner: 0 } });
  const round = at('panel');
  assert.equal(hits(round, at('usbC')), false);
  assert.equal(hits(round, at('usbC', 0.8)), true);
  assert.equal(hits(square, at('usbC', 0.8)), false);
  assert.equal(hits(square, at('usbC', 1)), false);
  assert.equal(hits(square, at('usbC', 1), true), true);
  assert.equal(hits(square, at('usbC', 1.01)), true);
  assert.equal(hits(round, at('usbC', 0, { params: { margin: 1 } })), true);
});

test('Clearance sweep extends only along the rotated positive local Z axis', () => {
  const plug = at('usbC', 0, { rotation: [0, Math.PI / 2, 0], params: { travel: 10 } });
  assert.equal(hits(plug, at('box', 27)), true);
  assert.equal(hits(plug, at('box', -27)), false);
  assert.equal(hits(plug, at('clearance')), false);
});

test('Fully contained 0201 parts count, hollow centres do not', () => {
  const chip = at('component', 0, { params: { w: 0.6, h: 0.3, d: 0.3 } });
  assert.equal(hits(chip, at('clearance')), true);
  for (const kind of ['nut', 'tube', 'post', 'washer', 'torus']) {
    assert.equal(hits(chip, at(kind)), false, kind);
    assert.equal(hits(at(kind), at(kind)), true, kind);
  }
  assert.equal(hits(at('tube'), at('cylinder', 0, { params: { r: 1 } })), false);
  assert.equal(hits(at('tube'), at('cylinder', 2.1, { params: { r: 1 } })), true);
});

test('Modifiers affect collisions at a corner, simple subdivision does not', () => {
  const probe = at('component', 0, { position: [4.8,4.8,4.8], params: { w: 0.2, h: 0.2, d: 0.2 } });
  assert.equal(hits(probe, at('box')), true);
  assert.equal(hits(probe, at('box', 0, { modifiers: { level: 2 } })), true);
  assert.equal(hits(probe, at('box', 0, { modifiers: { level: 2, smooth: true } })), false);
  assert.equal(hits(probe, at('box', 0, { modifiers: { bevel: 2 } })), false);
});

test('Hidden ancestors suppress testing and transforms use world space', () => {
  const group = makeGroup('assembly', 'group', { position: [20, 0, 0] });
  const leaf = at('box', -20, { parentId: group.id });
  const other = at('box');
  assert.equal(check([group, leaf, other]).solidPairs.length, 1);
  assert.equal(check([{ ...group, visible: false }, leaf, other]).checked, 1);
  assert.equal(check([{ ...group, visible: false }, leaf, other]).solidPairs.length, 0);
});

test('The original scene reports the blocker and no accidental solid collision', () => {
  const parts = demoParts();
  const result = check(parts);
  assert.equal(result.solidPairs.length, 0);
  assert.deepEqual(result.clearanceHits, [{ partId: parts[1].id, clearanceId: parts[2].id }]);
});
