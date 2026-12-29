import { unzipSync, strFromU8 } from 'fflate';
import { makePart, uid } from './model.js';

const MIL = 0.0254; // mil -> mm

function parseRecords(raw) {
  const docs = [];
  let cur = null;
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    const idx = s.indexOf('||');
    if (idx < 0) continue;
    let meta;
    try {
      meta = JSON.parse(s.slice(0, idx));
    } catch {
      continue;
    }
    let content = s.slice(idx + 2).trimEnd();
    if (content.endsWith('|')) content = content.slice(0, -1).trimEnd();
    if (meta.type === 'DOCHEAD') {
      let head = {};
      try {
        head = JSON.parse(content);
      } catch {}
      cur = { docType: head.docType, uuid: head.uuid, recs: [] };
      docs.push(cur);
    } else if (cur) {
      cur.recs.push({ meta, content });
    }
  }
  return docs;
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** package body size in mm: { w (length along local X), d (width along local Z), h (height) } */
export function packageSize(title, pads) {
  const t = String(title || '');
  const table = [
    [/0201/, [0.6, 0.3, 0.3]],
    [/0402/, [1.0, 0.5, 0.5]],
    [/0603/, [1.6, 0.8, 0.6]],
    [/0805/, [2.0, 1.25, 0.8]],
    [/1206/, [3.2, 1.6, 1.0]],
    [/1210/, [3.2, 2.5, 1.5]],
    [/2512/, [6.3, 3.2, 1.5]],
  ];
  for (const [re, size] of table) {
    if (re.test(t)) return { w: size[0], d: size[1], h: size[2], source: 'size-code' };
  }

  let w = null;
  let d = null;
  const lm = t.match(/L(\d+(?:\.\d+)?)/);
  const wm = t.match(/W(\d+(?:\.\d+)?)/);
  if (lm && wm) {
    w = parseFloat(lm[1]);
    d = parseFloat(wm[1]);
  }
  if (!w || !d) {
    // fallback: footprint pads bounding box (mm)
    if (pads && pads.length) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pads) {
        const hx = p.w / 2;
        const hy = p.h / 2;
        minX = Math.min(minX, p.cx - hx);
        maxX = Math.max(maxX, p.cx + hx);
        minY = Math.min(minY, p.cy - hy);
        maxY = Math.max(maxY, p.cy + hy);
      }
      w = (maxX - minX) * MIL;
      d = (maxY - minY) * MIL;
    } else {
      w = 1.5;
      d = 1.5;
    }
  }

  let h = 0.6;
  if (/USB/i.test(t)) h = 3.2;
  else if (/KEY/i.test(t)) h = 1.5;
  else if (/CONN/i.test(t)) h = 2.0;
  else if (/IND/i.test(t)) h = 2.0;
  else if (/SOIC/i.test(t)) h = 1.5;
  else if (/TSSOP/i.test(t)) h = 1.05;
  else if (/LQFP/i.test(t)) h = 1.4;
  else if (/QFN/i.test(t)) h = 0.85;
  else if (/LGA/i.test(t)) h = 0.95;
  else if (/OSC|CRYSTAL/i.test(t)) h = 0.8;
  else if (/FILTER/i.test(t)) h = 0.5;
  else if (/SOD-323/i.test(t)) h = 0.95;
  else if (/SOD-123/i.test(t)) h = 1.2;
  else if (/SOT/i.test(t)) h = 1.0;
  else if (/LED/i.test(t)) h = 0.4;
  else if (/ANT/i.test(t)) h = 0.8;
  else if (/SW/i.test(t)) h = 1.8;

  return { w: Math.max(0.1, w), d: Math.max(0.1, d), h, source: 'estimate' };
}

function roundedRectPoints(x, y, w, h, radius) {
  // x,y = top-left corner in EDA coords (y up), rect extends +x / -y
  const x0 = x, x1 = x + w;
  const y1 = y, y0 = y - h;
  const r = Math.max(0, Math.min(radius || 0, w / 2, h / 2));
  if (r === 0) {
    return [
      [x0, y0], [x1, y0], [x1, y1], [x0, y1],
    ];
  }
  const pts = [];
  const steps = 8;
  const corners = [
    [x1 - r, y0 + r, -90], // bottom-right
    [x1 - r, y1 - r, 0],   // top-right
    [x0 + r, y1 - r, 90],  // top-left
    [x0 + r, y0 + r, 180], // bottom-left
  ];
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= steps; i++) {
      const a = ((start + (90 * i) / steps) * Math.PI) / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

function outlinePointsFromPoly(poly) {
  const path = poly.path;
  if (!Array.isArray(path) || path.length === 0) return null;
  if (path[0] === 'R' || path[0] === 'r') {
    const x = +path[1], y = +path[2], w = +path[3], h = +path[4];
    const radius = +path[6] || 0;
    if ([x, y, w, h].every(Number.isFinite)) {
      return roundedRectPoints(x, y, w, h, radius);
    }
    return null;
  }
  // generic polyline: numbers are x,y pairs, commands are skipped
  const pts = [];
  let buf = [];
  for (const v of path) {
    if (typeof v === 'number') {
      buf.push(v);
      if (buf.length === 2) {
        pts.push([buf[0], buf[1]]);
        buf = [];
      }
    }
  }
  return pts.length >= 3 ? pts : null;
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/**
 * Parse an EasyEDA Pro (.epro2) file into app parts.
 * @param {ArrayBuffer} buffer
 * @returns {{parts: object[], info: object}}
 */
export function importEpro2(buffer) {
  const files = unzipSync(new Uint8Array(buffer));
  const epruKey = Object.keys(files).find((k) => k.toLowerCase().endsWith('.epru'));
  if (!epruKey) throw new Error('不是嘉立创EDA专业版工程（找不到 .epru 文件）');
  const raw = strFromU8(files[epruKey]);
  const docs = parseRecords(raw);

  // footprint library
  const footprints = new Map();
  for (const d of docs) {
    if (d.docType !== 'FOOTPRINT') continue;
    let title = '';
    const pads = [];
    for (const rec of d.recs) {
      const t = rec.meta.type;
      if (t === 'META') {
        const j = safeParse(rec.content);
        if (j) title = j.title || '';
      } else if (t === 'PAD') {
        const j = safeParse(rec.content);
        if (!j) continue;
        const dp = j.defaultPad || {};
        const w = +dp.width || 0;
        const h = +dp.height || 0;
        if (w > 0 && h > 0 && j.centerX != null) {
          pads.push({ cx: +j.centerX, cy: +j.centerY, w, h });
        }
      }
    }
    footprints.set(d.uuid, { title, pads });
  }

  const pcb = docs.find((d) => d.docType === 'PCB');
  if (!pcb) throw new Error('工程里没有 PCB 文档');

  const layerType = {};
  const attrs = new Map();
  const rawComps = [];
  const outlinePolys = [];

  for (const rec of pcb.recs) {
    const t = rec.meta.type;
    if (t === 'LAYER') {
      const j = safeParse(rec.content);
      if (j) layerType[j.layerId] = j.layerType;
    } else if (t === 'ATTR') {
      const j = safeParse(rec.content);
      if (j && j.parentId) {
        let m = attrs.get(j.parentId);
        if (!m) attrs.set(j.parentId, (m = {}));
        m[j.key] = j.value;
      }
    } else if (t === 'COMPONENT') {
      const j = safeParse(rec.content);
      if (j) rawComps.push({ id: rec.meta.id, ...j });
    } else if (t === 'POLY') {
      const j = safeParse(rec.content);
      if (j && layerType[j.layerId] === 'OUTLINE') outlinePolys.push(j);
    }
  }

  // ---- board outline (mm)
  let outlineMil = null;
  for (const p of outlinePolys) {
    const pts = outlinePointsFromPoly(p);
    if (pts && pts.length >= 3) {
      outlineMil = pts;
      break;
    }
  }
  const compPositions = rawComps.map((c) => [c.x, c.y]);
  if (!outlineMil) {
    // fallback: bbox of component positions + margin
    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    if (compPositions.length) {
      minX = Math.min(...compPositions.map((p) => p[0])) - 200;
      maxX = Math.max(...compPositions.map((p) => p[0])) + 200;
      minY = Math.min(...compPositions.map((p) => p[1])) - 200;
      maxY = Math.max(...compPositions.map((p) => p[1])) + 200;
    } else {
      minX = -500; maxX = 500; minY = -500; maxY = 500;
    }
    outlineMil = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
  }
  let outline = outlineMil.map(([x, y]) => [x * MIL, y * MIL]);
  if (signedArea(outline) < 0) outline.reverse();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of outline) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const bcx = (minX + maxX) / 2;
  const bcy = (minY + maxY) / 2;
  const relOutline = outline.map(([x, y]) => [x - bcx, y - bcy]);

  const THICKNESS = 1.6;
  const board = makePart('board', {
    name: 'PCB 板框',
    params: { outline: relOutline, thickness: THICKNESS },
    position: [bcx, 0, -bcy],
  });

  // ---- components
  const parts = [board];
  const componentInfo = [];
  let skipped = 0;
  for (const c of rawComps) {
    const a = attrs.get(c.id) || {};
    const designator = a.Designator || '?';
    const fpUuid = a.Footprint;
    const fp = footprints.get(fpUuid);
    const title = fp?.title || '未知封装';
    if (/^TP\d*/i.test(designator) || /Test-Point/i.test(title)) {
      skipped += 1;
      continue;
    }
    const size = packageSize(title, fp?.pads || []);
    const isTop = c.layerId === 1;
    const gap = 0.02;
    const y = isTop
      ? gap + size.h / 2
      : -THICKNESS - gap - size.h / 2;
    const angle = ((+c.angle || 0) * Math.PI) / 180;
    const part = makePart('component', {
      name: `${designator} · ${title}`,
      params: { w: size.w, h: size.h, d: size.d, designator, footprint: title },
      position: [c.x * MIL, y, -c.y * MIL],
      rotation: [0, angle, 0],
    });
    part.id = uid();
    parts.push(part);
    componentInfo.push({ designator, title, size, top: isTop });
  }

  const widths = relOutline.map((p) => p[0]);
  const depths = relOutline.map((p) => p[1]);
  const boardW = Math.max(...widths) - Math.min(...widths);
  const boardH = Math.max(...depths) - Math.min(...depths);

  return {
    parts,
    info: {
      docTitle: epruKey.replace(/\.epru$/i, ''),
      boardWidth: boardW,
      boardHeight: boardH,
      componentCount: parts.length - 1,
      skippedTestPoints: skipped,
      outlinePoints: relOutline.length,
    },
  };
}
