import * as THREE from 'three';
import { makePart, descendantIds, uid } from './model.js';
import { buildWorldMatrices, topmost, visibleInTree, isGroup } from './transforms.js';
import { makeGeometry } from './geometry.js';

export function worldBounds(parts, ids) {
  const { world, byId } = buildWorldMatrices(parts);
  const include = ids && new Set(ids);
  const box = new THREE.Box3();
  for (const p of parts) {
    if (isGroup(p) || !visibleInTree(p, byId)) continue;
    if (include) {
      let cur = p;
      while (cur && !include.has(cur.id)) cur = byId.get(cur.parentId);
      if (!cur) continue;
    }
    box.union(makeGeometry(p).boundingBox.clone().applyMatrix4(world(p)));
  }
  return box;
}

const up = new THREE.Vector3(0, 1, 0);
const front = new THREE.Vector3(0, 0, 1);
const euler = (q) => new THREE.Euler().setFromQuaternion(q, 'XYZ').toArray().slice(0, 3);

export function surfacePose(part, point, normal) {
  const plug = part.kind === 'clearance';
  const base = plug ? front : up;
  const rotation = new THREE.Quaternion().setFromUnitVectors(base, normal.clone().normalize());
  const geometry = makeGeometry(part);
  const localNormal = normal.clone().applyQuaternion(rotation.clone().invert()).normalize();
  const size = geometry.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const height = Math.abs(localNormal.x) * size.x + Math.abs(localNormal.y) * size.y + Math.abs(localNormal.z) * size.z;
  return {
    position: point.clone().addScaledVector(normal, height).toArray(),
    rotation: euler(rotation),
  };
}

export function uniqueName(parts, base) {
  const taken = new Set(parts.map((p) => p.name));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(base + ' ' + i)) i++;
  return base + ' ' + i;
}

export function placePart(kind, parts, { pose, cursor, target } = {}) {
  const part = makePart(kind);
  part.name = uniqueName(parts, part.name);
  if (pose) Object.assign(part, pose);
  else if (cursor) part.position = [...cursor];
  else if (part.kind === 'clearance' && target && !isGroup(target) && target.kind !== 'clearance') {
    // Align the inner end to the target's local front with the plug pointing out.
    const { world } = buildWorldMatrices(parts);
    const mat = world(target);
    const face = makeGeometry(target).boundingBox;
    const center = face.getCenter(new THREE.Vector3());
    center.z = target.kind === 'panel' ? face.min.z : face.max.z;
    const z = front.clone().transformDirection(mat);
    const q = new THREE.Quaternion();
    mat.decompose(new THREE.Vector3(), q, new THREE.Vector3());
    part.rotation = euler(q.normalize());
    part.position = center.applyMatrix4(mat).addScaledVector(z, part.params.d / 2).toArray();
  } else {
    const box = worldBounds(parts);
    if (!box.isEmpty()) {
      part.position[0] = box.max.x - makeGeometry(part).boundingBox.min.x + 2;
      part.position[2] = box.getCenter(new THREE.Vector3()).z;
    }
  }
  return part;
}

// Relative spacing in the local frame of each parent. Children keep their
// original transforms, even when both an assembly and its children are selected.
export function arrayCopies(parts, selected, count, offset) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const roots = new Set(topmost(selected, byId));
  const source = new Set();
  for (const id of roots) for (const key of descendantIds(parts, id)) source.add(key);
  const copies = [], ids = [];
  for (let i = 1; i <= count; i++) {
    const map = new Map([...source].map((id) => [id, uid()]));
    for (const p of parts) {
      if (!source.has(p.id)) continue;
      const copy = { ...p, id: map.get(p.id), parentId: map.get(p.parentId) || p.parentId };
      copy.name = uniqueName([...parts, ...copies], p.name + ' 副本');
      if (roots.has(p.id)) {
        copy.position = p.position.map((v, k) => v + offset[k] * i);
        ids.push(copy.id);
      }
      copies.push(copy);
    }
  }
  return { parts: [...parts, ...copies], selected: ids };
}

export function applyMesh(part) {
  const geo = makeGeometry(part);
  const flat = geo.index ? geo.toNonIndexed() : geo;
  const positions = Array.from(flat.attributes.position.array);
  const normals = Array.from(flat.attributes.normal.array);
  if (flat !== geo) flat.dispose();
  const { modifiers, ...rest } = part;
  return { ...rest, kind: 'imported', params: { positions, normals } };
}
