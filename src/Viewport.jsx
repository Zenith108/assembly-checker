import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { makeGeometry, geometryKey, isGroup } from './model.js';

export default function Viewport({
  parts,
  selectedIds,
  onSelectionChange,
  transformMode,
  onTransform,
  onMultiTransform,
  collidingIds,
  fitToken,
  wireframe = false,
  placingKind = null,
  onPlace,
}) {
  const containerRef = useRef(null);
  const sceneRef = useRef(null);
  const meshesRef = useRef(new Map());
  const proxyRef = useRef(null);
  const multiDragRef = useRef(null);
  const lastFitRef = useRef(0);
  const interactiveRef = useRef({});
  // keep latest props for event handlers
  interactiveRef.current = { parts, selectedIds, onSelectionChange, onTransform, onMultiTransform, placingKind, onPlace };
  const partsRef = useRef(parts);
  partsRef.current = parts;

  // ---- init scene once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x12141a);

    const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.05, 20000);
    camera.position.set(70, 60, 90);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xffffff, 0x30354a, 1.25);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xffffff, 1.9);
    dir.position.set(60, 120, 80);
    scene.add(dir);
    const dir2 = new THREE.DirectionalLight(0x8fa8ff, 0.6);
    dir2.position.set(-80, -60, -100);
    scene.add(dir2);

    const grid = new THREE.GridHelper(300, 60, 0x3d4456, 0x242936);
    scene.add(grid);
    const axes = new THREE.AxesHelper(8);
    axes.position.set(0, 0.002, 0);
    scene.add(axes);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.12;
    orbit.target.set(0, 0, 0);

    // Blender-style buttons: middle = rotate (or pan with shift), right = pan, left = select/box-select
    let shiftDown = false;
    const applyOrbitButtons = () => {
      orbit.mouseButtons = {
        LEFT: null,
        MIDDLE: shiftDown ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE,
        RIGHT: THREE.MOUSE.PAN,
      };
    };
    applyOrbitButtons();
    const onKeyDown = (e) => {
      if (e.key === 'Shift' && !shiftDown) {
        shiftDown = true;
        applyOrbitButtons();
      }
    };
    const onKeyUp = (e) => {
      if (e.key === 'Shift' && shiftDown) {
        shiftDown = false;
        applyOrbitButtons();
      }
    };
    const onBlur = () => {
      shiftDown = false;
      applyOrbitButtons();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setSize(0.85);
    scene.add(transform.getHelper());

    const proxy = new THREE.Group();
    proxy.visible = false;
    scene.add(proxy);
    proxyRef.current = proxy;

    const leafObjects = () => [...meshesRef.current.values()].filter((o) => o.isMesh);

    const selectableIdFor = (leafId) => {
      const byId = new Map(partsRef.current.map((p) => [p.id, p]));
      let cur = byId.get(leafId);
      let sel = leafId;
      while (cur) {
        if (cur.kind === 'assembly' && !cur.split) sel = cur.id;
        cur = cur.parentId ? byId.get(cur.parentId) : null;
      }
      return sel;
    };

    const dedupeTopmost = (ids) => {
      const byId = new Map(partsRef.current.map((p) => [p.id, p]));
      const set = new Set(ids);
      const out = [];
      for (const id of set) {
        let p = byId.get(id);
        let hasAncestor = false;
        let cur = p?.parentId;
        while (cur) {
          if (set.has(cur)) {
            hasAncestor = true;
            break;
          }
          cur = byId.get(cur)?.parentId;
        }
        if (!hasAncestor) out.push(id);
      }
      return out;
    };

    transform.addEventListener('dragging-changed', (e) => {
      orbit.enabled = !e.value;
      if (e.value) {
        const sel = interactiveRef.current.selectedIds || [];
        if (transform.object === proxy && sel.length > 0) {
          const targets = dedupeTopmost(sel)
            .map((id) => meshesRef.current.get(id))
            .filter(Boolean);
          const initProxyWorldInv = proxy.matrixWorld.clone().invert();
          const entries = targets.map((obj) => ({
            id: obj.userData.partId,
            obj,
            world: obj.matrixWorld.clone(),
            parentInv: obj.parent ? obj.parent.matrixWorld.clone().invert() : new THREE.Matrix4(),
            parent: obj.parent,
          }));
          multiDragRef.current = { initProxyWorldInv, entries };
        } else {
          multiDragRef.current = null;
        }
      } else {
        multiDragRef.current = null;
      }
    });

    transform.addEventListener('objectChange', () => {
      const obj = transform.object;
      if (!obj) return;
      const md = multiDragRef.current;
      if (obj === proxy && md) {
        const delta = proxy.matrixWorld.clone().multiply(md.initProxyWorldInv);
        const updates = [];
        for (const entry of md.entries) {
          const newWorld = delta.clone().multiply(entry.world);
          const local = entry.parentInv.clone().multiply(newWorld);
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          const scl = new THREE.Vector3();
          local.decompose(pos, quat, scl);
          const eul = new THREE.Euler().setFromQuaternion(quat, 'XYZ');
          updates.push({
            id: entry.id,
            position: [pos.x, pos.y, pos.z],
            rotation: [eul.x, eul.y, eul.z],
            scale: [scl.x, scl.y, scl.z],
          });
        }
        interactiveRef.current.onMultiTransform?.(updates);
      } else {
        const id = obj.userData.partId;
        if (!id) return;
        interactiveRef.current.onTransform?.(id, {
          position: [obj.position.x, obj.position.y, obj.position.z],
          rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
          scale: [obj.scale.x, obj.scale.y, obj.scale.z],
        });
      }
    });

    // ---------- click / marquee selection (left button)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const marquee = document.createElement('div');
    marquee.style.cssText =
      'position:absolute;border:1px solid #7fb2ff;background:rgba(90,140,255,0.15);pointer-events:none;display:none;z-index:20;';
    container.appendChild(marquee);
    let dragStart = null; // {x,y,clientX,clientY,shift}
    let dragMoved = false;
    const DRAG_THRESHOLD = 5;

    const pointSelect = (e, shift) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const objs = leafObjects().filter((o) => {
        // only visible in hierarchy
        let cur = o;
        while (cur) {
          if (cur.visible === false) return false;
          cur = cur.parent;
        }
        return true;
      });
      const hits = raycaster.intersectObjects(objs, false);
      const curSel = interactiveRef.current.selectedIds || [];
      if (hits.length > 0) {
        const leafId = hits[0].object.userData.partId;
        const selId = selectableIdFor(leafId);
        if (shift) {
          const next = curSel.includes(selId)
            ? curSel.filter((x) => x !== selId)
            : [...curSel, selId];
          interactiveRef.current.onSelectionChange?.(next);
        } else {
          interactiveRef.current.onSelectionChange?.([selId]);
        }
      } else if (!shift) {
        interactiveRef.current.onSelectionChange?.([]);
      }
    };

    const onPointerDown = (e) => {
      if (e.button !== 0) return;
      if (transform.axis || transform.dragging) return;
      const rect = renderer.domElement.getBoundingClientRect();
      dragStart = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        clientX: e.clientX,
        clientY: e.clientY,
        shift: e.shiftKey,
      };
      dragMoved = false;
    };
    const onWindowMove = (e) => {
      if (!dragStart) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      if (!dragMoved && Math.hypot(e.clientX - dragStart.clientX, e.clientY - dragStart.clientY) > DRAG_THRESHOLD) {
        dragMoved = true;
      }
      if (dragMoved) {
        const x0 = Math.min(dragStart.x, cx);
        const y0 = Math.min(dragStart.y, cy);
        const x1 = Math.max(dragStart.x, cx);
        const y1 = Math.max(dragStart.y, cy);
        marquee.style.display = 'block';
        marquee.style.left = x0 + 'px';
        marquee.style.top = y0 + 'px';
        marquee.style.width = x1 - x0 + 'px';
        marquee.style.height = y1 - y0 + 'px';
        dragStart.curX = x1;
        dragStart.curY = y1;
        dragStart.minX = x0;
        dragStart.minY = y0;
      }
    };
    const finishDrag = (e) => {
      if (!dragStart) return;
      const start = dragStart;
      dragStart = null;
      marquee.style.display = 'none';
      if (!dragMoved) {
        const placing = interactiveRef.current.placingKind;
        if (placing && !start.shift) {
          const rect = renderer.domElement.getBoundingClientRect();
          pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
          raycaster.setFromCamera(pointer, camera);
          const candidates = leafObjects().filter((o) => {
            for (let cur = o; cur; cur = cur.parent) if (!cur.visible) return false;
            return true;
          });
          const hit = raycaster.intersectObjects(candidates, false)[0];
          let point, normal;
          if (hit) {
            point = hit.point;
            normal = hit.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
          } else {
            point = raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
            normal = new THREE.Vector3(0, 1, 0);
          }
          if (point) interactiveRef.current.onPlace?.(placing, point, normal);
          return;
        }
        pointSelect(e, start.shift);
        return;
      }
      // marquee selection
      const rect = renderer.domElement.getBoundingClientRect();
      const minX = start.minX;
      const maxX = Math.max(start.minX, start.curX);
      const minY = start.minY;
      const maxY = Math.max(start.minY, start.curY);
      // map selectable id -> list of leaf objects
      const groups = new Map();
      for (const obj of leafObjects()) {
        let vis = true;
        let cur = obj;
        while (cur) {
          if (cur.visible === false) {
            vis = false;
            break;
          }
          cur = cur.parent;
        }
        if (!vis) continue;
        const leafId = obj.userData.partId;
        if (!leafId) continue;
        const selId = selectableIdFor(leafId);
        if (!groups.has(selId)) groups.set(selId, []);
        groups.get(selId).push(obj);
      }
      const selected = [];
      for (const [selId, objs] of groups) {
        const box = new THREE.Box3();
        for (const o of objs) box.expandByObject(o);
        const corners = [
          [box.min.x, box.min.y, box.min.z], [box.max.x, box.min.y, box.min.z],
          [box.min.x, box.max.y, box.min.z], [box.max.x, box.max.y, box.min.z],
          [box.min.x, box.min.y, box.max.z], [box.max.x, box.min.y, box.max.z],
          [box.min.x, box.max.y, box.max.z], [box.max.x, box.max.y, box.max.z],
        ];
        let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
        for (const c of corners) {
          const v = new THREE.Vector3(c[0], c[1], c[2]).project(camera);
          const px = (v.x * 0.5 + 0.5) * rect.width;
          const py = (-v.y * 0.5 + 0.5) * rect.height;
          sx0 = Math.min(sx0, px);
          sx1 = Math.max(sx1, px);
          sy0 = Math.min(sy0, py);
          sy1 = Math.max(sy1, py);
        }
        if (sx1 >= minX && sx0 <= maxX && sy1 >= minY && sy0 <= maxY) {
          selected.push(selId);
        }
      }
      const curSel = interactiveRef.current.selectedIds || [];
      if (start.shift) {
        interactiveRef.current.onSelectionChange?.([...new Set([...curSel, ...selected])]);
      } else {
        interactiveRef.current.onSelectionChange?.(selected);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onWindowMove);
    window.addEventListener('pointerup', finishDrag);

    const onContextMenu = (e) => e.preventDefault();
    renderer.domElement.addEventListener('contextmenu', onContextMenu);

    const resize = () => {
      const w = container.clientWidth || 1;
      const h = container.clientHeight || 1;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      orbit.update();
      renderer.render(scene, camera);
    };
    animate();

    sceneRef.current = { scene, camera, renderer, orbit, transform, grid, proxy };
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onWindowMove);
      window.removeEventListener('pointerup', finishDrag);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      transform.detach();
      transform.dispose();
      orbit.dispose();
      for (const mesh of meshesRef.current.values()) {
        scene.remove(mesh);
        if (mesh.isMesh) {
          mesh.geometry.dispose();
          mesh.material.dispose();
        }
      }
      meshesRef.current.clear();
      renderer.dispose();
      if (marquee.parentElement === container) container.removeChild(marquee);
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
      sceneRef.current = null;
    };
  }, []);

  // ---- sync scene graph with hierarchy / selection / collision
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const { scene, transform, proxy } = ctx;
    const objects = meshesRef.current;
    const colliding = new Set(collidingIds || []);
    const byId = new Map(parts.map((p) => [p.id, p]));

    // remove deleted
    for (const [id, obj] of [...objects.entries()]) {
      if (!byId.has(id)) {
        if (transform.object === obj) transform.detach();
        if (obj.parent) obj.parent.remove(obj);
        if (obj.isMesh) {
          obj.geometry.dispose();
          obj.material.dispose();
        }
        objects.delete(id);
      }
    }

    // create / update
    for (const part of parts) {
      let obj = objects.get(part.id);
      if (isGroup(part)) {
        if (!obj) {
          obj = new THREE.Group();
          obj.userData.partId = part.id;
          obj.userData.isGroup = true;
          objects.set(part.id, obj);
        }
      } else {
        const gkey = geometryKey(part);
        if (!obj) {
          const material = new THREE.MeshStandardMaterial({
            color: 0xc96f4a,
            roughness: 0.55,
            metalness: 0.12,
          });
          obj = new THREE.Mesh(makeGeometry(part), material);
          obj.userData.partId = part.id;
          obj.userData.gkey = gkey;
          objects.set(part.id, obj);
        } else if (obj.userData.gkey !== gkey) {
          obj.geometry.dispose();
          obj.geometry = makeGeometry(part);
          obj.userData.gkey = gkey;
        }
        const mat = obj.material;
        mat.wireframe = wireframe;
        if (part.kind === 'clearance') {
          mat.color.set(0x4fd1c5);
          mat.transparent = true;
          mat.opacity = 0.26;
          mat.depthWrite = false;
          mat.wireframe = false;
          mat.emissive.set(0x0e3b38);
          mat.roughness = 0.3;
          mat.metalness = 0.0;
          obj.renderOrder = 2;
        } else {
          mat.transparent = false;
          mat.opacity = 1;
          mat.depthWrite = true;
          mat.roughness = 0.55;
          mat.metalness = 0.12;
          if (colliding.has(part.id)) {
            mat.color.set(0xff5f5f);
            mat.emissive.set(0x5c1010);
          } else if (part.kind === 'board') {
            mat.color.set(0x2f6b52);
            mat.emissive.set(0x000000);
            mat.roughness = 0.75;
          } else if (part.kind === 'component') {
            mat.color.set(0x5a6478);
            mat.emissive.set(0x000000);
            mat.roughness = 0.4;
            mat.metalness = 0.35;
          } else if (part.kind === 'imported') {
            mat.color.set(0xa88b6a);
            mat.emissive.set(0x000000);
          } else {
            mat.color.set(0xc96f4a);
            mat.emissive.set(0x000000);
          }
        }
      }

      // hierarchy parent
      const desiredParent = part.parentId ? objects.get(part.parentId) || scene : scene;
      if (obj.parent !== desiredParent) desiredParent.add(obj);

      // local transform (skip the object currently being dragged by controls)
      if (!(transform.dragging && transform.object === obj)) {
        obj.position.set(part.position[0], part.position[1], part.position[2]);
        obj.rotation.set(part.rotation[0], part.rotation[1], part.rotation[2], 'XYZ');
        obj.scale.set(part.scale[0], part.scale[1], part.scale[2]);
      }
      obj.visible = part.visible !== false;
    }
    // second pass: ensure parents exist for all (categories may be appended after leaves)
    for (const part of parts) {
      const obj = objects.get(part.id);
      if (!obj) continue;
      const desiredParent = part.parentId ? objects.get(part.parentId) || scene : scene;
      if (obj.parent !== desiredParent) desiredParent.add(obj);
    }
    for (const part of parts) {
      const obj = objects.get(part.id);
      if (obj) obj.updateMatrixWorld(true);
    }

    // selection
    const sel = (selectedIds || []).filter((id) => objects.has(id));
    const dragging = transform.dragging;
    if (sel.length === 1) {
      const target = objects.get(sel[0]);
      if (transform.object !== target) transform.attach(target);
      proxy.visible = false;
    } else if (sel.length > 1) {
      // attach proxy at bbox center of selected objects (unless currently dragging proxy)
      if (!(dragging && transform.object === proxy)) {
        const box = new THREE.Box3();
        for (const id of sel) {
          const o = objects.get(id);
          if (o) box.expandByObject(o);
        }
        if (!box.isEmpty()) {
          const center = box.getCenter(new THREE.Vector3());
          proxy.position.copy(center);
          proxy.rotation.set(0, 0, 0);
          proxy.scale.set(1, 1, 1);
          proxy.updateMatrixWorld(true);
          proxy.visible = true;
        }
        if (transform.object !== proxy) transform.attach(proxy);
      }
    } else {
      if (transform.object) transform.detach();
      proxy.visible = false;
    }
    transform.setMode(transformMode || 'translate');
  }, [parts, selectedIds, transformMode, collidingIds, wireframe]);

  // ---- fit view
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    if (!fitToken || fitToken === lastFitRef.current) return;
    lastFitRef.current = fitToken;
    const box = new THREE.Box3();
    let has = false;
    for (const obj of meshesRef.current.values()) {
      if (!obj.isMesh) continue;
      let vis = true;
      let cur = obj;
      while (cur) {
        if (cur.visible === false) {
          vis = false;
          break;
        }
        cur = cur.parent;
      }
      if (!vis) continue;
      obj.updateMatrixWorld(true);
      box.expandByObject(obj);
      has = true;
    }
    if (!has) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z, 1);
    const dist = radius * 1.7;
    const { camera, orbit } = ctx;
    camera.position.set(center.x + dist * 0.6, center.y + dist * 0.55, center.z + dist * 0.75);
    camera.near = Math.max(0.01, radius / 1000);
    camera.far = radius * 100;
    camera.updateProjectionMatrix();
    orbit.target.copy(center);
    orbit.update();

    const grid = ctx.grid;
    if (grid) {
      const gs = Math.max(20, Math.ceil(radius / 10) * 20);
      grid.scale.setScalar(gs / 300);
    }
  }, [fitToken]);

  return <div className="viewport" ref={containerRef} />;
}
