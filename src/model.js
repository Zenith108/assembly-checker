import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

export const KIND_LABEL = {
  box: '盒体',
  cylinder: '圆柱',
  sphere: '球体',
  cone: '圆锥',
  clearance: '插头空间',
  imported: '导入模型',
  board: 'PCB 板',
  component: '元件',
  assembly: '整体',
  category: '分类',
};

export const GROUP_KINDS = new Set(['assembly', 'category']);

export function isGroup(p) {
  return GROUP_KINDS.has(p.kind);
}

export function uid() {
  return 'p-' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
}

export function defaultParams(kind) {
  switch (kind) {
    case 'box':
      return { w: 10, h: 10, d: 10 };
    case 'cylinder':
      return { r: 5, h: 10 };
    case 'sphere':
      return { r: 5 };
    case 'cone':
      return { r: 5, h: 10 };
    case 'clearance':
      return { w: 12, h: 7, d: 30 };
    case 'board':
      return { outline: [], thickness: 1.6 };
    case 'component':
      return { w: 1.6, h: 0.6, d: 0.8 };
    default:
      return {};
  }
}

export function makeGeometry(part) {
  const p = part.params || {};
  switch (part.kind) {
    case 'box':
    case 'component':
    case 'clearance':
      return new THREE.BoxGeometry(Math.max(0.01, p.w), Math.max(0.01, p.h), Math.max(0.01, p.d));
    case 'cylinder':
      return new THREE.CylinderGeometry(Math.max(0.01, p.r), Math.max(0.01, p.r), Math.max(0.01, p.h), 40);
    case 'cone':
      return new THREE.ConeGeometry(Math.max(0.01, p.r), Math.max(0.01, p.h), 40);
    case 'sphere':
      return new THREE.SphereGeometry(Math.max(0.01, p.r), 40, 24);
    case 'board': {
      const pts = p.outline || [];
      const thickness = Math.max(0.1, p.thickness || 1.6);
      if (pts.length < 3) return new THREE.BoxGeometry(20, thickness, 20);
      const shape = new THREE.Shape();
      shape.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
      shape.closePath();
      const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
      g.rotateX(-Math.PI / 2);
      g.translate(0, -thickness, 0);
      return g;
    }
    case 'imported': {
      const g = new THREE.BufferGeometry();
      const pos = p.positions || [];
      const nor = p.normals || [];
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      if (nor.length === pos.length) {
        g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      } else {
        g.computeVertexNormals();
      }
      return g;
    }
    default:
      return new THREE.BoxGeometry(1, 1, 1);
  }
}

export function geometryKey(part) {
  if (part.kind === 'imported') {
    return 'imported:' + (part.params.positions?.length || 0);
  }
  if (part.kind === 'board') {
    return 'board:' + (part.params.outline?.length || 0) + ':' + part.params.thickness;
  }
  return part.kind + ':' + JSON.stringify(part.params);
}

export function localMatrix(part) {
  const pos = new THREE.Vector3(...part.position);
  const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(...part.rotation, 'XYZ'));
  const scl = new THREE.Vector3(...part.scale);
  return new THREE.Matrix4().compose(pos, quat, scl);
}

export function makePart(kind, opts = {}) {
  const params = defaultParams(kind);
  let y = 0.5;
  if (kind === 'box' || kind === 'clearance' || kind === 'component') y = params.h / 2;
  if (kind === 'cylinder' || kind === 'cone') y = params.h / 2;
  if (kind === 'sphere') y = params.r;
  if (kind === 'board') y = 0;
  return {
    id: uid(),
    name: opts.name || KIND_LABEL[kind] + ' ' + Math.floor(Math.random() * 90 + 10),
    kind,
    params: { ...params, ...(opts.params || {}) },
    position: opts.position || [0, y, 0],
    rotation: opts.rotation || [0, 0, 0],
    scale: opts.scale || [1, 1, 1],
    visible: true,
    parentId: opts.parentId ?? null,
    ...(kind === 'assembly' ? { split: false } : {}),
  };
}

export function makeGroup(kind, name, opts = {}) {
  return {
    id: uid(),
    name,
    kind,
    params: {},
    position: opts.position || [0, 0, 0],
    rotation: opts.rotation || [0, 0, 0],
    scale: opts.scale || [1, 1, 1],
    visible: true,
    parentId: opts.parentId ?? null,
    ...(kind === 'assembly' ? { split: false } : {}),
  };
}

export function clonePart(part) {
  return {
    ...part,
    id: uid(),
    name: part.name + ' 副本',
    params: JSON.parse(JSON.stringify(part.params)),
    position: [part.position[0] + 8, part.position[1], part.position[2] + 8],
    rotation: [...part.rotation],
    scale: [...part.scale],
  };
}

// ======================= interference check =======================

function buildWorldMatrices(parts) {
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

function prepPart(part, worldMatrix) {
  const geometry = makeGeometry(part);
  geometry.computeBoundingBox();
  const bvh = new MeshBVH(geometry);
  const matrix = worldMatrix;
  const inv = matrix.clone().invert();
  const box = geometry.boundingBox.clone().applyMatrix4(matrix);
  const center = geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(matrix);
  return { geometry, bvh, matrix, inv, box, center };
}

function pointInside(rec, worldPoint) {
  const p = worldPoint.clone().applyMatrix4(rec.inv);
  const dir = new THREE.Vector3(0.577, 0.577, 0.577).normalize();
  const hits = rec.bvh.raycast(new THREE.Ray(p, dir), THREE.DoubleSide);
  return hits.length % 2 === 1;
}

function intersects(A, B) {
  if (!A.box.intersectsBox(B.box)) return false;
  const rel = new THREE.Matrix4().multiplyMatrices(A.inv, B.matrix);
  try {
    if (A.bvh.intersectsGeometry(B.geometry, rel)) return true;
    return pointInside(A, B.center) || pointInside(B, A.center);
  } catch (err) {
    console.warn('BVH intersect failed, fallback to AABB', err);
    return true;
  }
}

export function runInterferenceCheck(parts) {
  const { world } = buildWorldMatrices(parts);
  const leaves = parts.filter((p) => !isGroup(p));
  const solids = leaves.filter((p) => p.kind !== 'clearance' && p.visible !== false);
  const clearances = leaves.filter((p) => p.kind === 'clearance' && p.visible !== false);
  const cache = new Map();
  const get = (p) => {
    let r = cache.get(p.id);
    if (!r) {
      r = prepPart(p, world(p));
      cache.set(p.id, r);
    }
    return r;
  };
  const collisionMap = new Map(); // id -> Set(otherId)
  const addPair = (a, b) => {
    if (!collisionMap.has(a)) collisionMap.set(a, new Set());
    if (!collisionMap.has(b)) collisionMap.set(b, new Set());
    collisionMap.get(a).add(b);
    collisionMap.get(b).add(a);
  };
  const solidPairs = [];
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const a = solids[i];
      const b = solids[j];
      if (intersects(get(a), get(b))) {
        addPair(a.id, b.id);
        solidPairs.push([a.id, b.id]);
      }
    }
  }
  const clearanceHits = [];
  for (const c of clearances) {
    for (const s of solids) {
      if (intersects(get(c), get(s))) {
        clearanceHits.push({ clearanceId: c.id, partId: s.id });
        addPair(s.id, c.id);
      }
    }
  }
  const collidingIds = [...collisionMap.keys()];
  return { collidingIds, solidPairs, clearanceHits, collisionMap };
}

// ======================= split / merge =======================

export function categoryOf(part) {
  if (part.kind === 'component' || part.kind === 'board') {
    const des = (part.params?.designator || part.name || '').trim();
    const m = des.match(/^[A-Za-z]+/);
    const prefix = (m ? m[0] : '').toUpperCase();
    if (/^LED/.test(prefix)) return 'LED';
    if (/^R/.test(prefix)) return '电阻';
    if (/^C/.test(prefix)) return '电容';
    if (/^L/.test(prefix)) return '电感';
    if (/^(USB|CON|J|P|SW)/.test(prefix)) return '接插件 / 开关';
    if (/^(U|IC)/.test(prefix)) return '芯片 (IC)';
    if (/^(D|Q)/.test(prefix)) return '二极管 / 三极管';
    if (/^(X|Y|FL)/.test(prefix)) return '晶振 / 其他';
    return '其他';
  }
  if (part.kind === 'board') return '底板';
  if (part.kind === 'imported') return '模型零件';
  if (part.kind === 'clearance') return '插头空间';
  return '其他';
}

const CATEGORY_ORDER = [
  '底板', '芯片 (IC)', '电阻', '电容', '电感', 'LED',
  '接插件 / 开关', '二极管 / 三极管', '晶振 / 其他', '模型零件', '插头空间', '其他',
];

function flattenLeaves(parts, rootId) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const out = [];
  const walk = (id) => {
    for (const p of parts) {
      if (p.parentId !== id) continue;
      if (isGroup(p)) walk(p.id);
      else out.push(p);
    }
  };
  walk(rootId);
  return out;
}

/** Split an assembly into category groups (leaves stay in place). */
export function splitAssembly(parts, rootId) {
  const root = parts.find((p) => p.id === rootId);
  if (!root || root.kind !== 'assembly' || root.split) return parts;

  // direct leaf children of root
  const directLeaves = parts.filter((p) => p.parentId === rootId && !isGroup(p));
  const boardLeaves = directLeaves.filter((p) => p.kind === 'board');
  const cats = new Map();
  for (const leaf of directLeaves) {
    if (leaf.kind === 'board') continue;
    const c = categoryOf(leaf);
    if (!cats.has(c)) cats.set(c, []);
    cats.get(c).push(leaf);
  }

  const newParts = parts.map((p) => ({ ...p }));
  const byId = new Map(newParts.map((p) => [p.id, p]));
  // set root split
  byId.get(rootId).split = true;

  const created = [];
  const sortedCats = [...cats.keys()].sort(
    (a, b) => (CATEGORY_ORDER.indexOf(a) + 99) % 99 - (CATEGORY_ORDER.indexOf(b) + 99) % 99,
  );
  for (const catName of sortedCats) {
    const leaves = cats.get(catName);
    // center in root-local coordinates
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const l of leaves) {
      minX = Math.min(minX, l.position[0]); maxX = Math.max(maxX, l.position[0]);
      minY = Math.min(minY, l.position[1]); maxY = Math.max(maxY, l.position[1]);
      minZ = Math.min(minZ, l.position[2]); maxZ = Math.max(maxZ, l.position[2]);
    }
    const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    const group = makeGroup('category', `${catName} (${leaves.length})`, {
      position: center,
      parentId: rootId,
    });
    created.push(group);
    for (const l of leaves) {
      const leaf = byId.get(l.id);
      leaf.parentId = group.id;
      leaf.position = [l.position[0] - center[0], l.position[1] - center[1], l.position[2] - center[2]];
    }
  }
  return [...newParts, ...created];
}

/** Merge category groups back into the assembly. */
export function mergeAssembly(parts, rootId) {
  const root = parts.find((p) => p.id === rootId);
  if (!root || root.kind !== 'assembly' || !root.split) return parts;
  const catIds = parts.filter((p) => p.parentId === rootId && p.kind === 'category').map((p) => p.id);
  const catSet = new Set(catIds);
  const byId = new Map(parts.map((p) => [p.id, { ...p }]));
  const catMat = new Map();
  for (const cid of catIds) {
    catMat.set(cid, localMatrix(byId.get(cid)));
  }
  for (const p of byId.values()) {
    if (p.parentId && catSet.has(p.parentId)) {
      const m = catMat.get(p.parentId).clone().multiply(localMatrix(p));
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      m.decompose(pos, quat, scl);
      const e = new THREE.Euler().setFromQuaternion(quat, 'XYZ');
      p.parentId = rootId;
      p.position = [pos.x, pos.y, pos.z];
      p.rotation = [e.x, e.y, e.z];
      p.scale = [scl.x, scl.y, scl.z];
    }
  }
  byId.get(rootId).split = false;
  return [...byId.values()].filter((p) => !catSet.has(p.id));
}

/** Collect all descendant ids of a node (including itself). */
export function descendantIds(parts, id) {
  const out = new Set([id]);
  const walk = (pid) => {
    for (const p of parts) {
      if (p.parentId === pid && !out.has(p.id)) {
        out.add(p.id);
        walk(p.id);
      }
    }
  };
  walk(id);
  return out;
}

/** Demo scene (mm): phone body + blocker + plug clearance volume. */
export function demoParts() {
  const body = makePart('box', {
    name: '机身',
    params: { w: 70, h: 8, d: 140 },
    position: [0, 4, 0],
  });
  const blocker = makePart('box', {
    name: '挡块',
    params: { w: 14, h: 5, d: 9 },
    position: [0, 4, -78],
  });
  const port = makePart('clearance', {
    name: '充电口插头空间',
    params: { w: 12, h: 7, d: 30 },
    position: [0, 4, -85.2],
  });
  return [body, blocker, port];
}
