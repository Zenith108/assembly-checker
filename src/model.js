import * as THREE from 'three';
import { LABELS as KIND_LABEL, PRESETS, validParams } from './catalog.js';
import { isGroup, localMatrix } from './transforms.js';
export { isGroup, localMatrix, GROUP_KINDS } from './transforms.js';
export { KIND_LABEL };
export { defaultParams } from './catalog.js';
export { makeGeometry, geometryKey } from './geometry.js';
export { runInterferenceCheck } from './collision.js';

export function uid() {
  return 'p-' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
}

export function makePart(kind, opts = {}) {
  const preset = PRESETS[kind];
  if (preset) kind = 'clearance';
  const params = validParams(kind, { ...preset?.[1], ...opts.params });
  let y = (params.h || 0) / 2;
  if (kind === 'sphere' || kind === 'icosphere') y = params.r;
  if (kind === 'capsule') y = params.r + params.length / 2;
  if (kind === 'torus') y = params.tube;
  return {
    id: uid(),
    name: opts.name || (preset ? preset[0] + ' 插头空间' : KIND_LABEL[kind]),
    kind, params,
    position: opts.position || [0, y, 0],
    rotation: opts.rotation || [0, 0, 0],
    scale: opts.scale || [1, 1, 1],
    visible: opts.visible !== false,
    parentId: opts.parentId ?? null,
    ...(opts.modifiers && { modifiers: opts.modifiers }),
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
    params: { ...part.params },
    position: [part.position[0] + 8, part.position[1], part.position[2] + 8],
    rotation: [...part.rotation],
    scale: [...part.scale],
  };
}


// ======================= split / merge =======================

export function categoryOf(part) {
  if (part.kind === 'component') {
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
