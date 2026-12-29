import { useEffect, useMemo, useRef, useState } from 'react';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import * as THREE from 'three';
import Viewport from './Viewport.jsx';
import occtimportjs from 'occt-import-js';
import { importEpro2 } from './epro2.js';
import {
  makePart,
  makeGroup,
  clonePart,
  runInterferenceCheck,
  demoParts,
  KIND_LABEL,
  isGroup,
  splitAssembly,
  mergeAssembly,
  descendantIds,
} from './model.js';

const EMPTY_ARR = [];

const PARAM_FIELDS = {
  box: [
    ['w', '宽 X'],
    ['h', '高 Y'],
    ['d', '深 Z'],
  ],
  component: [
    ['w', '长 X'],
    ['h', '高 Y'],
    ['d', '宽 Z'],
  ],
  clearance: [
    ['w', '宽 X'],
    ['h', '高 Y'],
    ['d', '深 Z'],
  ],
  cylinder: [
    ['r', '半径'],
    ['h', '高'],
  ],
  sphere: [['r', '半径']],
  cone: [
    ['r', '半径'],
    ['h', '高'],
  ],
};

let occtPromise = null;
function getOcct() {
  if (!occtPromise) {
    occtPromise = occtimportjs({
      locateFile: (p) =>
        p.endsWith('.wasm') ? `${import.meta.env.BASE_URL}occt-import-js.wasm` : p,
    });
  }
  return occtPromise;
}

function makeImportedPartFromMesh(mesh, fallbackName) {
  const posAttr = mesh.attributes?.position;
  if (!posAttr) return null;
  let positions;
  let normals;
  const indexAttr = mesh.index;
  if (indexAttr && indexAttr.array) {
    const pi = posAttr.array;
    const ni = mesh.attributes.normal?.array;
    const idx = indexAttr.array;
    positions = new Array(idx.length * 3);
    normals = ni ? new Array(idx.length * 3) : null;
    for (let i = 0; i < idx.length; i++) {
      const vi = idx[i];
      positions[i * 3] = pi[vi * 3];
      positions[i * 3 + 1] = pi[vi * 3 + 1];
      positions[i * 3 + 2] = pi[vi * 3 + 2];
      if (ni) {
        normals[i * 3] = ni[vi * 3];
        normals[i * 3 + 1] = ni[vi * 3 + 1];
        normals[i * 3 + 2] = ni[vi * 3 + 2];
      }
    }
  } else {
    positions = Array.from(posAttr.array);
    normals = mesh.attributes.normal ? Array.from(mesh.attributes.normal.array) : null;
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]);
    maxX = Math.max(maxX, positions[i]);
    minY = Math.min(minY, positions[i + 1]);
    maxY = Math.max(maxY, positions[i + 1]);
    minZ = Math.min(minZ, positions[i + 2]);
    maxZ = Math.max(maxZ, positions[i + 2]);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] -= cx;
    positions[i + 1] -= cy;
    positions[i + 2] -= cz;
  }
  return makePart('imported', {
    name: mesh.name || fallbackName,
    params: { positions, normals: normals || [] },
    position: [cx, cy, cz],
  });
}

function NumInput({ value, onChange, step = 1 }) {
  return (
    <input
      type="number"
      step={step}
      value={Number.isFinite(value) ? Number(value.toFixed(4)) : 0}
      onChange={(e) => {
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v)) onChange(v);
      }}
    />
  );
}

/** Wrap leaves in an assembly root group so they move as one unit. */
function wrapInAssembly(name, leaves, centerRoot) {
  let rootPos = [0, 0, 0];
  if (centerRoot && leaves.length > 0) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const l of leaves) {
      minX = Math.min(minX, l.position[0]);
      maxX = Math.max(maxX, l.position[0]);
      minY = Math.min(minY, l.position[1]);
      maxY = Math.max(maxY, l.position[1]);
      minZ = Math.min(minZ, l.position[2]);
      maxZ = Math.max(maxZ, l.position[2]);
    }
    rootPos = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  }
  const root = makeGroup('assembly', name, { position: rootPos });
  for (const l of leaves) {
    l.parentId = root.id;
    if (centerRoot) {
      l.position = [l.position[0] - rootPos[0], l.position[1] - rootPos[1], l.position[2] - rootPos[2]];
    }
  }
  return [root, ...leaves];
}

export default function App() {
  const [parts, setParts] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [expanded, setExpanded] = useState(() => new Set());
  const [mode, setMode] = useState('translate');
  const [checkResult, setCheckResult] = useState(null);
  const [status, setStatus] = useState(
    '中键旋转 · Shift+中键平移 · 左键点选/拖框选 · 右键列表零件可拆分 · 自动检查干涉',
  );
  const [importing, setImporting] = useState(false);
  const [fitToken, setFitToken] = useState(0);
  const [menu, setMenu] = useState(null); // {x,y,id}
  const jsonInputRef = useRef(null);
  const modelInputRef = useRef(null);

  const byId = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);
  const selectedNode = selectedIds.length === 1 ? byId.get(selectedIds[0]) || null : null;

  // close context menu on outside click
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  // ---- auto interference check (debounced)
  useEffect(() => {
    if (parts.length === 0) {
      setCheckResult(null);
      return;
    }
    const t = setTimeout(() => {
      try {
        setCheckResult(runInterferenceCheck(parts));
      } catch (err) {
        console.error(err);
      }
    }, 180);
    return () => clearTimeout(t);
  }, [parts]);

  const fitView = () => setFitToken((t) => t + 1);

  const updateParts = (fn) => setParts((prev) => fn(prev));

  const addPart = (kind) => {
    const p = makePart(kind);
    const offset = ((parts.length % 5) - 2) * 15;
    if (kind === 'clearance') {
      p.position = [offset, p.params.h / 2, 0];
    } else {
      p.position = [p.position[0] + offset, p.position[1], p.position[2]];
    }
    updateParts((prev) => [...prev, p]);
    setSelectedIds([p.id]);
    setStatus(`已添加：${p.name}`);
  };

  const updatePart = (id, patch) => {
    updateParts((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleTransform = (id, t) => {
    updateParts((prev) => prev.map((p) => (p.id === id ? { ...p, ...t } : p)));
  };

  const handleMultiTransform = (updates) => {
    const map = new Map(updates.map((u) => [u.id, u]));
    updateParts((prev) =>
      prev.map((p) => (map.has(p.id) ? { ...p, ...map.get(p.id) } : p)),
    );
  };

  const deleteNode = (id) => {
    const ids = descendantIds(parts, id);
    updateParts((prev) => prev.filter((p) => !ids.has(p.id)));
    setSelectedIds((prev) => prev.filter((x) => !ids.has(x)));
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const x of ids) next.delete(x);
      return next;
    });
    setStatus('已删除');
  };

  const duplicateNode = (id) => {
    const src = byId.get(id);
    if (!src || isGroup(src)) return;
    const c = clonePart(src);
    c.parentId = src.parentId;
    updateParts((prev) => [...prev, c]);
    setSelectedIds([c.id]);
    setStatus(`已复制：${c.name}`);
  };

  const loadDemo = () => {
    const demo = demoParts();
    setParts(demo);
    setSelectedIds([]);
    setCheckResult(null);
    setExpanded(new Set());
    setStatus('已载入示例（mm）：自动检查，挡块会挡住充电口插头空间。');
    fitView();
  };

  const clearAll = () => {
    if (parts.length > 0 && !window.confirm('确定清空所有零件吗？')) return;
    setParts([]);
    setSelectedIds([]);
    setExpanded(new Set());
    setCheckResult(null);
    setMenu(null);
    setStatus('已清空。');
  };

  // ---------- split / merge
  const doSplit = (id) => {
    setParts((prev) => splitAssembly(prev, id));
    setExpanded((prev) => new Set(prev).add(id));
    setSelectedIds([id]);
    setMenu(null);
    setStatus('已拆分为分类，可展开查看元件');
  };

  const doMerge = (id) => {
    setParts((prev) => mergeAssembly(prev, id));
    setSelectedIds([id]);
    setMenu(null);
    setStatus('已合并回整体');
  };

  // ---------- save / load project JSON
  const saveProject = () => {
    const data = JSON.stringify({ version: 3, unit: 'mm', parts }, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '装配工程.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleLoadProject = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!Array.isArray(data.parts)) throw new Error('文件格式不对');
      setParts(data.parts);
      setSelectedIds([]);
      setCheckResult(null);
      setExpanded(new Set());
      setStatus(`已载入工程：${file.name}`);
      fitView();
    } catch (err) {
      setStatus('载入失败：' + (err?.message || String(err)));
    }
  };

  // ---------- import model / epro2
  const handleImportModel = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const url = URL.createObjectURL(file);
    try {
      let leaves = [];
      let rootName = file.name.replace(/\.[^.]+$/, '');
      let infoMsg = '';
      let centerRoot = true;

      if (ext === 'epro2') {
        const buffer = await file.arrayBuffer();
        const { parts: pcbParts, info } = importEpro2(buffer);
        leaves = pcbParts;
        rootName = `PCB ${info.boardWidth.toFixed(1)}×${info.boardHeight.toFixed(1)}mm · ${info.componentCount}件`;
        centerRoot = false; // already centered at board origin
        infoMsg = `已导入 PCB：板 ${info.boardWidth.toFixed(1)}×${info.boardHeight.toFixed(1)} mm，元件 ${info.componentCount} 个（跳过测试点 ${info.skippedTestPoints}）`;
      } else if (ext === 'step' || ext === 'stp') {
        const occt = await getOcct();
        const buffer = new Uint8Array(await file.arrayBuffer());
        const result = occt.ReadStepFile(buffer, null);
        if (!result.success || !result.meshes?.length) throw new Error('STEP 解析失败（无网格）');
        for (const mesh of result.meshes) {
          const part = makeImportedPartFromMesh(mesh, file.name);
          if (part) leaves.push(part);
        }
        if (leaves.length === 0) throw new Error('STEP 里没有可用网格');
        infoMsg = `已导入 STEP：${leaves.length} 个网格（整体选中，右键可拆分）`;
      } else if (ext === 'stl') {
        const geom = await new STLLoader().loadAsync(url);
        const g = geom.index ? geom.toNonIndexed() : geom;
        g.computeBoundingBox();
        const c = g.boundingBox.getCenter(new THREE.Vector3());
        g.translate(-c.x, -c.y, -c.z);
        if (!g.attributes.normal) g.computeVertexNormals();
        leaves.push(
          makePart('imported', {
            name: file.name.replace(/\.stl$/i, ''),
            params: {
              positions: Array.from(g.attributes.position.array),
              normals: Array.from(g.attributes.normal.array),
            },
            position: [c.x, c.y, c.z],
          }),
        );
        g.dispose();
        infoMsg = `已导入 STL：${file.name}`;
      } else {
        const gltf = await new GLTFLoader().loadAsync(url);
        gltf.scene.updateMatrixWorld(true);
        let idx = 0;
        gltf.scene.traverse((obj) => {
          if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
          let g = obj.geometry.clone();
          if (g.index) g = g.toNonIndexed();
          g.applyMatrix4(obj.matrixWorld);
          if (!g.attributes.normal) g.computeVertexNormals();
          g.computeBoundingBox();
          const c = g.boundingBox.getCenter(new THREE.Vector3());
          g.translate(-c.x, -c.y, -c.z);
          idx += 1;
          leaves.push(
            makePart('imported', {
              name: (obj.name || file.name.replace(/\.(glb|gltf)$/i, '')) + (idx > 1 ? ' ' + idx : ''),
              params: {
                positions: Array.from(g.attributes.position.array),
                normals: Array.from(g.attributes.normal.array),
              },
              position: [c.x, c.y, c.z],
            }),
          );
          g.dispose();
        });
        if (leaves.length === 0) throw new Error('模型里没有可用的网格');
        infoMsg = `已导入模型：${leaves.length} 个网格`;
      }

      const assembled = wrapInAssembly(rootName, leaves, centerRoot);
      const root = assembled[0];
      updateParts((prev) => [...prev, ...assembled]);
      setSelectedIds([root.id]);
      setExpanded(new Set());
      setStatus(infoMsg + ' · 右键左侧零件可拆分');
      fitView();
    } catch (err) {
      console.error(err);
      setStatus('导入失败：' + (err?.message || String(err)));
    } finally {
      URL.revokeObjectURL(url);
      setImporting(false);
    }
  };

  const nameOf = (id) => byId.get(id)?.name || id;
  const collidingIds = checkResult?.collidingIds || EMPTY_ARR;
  const collidingSet = useMemo(() => new Set(collidingIds), [collidingIds]);
  const collidingTree = useMemo(() => {
    const set = new Set();
    for (const id of collidingIds) {
      let cur = byId.get(id);
      while (cur) {
        set.add(cur.id);
        cur = cur.parentId ? byId.get(cur.parentId) : null;
      }
    }
    return set;
  }, [collidingIds, byId]);

  const toggleExpanded = (id) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const leafCountOf = (id) => {
    let n = 0;
    for (const p of parts) {
      if (isGroup(p)) continue;
      let cur = p;
      let inside = false;
      while (cur) {
        if (cur.id === id) {
          inside = true;
          break;
        }
        cur = cur.parentId ? byId.get(cur.parentId) : null;
      }
      if (inside) n++;
    }
    return n;
  };

  const renderNode = (node, depth) => {
    const children = parts.filter((p) => p.parentId === node.id);
    const canExpand = node.kind === 'category' || (node.kind === 'assembly' && node.split);
    const isOpen = expanded.has(node.id);
    const selected = selectedIds.includes(node.id);
    const collidingNode = collidingTree.has(node.id);
    let sub = KIND_LABEL[node.kind] || node.kind;
    if (node.kind === 'assembly') {
      sub = node.split ? `已拆分 · ${leafCountOf(node.id)} 件` : `整体 · ${leafCountOf(node.id)} 件`;
    } else if (node.kind === 'category') {
      sub = `${children.length} 件`;
    }
    return (
      <div key={node.id}>
        <div
          className={
            'part-item' +
            (selected ? ' active' : '') +
            (collidingNode ? ' colliding' : '') +
            (node.kind === 'clearance' ? ' clearance' : '') +
            (isGroup(node) ? ' group-item' : '')
          }
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={(e) => {
            if (e.shiftKey) {
              setSelectedIds((prev) =>
                prev.includes(node.id) ? prev.filter((x) => x !== node.id) : [...prev, node.id],
              );
            } else {
              setSelectedIds([node.id]);
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenu({ x: e.clientX, y: e.clientY, id: node.id });
          }}
          title={node.name}
        >
          {canExpand ? (
            <button
              className="caret"
              onClick={(e) => {
                e.stopPropagation();
                toggleExpanded(node.id);
              }}
            >
              {isOpen ? '▾' : '▸'}
            </button>
          ) : (
            <span className="caret-space" />
          )}
          <div className="pi-main">
            <div className="pi-name">{node.name}</div>
            <div className="pi-kind">{sub}</div>
          </div>
          <button
            className="pi-del"
            title="删除"
            onClick={(e) => {
              e.stopPropagation();
              deleteNode(node.id);
            }}
          >
            ×
          </button>
        </div>
        {canExpand && isOpen && children.map((c) => renderNode(c, depth + 1))}
      </div>
    );
  };

  const roots = parts.filter((p) => !p.parentId);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          装配干涉检查器
          <span className="sub">mm · 中键旋转 / Shift+中键平移 / 左键框选 · 自动干涉检查</span>
        </div>
        <div className="toolbar">
          <div className="seg">
            {[
              ['translate', '移动'],
              ['rotate', '旋转'],
              ['scale', '缩放'],
            ].map(([m, label]) => (
              <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                {label}
              </button>
            ))}
          </div>
          <button onClick={fitView}>适应视图</button>
          <button onClick={loadDemo}>示例</button>
          <button onClick={saveProject}>保存工程</button>
          <button onClick={() => jsonInputRef.current?.click()}>载入工程</button>
          <button className="danger" onClick={clearAll}>清空</button>
          <input ref={jsonInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleLoadProject} />
        </div>
      </header>

      <div className="main">
        <aside className="left">
          <div className="section-title">添加零件</div>
          <div className="add-grid">
            <button onClick={() => addPart('box')}>盒子</button>
            <button onClick={() => addPart('cylinder')}>圆柱</button>
            <button onClick={() => addPart('sphere')}>球体</button>
            <button onClick={() => addPart('cone')}>圆锥</button>
            <button className="wide clearance" onClick={() => addPart('clearance')}>
              + 插头空间（间隙）
            </button>
          </div>

          <div className="section-title">导入模型</div>
          <button className="wide" disabled={importing} onClick={() => modelInputRef.current?.click()}>
            {importing ? '导入中…' : '导入 EDA / STEP / STL / GLB'}
          </button>
          <div className="hint" style={{ marginTop: 4 }}>
            嘉立创EDA .epro2 · STEP .step/.stp · STL · GLB/GLTF
          </div>
          <input
            ref={modelInputRef}
            type="file"
            accept=".epro2,.step,.stp,.stl,.glb,.gltf"
            style={{ display: 'none' }}
            onChange={handleImportModel}
          />

          <div className="section-title">零件列表（{roots.length}）</div>
          <div className="part-list">
            {roots.length === 0 && <div className="empty">还没有零件</div>}
            {roots.map((p) => renderNode(p, 0))}
          </div>
        </aside>

        <Viewport
          parts={parts}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          transformMode={mode}
          onTransform={handleTransform}
          onMultiTransform={handleMultiTransform}
          collidingIds={collidingIds}
          fitToken={fitToken}
        />

        <aside className="right">
          <div className="section-title">属性</div>
          {selectedIds.length === 0 && (
            <div className="empty">左键点选 / 拖框选零件；右键左侧列表可拆分整体</div>
          )}
          {selectedIds.length > 1 && (
            <div className="prop">
              <div className="hint">已选 {selectedIds.length} 个零件</div>
              <div className="hint" style={{ marginTop: 6 }}>
                拖中间手柄可一起移动/旋转/缩放；Shift+左键可增减选择。
              </div>
              <div className="btn-row">
                <button
                  className="danger"
                  onClick={() => {
                    const ids = new Set();
                    for (const id of selectedIds) {
                      for (const x of descendantIds(parts, id)) ids.add(x);
                      ids.add(id);
                    }
                    updateParts((prev) => prev.filter((p) => !ids.has(p.id)));
                    setSelectedIds([]);
                  }}
                >
                  删除所选
                </button>
              </div>
            </div>
          )}
          {selectedNode && (
            <div className="prop">
              <label>名称</label>
              <input
                type="text"
                value={selectedNode.name}
                onChange={(e) => updatePart(selectedNode.id, { name: e.target.value })}
              />
              <div className="hint">
                类型：
                {selectedNode.kind === 'assembly'
                  ? selectedNode.split
                    ? '整体（已拆分）'
                    : '整体（右键左侧可拆分为分类）'
                  : selectedNode.kind === 'category'
                    ? '分类组'
                    : KIND_LABEL[selectedNode.kind] || selectedNode.kind}
              </div>

              {!isGroup(selectedNode) && PARAM_FIELDS[selectedNode.kind] && (
                <>
                  <div className="sub-title">几何尺寸（mm）</div>
                  {PARAM_FIELDS[selectedNode.kind].map(([k, label]) => (
                    <div className="row" key={k}>
                      <label>{label}</label>
                      <NumInput
                        value={selectedNode.params[k]}
                        step={0.1}
                        onChange={(v) =>
                          updatePart(selectedNode.id, {
                            params: { ...selectedNode.params, [k]: v },
                          })
                        }
                      />
                    </div>
                  ))}
                </>
              )}

              <div className="sub-title">位置（mm）</div>
              {['X', 'Y', 'Z'].map((axis, i) => (
                <div className="row" key={'pos' + axis}>
                  <label>{axis}</label>
                  <NumInput
                    value={selectedNode.position[i]}
                    step={0.1}
                    onChange={(v) => {
                      const pos = [...selectedNode.position];
                      pos[i] = v;
                      updatePart(selectedNode.id, { position: pos });
                    }}
                  />
                </div>
              ))}

              <div className="sub-title">旋转（度）</div>
              {['X', 'Y', 'Z'].map((axis, i) => (
                <div className="row" key={'rot' + axis}>
                  <label>{axis}</label>
                  <NumInput
                    value={(selectedNode.rotation[i] * 180) / Math.PI}
                    step={5}
                    onChange={(v) => {
                      const rot = [...selectedNode.rotation];
                      rot[i] = (v * Math.PI) / 180;
                      updatePart(selectedNode.id, { rotation: rot });
                    }}
                  />
                </div>
              ))}

              <div className="sub-title">缩放</div>
              {['X', 'Y', 'Z'].map((axis, i) => (
                <div className="row" key={'scl' + axis}>
                  <label>{axis}</label>
                  <NumInput
                    value={selectedNode.scale[i]}
                    step={0.05}
                    onChange={(v) => {
                      if (v === 0) return;
                      const scl = [...selectedNode.scale];
                      scl[i] = v;
                      updatePart(selectedNode.id, { scale: scl });
                    }}
                  />
                </div>
              ))}

              <div className="btn-row">
                {!isGroup(selectedNode) && (
                  <button onClick={() => duplicateNode(selectedNode.id)}>复制</button>
                )}
                <button className="danger" onClick={() => deleteNode(selectedNode.id)}>删除</button>
              </div>
              {selectedNode.kind === 'clearance' && (
                <div className="note">这是插头/操作空间，参与遮挡检查，本身不算实体碰撞。</div>
              )}
              {selectedNode.kind === 'component' && (
                <div className="note">
                  {selectedNode.params.footprint || ''}：按封装自动生成的长方体碰撞体（mm）。
                </div>
              )}
            </div>
          )}

          <div className="section-title">干涉结果（自动）</div>
          <div className="result">
            {parts.length === 0 && <div className="empty">还没有零件</div>}
            {parts.length > 0 && !checkResult && <div className="empty">检查中…</div>}
            {checkResult &&
              checkResult.solidPairs.length === 0 &&
              checkResult.clearanceHits.length === 0 && (
                <div className="ok">✓ 没有发现干涉</div>
              )}
            {checkResult?.solidPairs.map(([a, b]) => (
              <div className="bad" key={a + b}>
                「{nameOf(a)}」和「{nameOf(b)}」互相干涉
              </div>
            ))}
            {checkResult?.clearanceHits.map((h, i) => (
              <div className="bad" key={h.clearanceId + h.partId + i}>
                「{nameOf(h.partId)}」挡住了「{nameOf(h.clearanceId)}」
              </div>
            ))}
          </div>
        </aside>
      </div>

      <footer className="statusbar">{status}</footer>

      {menu && (
        <div
          className="ctx-menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {(() => {
            const node = byId.get(menu.id);
            if (!node) return null;
            const items = [];
            if (node.kind === 'assembly' && !node.split) {
              items.push(
                <button key="split" onClick={() => doSplit(node.id)}>
                  拆分为分类（电阻 / 电容 / 芯片…）
                </button>,
              );
            }
            if (node.kind === 'assembly' && node.split) {
              items.push(
                <button key="merge" onClick={() => doMerge(node.id)}>
                  合并回整体
                </button>,
              );
            }
            if (node.kind === 'category') {
              items.push(
                <button
                  key="merge2"
                  onClick={() => {
                    const rootId = byId.get(node.parentId)?.id;
                    if (rootId) doMerge(rootId);
                  }}
                >
                  合并回整体
                </button>,
              );
            }
            if (items.length === 0) {
              items.push(
                <div key="none" className="ctx-none">
                  单个零件（无可拆分项）
                </div>,
              );
            }
            return items;
          })()}
        </div>
      )}
    </div>
  );
}
