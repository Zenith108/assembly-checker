import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { LoopSubdivision } from 'three-subdivide';
import { clamp, validParams } from './catalog.js';

export const BEVEL_KINDS = new Set(['box', 'rounded', 'plane']);
export const MAX_FACES = 120000;
const geometryCache = new WeakMap();

export function bevelLimit(p) {
  return Math.min(p.w, p.h, p.d) / 2;
}

export function settings(part) {
  const m = part.modifiers || {};
  return {
    level: clamp(Math.trunc(Number(m.level) || 0), 0, 4),
    smooth: m.smooth === true,
    bevel: BEVEL_KINDS.has(part.kind)
      ? clamp(Number(m.bevel ?? (part.kind === 'rounded' ? 2 : 0)) || 0, 0, bevelLimit(part.params))
      : 0,
    segments: clamp(Math.trunc(Number(m.segments) || 3), 1, 8),
  };
}

function polygon(radius, sides) {
  return Array.from({ length: sides }, (_, i) => {
    const a = (2 * Math.PI * i) / sides;
    return new THREE.Vector2(radius * Math.cos(a), radius * Math.sin(a));
  });
}

function extrude(shape, depth) {
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 8 })
    .translate(0, 0, -depth / 2);
}

function panelGeometry({ w, h, d, holeW, holeH, corner: r }) {
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, -h / 2);
  shape.lineTo(w / 2, -h / 2);
  shape.lineTo(w / 2, h / 2);
  shape.lineTo(-w / 2, h / 2);
  shape.closePath();
  const hole = new THREE.Path();
  const x = holeW / 2, y = holeH / 2;
  hole.moveTo(-x + r, -y);
  hole.lineTo(x - r, -y);
  if (r) hole.absarc(x - r, -y + r, r, -Math.PI / 2, 0);
  hole.lineTo(x, y - r);
  if (r) hole.absarc(x - r, y - r, r, 0, Math.PI / 2);
  hole.lineTo(-x + r, y);
  if (r) hole.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI);
  hole.lineTo(-x, -y + r);
  if (r) hole.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
  hole.closePath();
  shape.holes.push(hole);
  return extrude(shape, d);
}

function baseGeometry(part, m) {
  const p = validParams(part.kind, part.params);
  switch (part.kind) {
    case 'box':
    case 'plane':
    case 'rounded':
    case 'component':
      if (m.bevel) return new RoundedBoxGeometry(p.w, p.h, p.d, m.segments, m.bevel);
      return new THREE.BoxGeometry(p.w, p.h, p.d);
    case 'clearance':
      // The exact swept volume of an axis-aligned box translating along local +Z.
      return new THREE.BoxGeometry(p.w + p.margin * 2, p.h + p.margin * 2, p.d + p.travel)
        .translate(0, 0, p.travel / 2);
    case 'prism':
    case 'cylinder':
      return new THREE.CylinderGeometry(p.r, p.r, p.h, p.sides);
    case 'cone':
      return new THREE.ConeGeometry(p.r, p.h, p.sides);
    case 'sphere':
      return new THREE.SphereGeometry(p.r, p.sides, Math.round(p.sides * 0.6));
    case 'icosphere':
      return new THREE.IcosahedronGeometry(p.r, p.detail);
    case 'capsule':
      return new THREE.CapsuleGeometry(p.r, p.length, 8, p.sides);
    case 'torus':
      return new THREE.TorusGeometry(p.r, p.tube, 16, p.sides).rotateX(-Math.PI / 2);
    case 'post':
    case 'nut':
    case 'tube':
    case 'washer': {
      const shape = new THREE.Shape(polygon(p.r, p.sides || 6));
      shape.holes.push(new THREE.Path(polygon(p.inner, p.sides || 40).reverse()));
      return extrude(shape, p.h).rotateX(-Math.PI / 2);
    }
    case 'panel':
      return panelGeometry(p);
    case 'board': {
      if (p.outline.length < 3) return new THREE.BoxGeometry(20, p.thickness, 20);
      const shape = new THREE.Shape(p.outline.map(([x, y]) => new THREE.Vector2(x, y)));
      return extrude(shape, p.thickness).rotateX(-Math.PI / 2).translate(0, -p.thickness / 2, 0);
    }
    case 'imported': {
      const geometry = new THREE.BufferGeometry();
      const { positions = [], normals = [] } = p;
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      if (normals.length === positions.length) {
        geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      } else geometry.computeVertexNormals();
      return geometry;
    }
    default:
      throw new Error('未知几何体 ' + part.kind);
  }
}

export function faceCount(geometry) {
  return (geometry.index || geometry.attributes.position).count / 3;
}

export function canSubdivide(part) {
  return !['board', 'component', 'assembly', 'category', 'clearance'].includes(part.kind);
}

export function buildGeometry(part) {
  const m = settings(part);
  let geometry = baseGeometry(part, m);
  geometry.clearGroups(); // One material per part, including extruded holes.
  const baseFaces = faceCount(geometry);
  const split = m.smooth && BEVEL_KINDS.has(part.kind) && !m.bevel;
  // Pre-splitting the six box faces balances the diagonal bias of Loop smoothing.
  const firstPassFaces = split ? baseFaces * 2 : baseFaces;
  const maxLevel = canSubdivide(part)
    ? clamp(Math.floor(Math.log(MAX_FACES / firstPassFaces) / Math.log(4)), 0, 4) : 0;
  const level = Math.min(m.level, maxLevel);
  if (level) {
    const result = LoopSubdivision.modify(geometry, level, { flatOnly: !m.smooth, split });
    geometry.dispose();
    geometry = result;
    geometry.clearGroups();
  }
  geometry.computeBoundingBox();
  geometry.userData = { baseFaces, maxLevel, level, faces: faceCount(geometry) };
  return geometry;
}

// Immutable params survive moves, rotations and history changes. Keep one variant
// per parameter object so triangulation and the BVH can be reused by both consumers.
export function makeGeometry(part) {
  const key = part.kind + JSON.stringify(settings(part));
  const entry = geometryCache.get(part.params);
  if (entry?.key === key) return entry.geometry;
  const geometry = buildGeometry(part);
  geometryCache.set(part.params, { key, geometry });
  return geometry;
}

export function geometryKey(part) {
  return makeGeometry(part).uuid;
}
