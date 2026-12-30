import * as THREE from 'three';

export const GROUP_KINDS = new Set(['assembly', 'category']);

export function isGroup(p) {
  return GROUP_KINDS.has(p.kind);
}

export function localMatrix(part) {
  const pos = new THREE.Vector3(...part.position);
  const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(...part.rotation, 'XYZ'));
  const scl = new THREE.Vector3(...part.scale);
  return new THREE.Matrix4().compose(pos, quat, scl);
}

export function buildWorldMatrices(parts) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const cache = new Map();
  const visiting = new Set();
  const world = (p) => {
    if (cache.has(p.id)) return cache.get(p.id);
    if (visiting.has(p.id)) return localMatrix(p); // 防止循环引用
    visiting.add(p.id);
    let m = localMatrix(p);
    if (p.parentId && byId.has(p.parentId)) {
      m = world(byId.get(p.parentId)).clone().multiply(m);
    }
    visiting.delete(p.id);
    cache.set(p.id, m);
    return m;
  };
  return { byId, world };
}


export function visibleInTree(p, byId) {
  while (p) {
    if (p.visible === false) return false;
    p = byId.get(p.parentId);
  }
  return true;
}

export function topmost(ids, byId) {
  const set = new Set(ids);
  return [...set].filter((id) => {
    let node = byId.get(id);
    if (!node) return false;
    while (node?.parentId) {
      if (set.has(node.parentId)) return false;
      node = byId.get(node.parentId);
    }
    return true;
  });
}

export function selectionTarget(id, byId) {
  for (let p = byId.get(id); p; p = byId.get(p.parentId)) {
    if (p.kind === 'assembly' && !p.split) return p.id;
  }
  return id;
}
