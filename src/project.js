import { LABELS, validParams } from './catalog.js';
import { isGroup } from './transforms.js';
import { settings } from './geometry.js';

export const newDocument = (parts = [], title = '未命名工程') => ({
  parts, title, selected: [], expanded: new Set(), includeTouch: false,
});

export function serializeProject({ parts, title, includeTouch }) {
  return JSON.stringify({ version: 4, unit: 'mm', title, includeTouch, parts });
}

function vector(value, size) {
  return Array.isArray(value) && value.length === size && value.every(Number.isFinite);
}

export function parseProject(text, name = '未命名工程') {
  const data = JSON.parse(text);
  if (!Array.isArray(data?.parts)) throw new Error('缺少零件列表');
  if (data.unit && data.unit !== 'mm') throw new Error('仅支持毫米工程');
  if (data.version > 4) throw new Error('工程版本较新，请使用对应版本打开');
  const byId = new Map();
  const parts = data.parts.map((part) => {
    if (typeof part?.id !== 'string' || !part.id || byId.has(part.id)) {
      throw new Error('零件 ID 为空或重复');
    }
    if (!Object.hasOwn(LABELS, part.kind) || ['usbC', 'usbA', 'hdmi'].includes(part.kind)) {
      throw new Error('无法识别的零件类型');
    }
    const p = {
      ...part, name: String(part.name || LABELS[part.kind]),
      parentId: part.parentId || null, visible: part.visible !== false,
      params: validParams(part.kind, part.params),
      rotation: part.rotation ?? [0, 0, 0], scale: part.scale ?? [1, 1, 1],
    };
    if (![p.position, p.rotation, p.scale].every((v) => vector(v, 3)) || p.scale.some((s) => s === 0)) {
      throw new Error('位置、旋转或缩放无效');
    }
    if (part.kind === 'board' && !(Array.isArray(p.params.outline)
      && p.params.outline.every((pt) => vector(pt, 2)))) throw new Error('板框数据无效');
    if (part.kind === 'imported') {
      const { positions, normals } = p.params;
      if (!Array.isArray(positions) || !positions.length || positions.length % 9 || !positions.every(Number.isFinite)) {
        throw new Error('三角网格数据无效');
      }
      if (!vector(normals, positions.length)) p.params.normals = [];
    }
    if (p.modifiers) p.modifiers = settings(p);
    byId.set(p.id, p);
    return p;
  });
  for (const part of parts) {
    const seen = new Set([part.id]);
    let cur = part;
    while (cur.parentId) {
      cur = byId.get(cur.parentId);
      if (!cur || !isGroup(cur) || seen.has(cur.id)) throw new Error('零件层级缺失或循环引用');
      seen.add(cur.id);
    }
  }
  return { ...newDocument(parts, String(data.title || name)), includeTouch: data.includeTouch === true };
}

// Records are immutable snapshots. Large imported arrays are shared across
// edits, and all pointer moves during one gesture occupy a single history slot.
export function startHistory(doc = newDocument()) {
  return { past: [], doc, future: [], group: null };
}

export function historyReducer(state, action) {
  const { past, doc, future, group } = state;
  switch (action.type) {
    case 'undo':
      return past.length ? {
        past: past.slice(0, -1), doc: past.at(-1), future: [doc, ...future], group: null,
      } : state;
    case 'redo':
      return future.length ? {
        past: [...past, doc], doc: future[0], future: future.slice(1), group: null,
      } : state;
    case 'view':
      return { ...state, doc: { ...doc, ...action.patch }, group: null };
    case 'edit': {
      const patch = typeof action.patch === 'function' ? action.patch(doc) : action.patch;
      if (!patch) return state;
      return {
        past: action.group && action.group === group ? past : [...past.slice(-49), doc],
        doc: { ...doc, ...patch }, future: [], group: action.group ?? null,
      };
    }
    default:
      return state;
  }
}
