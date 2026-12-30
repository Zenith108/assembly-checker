import test from 'node:test';
import assert from 'node:assert/strict';
import { SHAPES, PRESETS, validParams } from '../src/catalog.js';
import { makePart, makeGeometry, geometryKey } from '../src/model.js';
import { MAX_FACES } from '../src/geometry.js';

test('Every catalog entry generates finite millimetre geometry on the ground', () => {
  for (const kind of Object.keys({ ...SHAPES, ...PRESETS })) {
    const part = makePart(kind);
    const geometry = makeGeometry(part);
    assert.ok(geometry.attributes.position.array.every(Number.isFinite), kind);
    assert.ok(geometry.attributes.normal.array.every(Number.isFinite), kind);
    assert.ok(Math.abs(geometry.boundingBox.min.y + part.position[1]) < 1e-5, kind);
    assert.ok(geometry.userData.faces > 0, kind);
    if (kind in PRESETS) assert.equal(part.kind, 'clearance');
  }
});

test('Simple subdivision quadruples faces without moving the surface, reset is reversible', () => {
  const p = makePart('box');
  const base = makeGeometry(p);
  const refined = makeGeometry({ ...p, modifiers: { level: 2 } });
  assert.equal(refined.userData.faces, 12 * 16);
  assert.ok(base.boundingBox.equals(refined.boundingBox));
  assert.equal(makeGeometry(p).userData.faces, 12);
  const smooth = makeGeometry({ ...p, modifiers: { smooth: true, level: 2 } });
  assert.ok(smooth.userData.faces > 12);
  assert.ok(smooth.attributes.position.array.every(Number.isFinite));
});

test('Changing transforms reuses geometry, replacing equal-length mesh data invalidates it', () => {
  const p = makePart('imported', { params: { positions: [0,0,0,1,0,0,1,1,0] } });
  assert.equal(geometryKey(p), geometryKey({ ...p, position: [1, 0, 0] }));
  const other = { ...p, params: { positions: [0,0,0,2,0,0,1,1,0] } };
  assert.notEqual(geometryKey(p), geometryKey(other));
  assert.equal(makeGeometry(other).boundingBox.max.x, 2);
});

test('Invalid dimensions, hole walls and extreme face counts are bounded', () => {
  assert.equal(validParams('box', { h: -1 }).h, 0.01);
  assert.ok(validParams('nut', { r: 3, inner: 5 }).inner < 3 * Math.cos(Math.PI / 6));
  assert.ok(validParams('panel', { holeW: 90 }).holeW < 36);
  const part = makePart('sphere', { params: { sides: 128 }, modifiers: { level: 100 } });
  const { level, faces } = makeGeometry(part).userData;
  assert.ok(level < 4 && faces <= MAX_FACES);
});
