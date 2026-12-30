// All dimensions use millimetres. A thin solid is used for a plane so it has a collision volume.
const box = { w: 10, h: 10, d: 10 };
const round = { r: 5, h: 10, sides: 40 };
const port = { w: 12, h: 7, d: 30, margin: 0, travel: 0 };

export const SHAPES = {
  box: ['盒体', box, '立方体 长方体 cube'],
  plane: ['薄板', { w: 24, h: 1.6, d: 18 }, '平面 plane'],
  cylinder: ['圆柱', round, '柱体 cylinder'],
  sphere: ['经纬球', { r: 5, sides: 40 }, '球体 uv sphere'],
  icosphere: ['棱角球', { r: 5, detail: 1 }, '多面球 正二十面体 ico sphere'],
  cone: ['圆锥', round, '锥体 cone'],
  torus: ['圆环', { r: 6, tube: 1.5, sides: 48 }, '环面 torus'],
  prism: ['棱柱', { r: 6, h: 10, sides: 6 }, '六角柱 多边形 prism'],
  capsule: ['胶囊体', { r: 3, length: 8, sides: 32 }, '胶囊 capsule'],
  rounded: ['圆角盒', { w: 24, h: 8, d: 16 }, '倒角 外壳 rounded'],
  tube: ['空心管', { r: 5, inner: 3, h: 12, sides: 48 }, '通孔 套筒 pipe'],
  washer: ['垫圈', { r: 4, inner: 1.7, h: 0.8, sides: 48 }, '垫片 washer'],
  nut: ['六角螺母', { r: 3.2, inner: 1.5, h: 2.4 }, '螺帽 nut'],
  post: ['支撑柱', { r: 3, inner: 1.5, h: 8 }, '铜柱 螺柱 standoff'],
  panel: ['开孔面板', { w: 36, h: 16, d: 2, holeW: 14, holeH: 9, corner: 2 }, '接口 开窗 充电口 panel'],
  clearance: ['插头空间', port, '操作空间 间隙 插拔 禁布区 clearance'],
};

export const PRESETS = {
  usbC: ['USB-C', { w: 12, h: 7, d: 30 }, '充电口 Type-C'],
  usbA: ['USB-A', { w: 17, h: 9, d: 35 }, 'USB'],
  hdmi: ['HDMI', { w: 21, h: 11, d: 38 }, '视频'],
};

export const FAMILIES = [
  ['基础网格', Object.keys(SHAPES).slice(0, 9)],
  ['装配件', Object.keys(SHAPES).slice(9, -1)],
  ['插头空间', ['clearance', ...Object.keys(PRESETS)]],
];

export const LABELS = {
  ...Object.fromEntries(Object.entries({ ...SHAPES, ...PRESETS }).map(([k, [label]]) => [k, label])),
  board: 'PCB 板', component: '元件', imported: '导入模型', assembly: '装配体', category: '分类',
};

const fields = {
  w: '宽 X', h: '高 Y', d: '深 Z', r: '半径', sides: '分段', inner: '内半径',
  length: '直段长', detail: '精度', tube: '管半径', thickness: '板厚',
  holeW: '孔宽 X', holeH: '孔高 Y', corner: '孔圆角', margin: '侧向余量', travel: '拔出行程',
};

export function defaultParams(kind) {
  if (kind === 'board') return { outline: [], thickness: 1.6 };
  if (kind === 'component') return { w: 1.6, h: 0.6, d: 0.8 };
  return { ...SHAPES[kind]?.[1] };
}

export function fieldsFor(part) {
  const { kind } = part;
  const keys = kind === 'board' ? ['thickness'] : Object.keys(defaultParams(kind)).filter((key) => fields[key]);
  return keys.map((key) => {
    let label = fields[key];
    if (key === 'r' && part.params.inner) label = '外半径';
    if (key === 'r' && kind === 'torus') label = '主半径';
    if (key === 'sides' && kind === 'prism') label = '边数';
    if (key === 'h' && kind === 'plane') label = '厚 Y';
    return { key, label, integer: key === 'detail' || key === 'sides' };
  });
}

export const clamp = (x, min, max) => Math.max(min, Math.min(x, max));

export function validParams(kind, values) {
  const defaults = defaultParams(kind);
  const p = { ...defaults, ...values };
  for (const [key, value] of Object.entries(defaults)) {
    if (key === 'outline') continue;
    const n = Number.isFinite(p[key]) ? p[key] : value;
    if (key === 'sides') p[key] = clamp(Math.round(n), kind === 'prism' ? 3 : 8, 128);
    else if (key === 'detail') p[key] = clamp(Math.round(n), 0, 6);
    else p[key] = clamp(n, ['corner', 'margin', 'travel'].includes(key) ? 0 : 0.01, 100000);
  }
  if (defaults.inner || defaults.tube) {
    const k = defaults.inner ? 'inner' : 'tube';
    const factor = kind === 'nut' || kind === 'post' ? Math.cos(Math.PI / 6) : 1;
    p.r = Math.max(0.03, p.r);
    p[k] = Math.min(p[k], p.r * factor - 0.01);
  }
  if (kind === 'panel') {
    p.w = Math.max(0.04, p.w);
    p.h = Math.max(0.04, p.h);
    p.holeW = Math.min(p.holeW, p.w - 0.02);
    p.holeH = Math.min(p.holeH, p.h - 0.02);
    p.corner = Math.min(p.corner, Math.min(p.holeW, p.holeH) / 2);
  }
  return p;
}
