import * as THREE from 'three';
import { makePart, makeGroup } from './model.js';
import { importEpro2 } from './epro2.js';

let occtPromise = null;
async function getOcct() {
  if (!occtPromise) {
    const { default: occtimportjs } = await import('occt-import-js');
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

export async function importModel(file) {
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
      // Subtract the original EDA page offset, retaining component-to-board transforms.
      const [x, , z] = pcbParts[0].position;
      for (const p of leaves) p.position = [p.position[0] - x, p.position[1], p.position[2] - z];
      centerRoot = false;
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
      const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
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
      if (ext !== 'glb' && ext !== 'gltf') throw new Error('不支持的文件格式');
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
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
    return { assembled, infoMsg };
  } finally {
    URL.revokeObjectURL(url);
  }
}
