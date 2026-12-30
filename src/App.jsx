import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  Box, Circle, Cone, Cylinder, Download, Eye, EyeOff, FileBox, Grid3X3,
  Layers3, Maximize2, Minus, Move3D, PackagePlus, PanelTop, Redo2, Rotate3D,
  Search, Settings2, SlidersHorizontal, Sparkles, Square, Trash2, Undo2,
  Upload, Wrench, X,
} from 'lucide-react';
import Viewport from './Viewport.jsx';
import {
  FAMILIES, LABELS, PRESETS, SHAPES, fieldsFor, validParams,
} from './catalog.js';
import {
  KIND_LABEL, clonePart, descendantIds, isGroup, makePart, makeGroup, makeGeometry,
  mergeAssembly, runInterferenceCheck, splitAssembly,
} from './model.js';
import { newDocument, parseProject, serializeProject, startHistory, historyReducer } from './project.js';
import { placePart, arrayCopies, applyMesh, surfacePose, uniqueName } from './placement.js';
import { usbExample } from './example.js';
import { importModel } from './importModel.js';

const EMPTY = [];
const iconFor = {
  box: Box, plane: Square, cylinder: Cylinder, sphere: Circle, icosphere: Circle,
  cone: Cone, torus: Circle, prism: Cylinder, capsule: Circle, rounded: Box,
  tube: Circle, washer: Circle, nut: Circle, post: Cylinder, panel: PanelTop,
  clearance: Move3D, imported: FileBox, board: Layers3, component: PackagePlus,
};
function Icon({ kind, size = 15 }) {
  const C = iconFor[kind] || Wrench;
  return <C size={size} strokeWidth={1.7} />;
}
function NumInput({ value, onChange, step = 0.1 }) {
  const safe = Number.isFinite(Number(value)) ? Number(value) : 0;
  return <input type="number" step={step} value={Number(safe.toFixed(5))}
    onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n); }} />;
}
function ToolButton({ title, onClick, disabled, children, active, danger }) {
  return <button className={`tool-button${active ? ' active' : ''}${danger ? ' danger' : ''}`}
    title={title} disabled={disabled} onClick={onClick}>{children}</button>;
}
function Section({ title, icon, children, className = '' }) {
  return <section className={`panel-section ${className}`}><div className="panel-heading">{icon}{title}</div>{children}</section>;
}
function SearchResult({ kind, onClick }) {
  const [label, , keywords] = SHAPES[kind] || PRESETS[kind] || [LABELS[kind], {}, ''];
  return <button className="catalog-item" onClick={onClick}><Icon kind={kind} /><span>{label}</span><small>{keywords}</small></button>;
}
export default function App() {
  const [history, dispatch] = useReducer(historyReducer, undefined, () => startHistory(newDocument()));
  const { doc } = history;
  const { parts, selected, expanded, includeTouch } = doc;
  const [mode, setMode] = useState('translate');
  const [wireframe, setWireframe] = useState(false);
  const [pendingKind, setPendingKind] = useState(null);
  const [search, setSearch] = useState('');
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(null);
  const [checkResult, setCheckResult] = useState(null);
  const [status, setStatus] = useState('Shift+A 添加零件 · 中键旋转 · Shift+中键平移 · 左键拖框选');
  const [fitToken, setFitToken] = useState(0);
  const [importing, setImporting] = useState(false);
  const inputRef = useRef(null);
  const projectRef = useRef(null);
  const byId = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);
  const selectedNode = selected.length === 1 ? byId.get(selected[0]) : null;
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const edit = (patch, group) => dispatch({ type: 'edit', patch, group });
  const view = (patch) => dispatch({ type: 'view', patch });
  const setParts = (next, group) => edit((d) => ({ parts: typeof next === 'function' ? next(d.parts) : next }), group);
  const select = (ids) => view({ selected: ids });
  const updatePart = (id, patch, group) => setParts((prev) => prev.map((p) => p.id === id ? { ...p, ...patch } : p), group);
  const setExpanded = (next) => view({ expanded: typeof next === 'function' ? next(expanded) : next });

  useEffect(() => {
    const timer = setTimeout(() => {
      try { setCheckResult(parts.length ? runInterferenceCheck(parts, { includeTouch }) : null); }
      catch (err) { console.error(err); setStatus('检测失败：' + err.message); }
    }, 120);
    return () => clearTimeout(timer);
  }, [parts, includeTouch]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') { setPalette(false); setMenu(null); setPendingKind(null); return; }
      if (e.shiftKey && e.key.toLowerCase() === 'a') { e.preventDefault(); setPalette(true); setSearch(''); setPendingKind(null); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault(); dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault(); dispatch({ type: 'redo' });
      } else if (e.key.toLowerCase() === 'f') setFitToken((x) => x + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const addPart = (kind, placement = {}) => {
    const target = selectedNode && !isGroup(selectedNode) ? selectedNode : null;
    const part = placePart(kind, parts, { target, ...placement });
    setParts((prev) => [...prev, part]);
    select([part.id]);
    setStatus(`已添加 ${part.name} · 可在属性中细分、倒角或改尺寸`);
    setPalette(false);
  };
  const duplicate = (id) => {
    const source = byId.get(id);
    if (!source || isGroup(source)) return;
    const copy = clonePart(source);
    copy.name = uniqueName(parts, copy.name);
    setParts((prev) => [...prev, copy]);
    select([copy.id]);
    setStatus('已复制：' + copy.name);
  };
  const deleteNode = (id) => {
    const ids = descendantIds(parts, id);
    setParts((prev) => prev.filter((p) => !ids.has(p.id)));
    select(selected.filter((x) => !ids.has(x)));
    setExpanded((old) => { const n = new Set(old); ids.forEach((x) => n.delete(x)); return n; });
    setMenu(null); setStatus('已删除所选零件');
  };
  const toggleVisible = (id) => updatePart(id, { visible: !(byId.get(id)?.visible !== false) });
  const loadExample = () => {
    const { parts: example } = usbExample();
    edit({ parts: example, selected: [], expanded: new Set(), title: 'USB-C 装配检查示例' });
    setFitToken((x) => x + 1);
    setStatus('已载入 USB-C 装配示例 · 挡块覆盖插头空间');
  };
  const clearAll = () => {
    if (!parts.length || window.confirm('清空当前工程？')) {
      edit({ parts: [], selected: [], expanded: new Set(), title: '未命名工程' });
      setStatus('已清空工程');
    }
  };
  const save = () => {
    const blob = new Blob([serializeProject(doc)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = (doc.title || '装配工程') + '.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000); setStatus('工程已保存为 JSON');
  };
  const loadFile = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    try {
      const parsed = parseProject(await file.text(), file.name.replace(/\.json$/i, ''));
      edit(parsed); setStatus(`已载入 ${file.name} · 可用 Ctrl+Z 回退`); setFitToken((x) => x + 1);
    } catch (err) { setStatus('载入失败：' + err.message); }
  };
  const importFile = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    setImporting(true);
    try {
      const { assembled, infoMsg } = await importModel(file);
      setParts((prev) => [...prev, ...assembled]); select([assembled[0].id]);
      setStatus(infoMsg + ' · 可右键装配体拆分分类'); setFitToken((x) => x + 1);
    } catch (err) { console.error(err); setStatus('导入失败：' + err.message); }
    finally { setImporting(false); }
  };
  const split = (id) => { setParts((prev) => splitAssembly(prev, id)); setExpanded(new Set([...expanded, id])); select([id]); setMenu(null); };
  const merge = (id) => { setParts((prev) => mergeAssembly(prev, id)); select([id]); setMenu(null); };
  const doArray = () => {
    if (!selected.length) return;
    const result = arrayCopies(parts, selected, 2, [20, 0, 0]);
    edit({ parts: result.parts, selected: result.selected });
    setStatus('已沿 X 轴阵列复制 2 份');
  };
  const applyModifier = (kind) => {
    if (!selectedNode || isGroup(selectedNode)) return;
    const next = applyMesh(selectedNode);
    updatePart(selectedNode.id, next);
    setStatus('已应用当前网格修改，参数变为导入网格');
  };

  const roots = parts.filter((p) => !p.parentId);
  const collisions = checkResult?.collidingIds || EMPTY;
  const collisionSet = useMemo(() => new Set(collisions), [collisions]);
  const collisionTree = useMemo(() => {
    const out = new Set();
    for (const id of collisions) for (let p = byId.get(id); p; p = byId.get(p.parentId)) out.add(p.id);
    return out;
  }, [collisions, byId]);

  const childrenOf = (id) => parts.filter((p) => p.parentId === id);
  const renderNode = (node, depth = 0) => {
    const children = childrenOf(node.id);
    const canExpand = isGroup(node) && children.length > 0;
    const open = expanded.has(node.id);
    const bad = collisionTree.has(node.id);
    return <div key={node.id}>
      <div className={`tree-row${selectedSet.has(node.id) ? ' selected' : ''}${bad ? ' colliding' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }} onClick={(e) => {
          if (e.shiftKey) select(selected.includes(node.id) ? selected.filter((x) => x !== node.id) : [...selected, node.id]);
          else select([node.id]);
        }} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, id: node.id }); }}>
        <button className="tree-caret" onClick={(e) => { e.stopPropagation(); if (canExpand) setExpanded((old) => { const n = new Set(old); n.has(node.id) ? n.delete(node.id) : n.add(node.id); return n; }); }}>{canExpand ? (open ? '▾' : '▸') : '·'}</button>
        <span className="tree-icon"><Icon kind={node.kind} size={14} /></span>
        <span className="tree-label"><strong>{node.name}</strong><small>{KIND_LABEL[node.kind] || node.kind}{isGroup(node) ? ` · ${children.length} 项` : ''}</small></span>
        <button className="eye" title={node.visible === false ? '显示' : '隐藏'} onClick={(e) => { e.stopPropagation(); toggleVisible(node.id); }}>{node.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}</button>
      </div>
      {canExpand && open && children.map((child) => renderNode(child, depth + 1))}
    </div>;
  };

  const catalogSearch = search.trim().toLowerCase();
  const catalogKinds = Object.keys({ ...SHAPES, ...PRESETS }).filter((kind) => {
    if (!catalogSearch) return true;
    const entry = SHAPES[kind] || PRESETS[kind];
    return [kind, ...entry].join(' ').toLowerCase().includes(catalogSearch);
  });
  const filteredFamilies = FAMILIES.map(([name, kinds]) => [name, kinds.filter((k) => catalogKinds.includes(k))]).filter(([, kinds]) => kinds.length);

  return <div className="app" onPointerDown={(e) => { if (menu && !e.target.closest('.context-menu')) setMenu(null); }}>
    <header className="topbar">
      <div className="brand"><Sparkles size={18} /> 装配干涉检查器 <span>毫米 · 碰撞体积 · 装配空间</span></div>
      <div className="toolbar">
        <div className="mode-group">
          {[['translate', '移动', Move3D], ['rotate', '旋转', Rotate3D], ['scale', '缩放', SlidersHorizontal]].map(([key, label, C]) =>
            <ToolButton key={key} active={mode === key} title={label} onClick={() => setMode(key)}><C size={14} />{label}</ToolButton>)}
        </div>
        <ToolButton title="撤销 Ctrl+Z" disabled={!history.past.length} onClick={() => dispatch({ type: 'undo' })}><Undo2 size={15} /></ToolButton>
        <ToolButton title="重做 Ctrl+Y" disabled={!history.future.length} onClick={() => dispatch({ type: 'redo' })}><Redo2 size={15} /></ToolButton>
        <ToolButton title="适应视图 F" onClick={() => setFitToken((x) => x + 1)}><Maximize2 size={15} /></ToolButton>
        <ToolButton title="线框预览" active={wireframe} onClick={() => setWireframe((x) => !x)}><Grid3X3 size={15} /></ToolButton>
        <ToolButton title="新建工程" onClick={() => { edit({ parts: [], selected: [], expanded: new Set(), title: '未命名工程' }); setStatus('已新建工程'); }}><Minus size={15} /></ToolButton>
        <ToolButton title="载入 USB-C 示例" onClick={loadExample}>示例</ToolButton>
        <ToolButton title="保存工程" onClick={save}><Download size={15} /></ToolButton>
        <ToolButton title="载入工程" onClick={() => projectRef.current?.click()}><Upload size={15} /></ToolButton>
        <ToolButton title="清空工程" danger onClick={clearAll}><Trash2 size={15} /></ToolButton>
        <input ref={projectRef} hidden type="file" accept=".json" onChange={loadFile} />
      </div>
    </header>
    <div className="workspace">
      <aside className="left-panel">
        <Section title="快捷放置" icon={<PackagePlus size={15} />}>
          <button className="shortcut-search" onClick={() => setPalette(true)}><Search size={14} /> 搜索零件… <kbd>Shift A</kbd></button>
          <div className="catalog-family-list">
            {filteredFamilies.map(([family, kinds]) => <div key={family} className="catalog-family"><h4>{family}</h4><div className="catalog-grid">{kinds.map((kind) =>
              <SearchResult key={kind} kind={kind} onClick={(e) => e.shiftKey ? (setPendingKind(kind), setPalette(false), setStatus('单击视口表面放置 ' + (LABELS[kind] || kind))) : addPart(kind)} />)}</div></div>)}
          </div>
        </Section>
        <Section title="导入模型" icon={<Upload size={15} />}>
          <button className="wide-action" disabled={importing} onClick={() => inputRef.current?.click()}>{importing ? '解析模型中…' : 'EDA / STEP / STL / GLB'}</button>
          <p className="micro">导入后默认作为装配体。右键装配体可按分类拆分。</p>
          <input ref={inputRef} hidden type="file" accept=".epro2,.step,.stp,.stl,.glb,.gltf" onChange={importFile} />
        </Section>
        <Section title={`零件层级 · ${roots.length}`} icon={<Layers3 size={15} />}>
          <div className="tree">{roots.length ? roots.map((root) => renderNode(root)) : <div className="empty">点击快捷放置开始</div>}</div>
        </Section>
      </aside>
      <main className={`viewport-wrap${pendingKind ? ' placing' : ''}`}>
        <Viewport parts={parts} selectedIds={selected} onSelectionChange={select} transformMode={mode}
          onTransform={(id, t) => updatePart(id, t, 'transform')}
          onMultiTransform={(updates) => setParts((prev) => prev.map((p) => updates.some((u) => u.id === p.id) ? { ...p, ...updates.find((u) => u.id === p.id) } : p), 'transform')}
          collidingIds={collisions} fitToken={fitToken} wireframe={wireframe} placingKind={pendingKind} onPlace={(kind, point, normal) => {
          const seed = makePart(kind);
          const part = placePart(kind, parts, { pose: surfacePose(seed, point, normal) });
          setParts((prev) => [...prev, part]); select([part.id]); setPendingKind(null);
        }} />
        <div className="viewport-hint"><span>中键旋转</span><span>Shift+中键平移</span><span>滚轮缩放</span><span>F 适应</span></div>
      </main>
      <aside className="right-panel">
        <Section title="属性" icon={<Settings2 size={15} />}>
          {!selectedNode && <div className="empty">{selected.length > 1 ? `已选 ${selected.length} 项，可用中间手柄变换` : '选中零件查看尺寸、细分和变换'}</div>}
          {selectedNode && <PropertyPanel node={selectedNode} updatePart={updatePart} duplicate={duplicate} deleteNode={deleteNode} applyModifier={applyModifier} />}
        </Section>
        <Section title="检测选项" icon={<Wrench size={15} />}>
          <label className="check-line"><input type="checkbox" checked={includeTouch} onChange={(e) => edit({ includeTouch: e.target.checked })} /> 贴面也算干涉</label>
          <p className="micro">关闭时，两个零件仅接触表面不会标红。插头空间始终按实体内部检测。</p>
        </Section>
        <Section title="干涉结果" icon={<Wrench size={15} />}>
          {!parts.length && <div className="empty">还没有零件</div>}
          {parts.length && !checkResult && <div className="empty">检查中…</div>}
          {checkResult && !checkResult.solidPairs.length && !checkResult.clearanceHits.length && <div className="result-ok">✓ 没有发现干涉</div>}
          {checkResult?.solidPairs.map(([a, b]) => <div className="result-bad" key={a + b}>实体重叠<br /><b>{byId.get(a)?.name}</b> · {byId.get(b)?.name}</div>)}
          {checkResult?.clearanceHits.map((h, i) => <div className="result-bad" key={h.clearanceId + h.partId + i}>插头空间被挡住<br /><b>{byId.get(h.partId)?.name}</b> → {byId.get(h.clearanceId)?.name}</div>)}
        </Section>
      </aside>
    </div>
    <footer className="statusbar"><span>{status}</span><span>{parts.length} 个对象 · {checkResult?.checked || 0} 个实体参与检测 · {history.past.length} 步可撤销</span></footer>
    {palette && <div className="palette-backdrop" onPointerDown={() => setPalette(false)}><div className="palette" onPointerDown={(e) => e.stopPropagation()}>
      <div className="palette-head"><Search size={16} /><input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索盒子、圆环、USB-C…" /><button onClick={() => setPalette(false)}><X size={16} /></button></div>
      <div className="palette-results">{catalogKinds.map((kind) => <SearchResult key={kind} kind={kind} onClick={(e) => e.shiftKey ? (setPendingKind(kind), setPalette(false), setStatus('单击视口表面放置 ' + (LABELS[kind] || kind))) : addPart(kind)} />)}</div>
    </div></div>}
    {menu && <div className="context-menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
      {byId.get(menu.id)?.kind === 'assembly' && !byId.get(menu.id).split && <button onClick={() => split(menu.id)}>拆分为分类</button>}
      {byId.get(menu.id)?.kind === 'assembly' && byId.get(menu.id).split && <button onClick={() => merge(menu.id)}>合并回整体</button>}
      {byId.get(menu.id)?.kind === 'category' && <button onClick={() => merge(byId.get(menu.id).parentId)}>合并回整体</button>}
      {!isGroup(byId.get(menu.id)) && <><button onClick={() => duplicate(menu.id)}>复制零件</button><button onClick={() => deleteNode(menu.id)}>删除</button></>}
      <button onClick={doArray}>阵列复制 2 份</button>
    </div>}
  </div>;
}

function PropertyPanel({ node, updatePart, duplicate, deleteNode, applyModifier }) {
  const fields = fieldsFor(node);
  const p = node.params || {};
  const m = node.modifiers || {};
  const canModify = !isGroup(node) && node.kind !== 'board' && node.kind !== 'component' && node.kind !== 'clearance';
  const setParams = (key, value) => updatePart(node.id, { params: validParams(node.kind, { ...p, [key]: value }) }, 'params-' + node.id + '-' + key);
  return <div className="properties">
    <input className="name-input" value={node.name} onChange={(e) => updatePart(node.id, { name: e.target.value }, 'name-' + node.id)} />
    <div className="type-line"><Icon kind={node.kind} /> {KIND_LABEL[node.kind] || node.kind}</div>
    {fields.length > 0 && <><h4>几何尺寸 · mm</h4>{fields.map(({ key, label, integer }) => <div className="prop-row" key={key}><label>{label}</label><NumInput value={p[key]} step={integer ? 1 : 0.1} onChange={(v) => setParams(key, v)} /></div>)}</>}
    {canModify && <><h4>网格修改 · {makeGeometry(node).userData.faces.toLocaleString()} 面</h4>
      <div className="prop-row"><label>细分级别</label><select value={m.level || 0} onChange={(e) => updatePart(node.id, { modifiers: { ...m, level: Number(e.target.value) } }, 'modifier-level-' + node.id)}>{[0,1,2,3,4].map((x) => <option key={x} value={x} disabled={x > makeGeometry(node).userData.maxLevel}>{x} · {x ? '四倍面数' : '原始'}</option>)}</select></div>
      <label className="check-line"><input type="checkbox" checked={m.smooth === true} onChange={(e) => updatePart(node.id, { modifiers: { ...m, smooth: e.target.checked } }, 'modifier-smooth-' + node.id)} /> 平滑曲面（Loop）</label>
      <div className="prop-row"><label>倒角半径</label><NumInput value={m.bevel || 0} step={0.1} onChange={(v) => updatePart(node.id, { modifiers: { ...m, bevel: v } }, 'modifier-bevel-' + node.id)} /></div>
      <div className="prop-row"><label>倒角分段</label><NumInput value={m.segments || 3} step={1} onChange={(v) => updatePart(node.id, { modifiers: { ...m, segments: v } }, 'modifier-segments-' + node.id)} /></div>
      <button className="wide-action" onClick={() => applyModifier(node.kind)}>应用为网格</button>
    </>}
    {node.kind === 'clearance' && <div className="tip">侧向余量和拔出行程会扩大检查空间。行程沿插头本地 Z 轴。</div>}
    <h4>位置 · mm</h4>{['X','Y','Z'].map((axis, i) => <div className="prop-row" key={'p'+axis}><label>{axis}</label><NumInput value={node.position[i]} onChange={(v) => { const a = [...node.position]; a[i] = v; updatePart(node.id, { position: a }, 'position-' + node.id + '-' + i); }} /></div>)}
    <h4>旋转 · 度</h4>{['X','Y','Z'].map((axis, i) => <div className="prop-row" key={'r'+axis}><label>{axis}</label><NumInput value={node.rotation[i] * 180 / Math.PI} step={5} onChange={(v) => { const a = [...node.rotation]; a[i] = v * Math.PI / 180; updatePart(node.id, { rotation: a }, 'rotation-' + node.id + '-' + i); }} /></div>)}
    <h4>缩放</h4>{['X','Y','Z'].map((axis, i) => <div className="prop-row" key={'s'+axis}><label>{axis}</label><NumInput value={node.scale[i]} step={0.05} onChange={(v) => { const a = [...node.scale]; a[i] = v || 0.01; updatePart(node.id, { scale: a }, 'scale-' + node.id + '-' + i); }} /></div>)}
    <div className="action-row"><button onClick={() => duplicate(node.id)}><PackagePlus size={14} />复制</button><button className="danger" onClick={() => deleteNode(node.id)}><Trash2 size={14} />删除</button></div>
  </div>;
}
