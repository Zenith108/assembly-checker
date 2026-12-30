import { makeGroup, makePart } from './model.js';

export function usbExample() {
  const pcb = makeGroup('assembly', '控制板 · PCB');
  const shell = makeGroup('assembly', '底壳组件');
  const parts = [pcb, shell];
  const add = (kind, name, params, position, color, parent, extra) => {
    const p = makePart(kind, { name, params, position, parentId: parent?.id });
    parts.push(Object.assign(p, { color }, extra));
    return p;
  };
  const rect = (name, dimensions, point, color, parent, bevel = 0, extra) => {
    const [w, h, d] = dimensions;
    return add('box', name, { w, h, d }, point, color, parent, { modifiers: { bevel }, ...extra });
  };
  const metal = '#aab8c7', dark = '#323840';
  rect('底壳', [58, 2.4, 40], [0, -4.9, -1], '#455164', shell, 1.15);
  for (const s of [-1, 1]) {
    rect('侧梁 ' + (s < 0 ? 'L' : 'R'), [2, 5.5, 39.5], [s * 27.8, -0.85, -1], '#7e8a9b', shell, 0.55);
    for (const f of [-1, 1]) {
      add('post', 'M2 铜柱', { r: 2.2, inner: 1.05, h: 2 }, [s * 22, -2.65, f * 13 - 1], '#bc8941', shell);
      add('nut', 'M2 固定螺母', { r: 2.2, inner: 1.05, h: 1.55 }, [s * 22, 0.8, f * 13 - 1], '#e2b869', pcb);
    }
  }
  add('board', '主板 52 × 35', {
    outline: [[-26,-17.5],[26,-17.5],[26,17.5],[-26,17.5]], thickness: 1.6,
  }, [0, 0, -1], '#196d62', pcb, { finish: 'pcb' });
  rect('U1 · MCU', [12, 1.7, 12], [-6, 0.9, -4], '#222933', pcb, 0.24, { finish: 'ic' });
  rect('U2 · 电源管理', [7, 1.4, 7], [11.5, 0.75, -6.5], dark, pcb, 0.18);
  rect('L1 · 功率电感', [6, 3.5, 6], [12, 1.8, 3], '#606875', pcb, 0.38);
  rect('Y1 · 晶振', [3.1, 1.2, 6.5], [-19, 0.65, 1.5], metal, pcb, 0.45);
  for (let i = 0; i < 5; i++) {
    rect('C' + (i + 1), [1.4, 1.1, 3], [-15 + 2.4 * i, 0.6, 8], '#c8ab76', pcb, 0.15);
    rect('R' + (i + 1), [3, 0.8, 1.2], [20, 0.45, -6 + i * 2.5], '#343843', pcb, 0.1);
  }
  for (let i = 0; i < 7; i++) {
    add('cylinder', 'J' + (i + 1) + ' · 排针', { r: 0.48, h: 4, sides: 8 }, [-7 + i * 2.54, 2.05, -15], '#dbaf56', pcb);
  }
  rect('J8 · 接口底座', [10.8, 0.45, 7.5], [0, 0.25, 13.7], '#393e48', pcb, 0.12);
  add('panel', 'USB-C 母座', { w: 10.4, h: 4, d: 8.5, holeW: 9.4, holeH: 3.2, corner: 1.6 },
    [0, 2.5, 14.1], '#d9e1ea', pcb);
  rect('接口舌片', [6.5, 0.65, 6], [0, 2.5, 14], dark, pcb, 0.19);
  add('panel', '前面板 · 开孔', { w: 58, h: 14, d: 1.8, holeW: 15, holeH: 9, corner: 2.5 },
    [0, 2.5, 20], '#8697ab');
  const stop = rect('限位挡块', [5.5, 7, 6], [5.5, 2.5, 24.2], '#d49046', null, 0.65);
  const plug = add('clearance', 'USB-C 插头空间', { w: 12, h: 7, d: 20, travel: 6 }, [0, 2.5, 28.5], '#45dacb');
  return { parts, plug, stop };
}
