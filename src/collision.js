import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { makeGeometry, settings } from './geometry.js';
import { buildWorldMatrices, isGroup, visibleInTree } from './transforms.js';

// Small allowance for round-off in Float32 mesh positions, in millimetres.
const EPS = 1e-5;
const axes = ['x', 'y', 'z'];
const boxKinds = new Set(['box', 'rounded', 'plane', 'component', 'clearance']);
const rays = [[1, 0.4127, 0.7381], [-0.371, 1, 0.2389], [0.7901, -0.4347, 1]]
  .map((v) => new THREE.Vector3(...v).normalize());

function prepare(part, matrix) {
  const geometry = makeGeometry(part);
  const box = geometry.boundingBox.clone().applyMatrix4(matrix);
  const m = settings(part);
  const isBox = boxKinds.has(part.kind) && !m.bevel && !(m.smooth && geometry.userData.level);
  return {
    part, geometry, matrix, box, isBox,
    get center() { return this.box.getCenter(new THREE.Vector3()); },
    get inv() { return this.inverse ??= this.matrix.clone().invert(); },
    get tree() { return this.geometry.boundsTree ??= new MeshBVH(this.geometry, { indirect: true }); },
  };
}

// Count distinct forward intersections. A ray through a shared triangle edge
// must count the surface once. Test real surface points, never a hollow centre.
function inside(solid, worldPoint) {
  const point = worldPoint.clone().applyMatrix4(solid.inv);
  if (!solid.geometry.boundingBox.containsPoint(point)) return false;
  let votes = 0;
  for (const dir of rays) {
    const hits = solid.tree.raycast(new THREE.Ray(point, dir), THREE.DoubleSide);
    hits.sort((a, b) => a.distance - b.distance);
    let count = 0, last = -Infinity;
    for (const { distance } of hits) {
      if (distance < 1e-8) return false;
      if (distance - last > 1e-8) count++;
      last = distance;
    }
    votes += count % 2;
  }
  return votes >= 2;
}

// The six face normals and the nine edge cross products separate even skewed
// boxes (e.g. a rotated component within a non-uniformly scaled assembly).
function boxOverlap(a, b, tolerance) {
  function halfEdges(rec) {
    const size = rec.geometry.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    return axes.map((axis, i) => new THREE.Vector3().setFromMatrixColumn(rec.matrix, i).multiplyScalar(size[axis]));
  }
  const A = halfEdges(a), B = halfEdges(b);
  const delta = a.center.sub(b.center);
  const dir = new THREE.Vector3();
  const radius = (edges) => Math.abs(edges[0].dot(dir)) + Math.abs(edges[1].dot(dir)) + Math.abs(edges[2].dot(dir));
  const separates = (x, y) => {
    dir.crossVectors(x, y);
    if (dir.lengthSq() < 1e-24 * x.lengthSq() * y.lengthSq()) return false;
    dir.normalize();
    return radius(A) + radius(B) - Math.abs(dir.dot(delta)) <= tolerance;
  };
  for (let i = 0; i < 3; i++) {
    if (separates(A[i], A[(i + 1) % 3]) || separates(B[i], B[(i + 1) % 3])) return false;
    for (const edge of B) if (separates(A[i], edge)) return false;
  }
  return true;
}

function meshBoxOverlap(mesh, block, tolerance) {
  // Test mesh triangles against the *interior* of the clearance in its own
  // frame. This also finds a thin obstruction wholly enclosed by the plug.
  const local = block.geometry.boundingBox.clone();
  for (const [i, axis] of axes.entries()) {
    const s = new THREE.Vector3().setFromMatrixColumn(block.matrix, i).length();
    const inset = Math.min(tolerance / s, local.max[axis] * 0.25);
    local.min[axis] += inset;
    local.max[axis] -= inset;
  }
  const toBox = block.inv.clone().multiply(mesh.matrix);
  const bounds = local.clone().applyMatrix4(mesh.inv.clone().multiply(block.matrix));
  const tri = new THREE.Triangle();
  const hit = mesh.tree.shapecast({
    intersectsBounds: (box) => bounds.intersectsBox(box),
    intersectsTriangle: (triangle) => {
      tri.copy(triangle);
      tri.a.applyMatrix4(toBox);
      tri.b.applyMatrix4(toBox);
      tri.c.applyMatrix4(toBox);
      return local.intersectsTriangle(tri);
    },
  });
  return hit || inside(mesh, block.center);
}

function containedSurface(a, b) {
  const { position } = a.geometry.attributes;
  const index = a.geometry.index;
  const count = (index || position).count;
  const triangle = new THREE.Triangle();
  const point = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(a.matrix);
  // Sample face interiors as well as vertices (coincident shells, end caps).
  const stride = 3 * Math.max(1, Math.floor(count / 36));
  const at = (i) => index ? index.getX(i) : i;
  for (let i = 0; i < count; i += stride) {
    triangle.setFromAttributeAndIndices(position, at(i), at(i + 1), at(i + 2));
    triangle.getMidpoint(point).applyMatrix4(a.matrix);
    if (inside(b, point)) return true;
    // Two identical shells have no surface sample strictly inside the other.
    // Offset along the inward normal, and require material on both sides of the test.
    triangle.getNormal(normal).applyMatrix3(normalMatrix).normalize();
    point.addScaledVector(normal, -EPS);
    if (inside(b, point) && inside(a, point)) return true;
    if (inside(b, triangle.a.applyMatrix4(a.matrix))) return true;
  }
  return false;
}

function meshOverlap(a, b, includeTouch) {
  if (containedSurface(a, b) || containedSurface(b, a)) return true;
  const plane = new THREE.Plane();
  function crosses(tri, other) {
    other.getPlane(plane);
    const x = plane.distanceToPoint(tri.a), y = plane.distanceToPoint(tri.b), z = plane.distanceToPoint(tri.c);
    return Math.min(x, y, z) < -1e-8 && Math.max(x, y, z) > 1e-8;
  }
  const hit = a.tree.bvhcast(b.tree, a.inv.clone().multiply(b.matrix), {
    intersectsTriangles: (t1, t2) => t1.intersectsTriangle(t2)
      && (includeTouch || (crosses(t1, t2) && crosses(t2, t1))),
  });
  return hit;
}

function intersects(a, b, tolerance) {
  if (!axes.every((k) => a.box.max[k] - b.box.min[k] > tolerance && b.box.max[k] - a.box.min[k] > tolerance)) return false;
  if (a.isBox && b.isBox) return boxOverlap(a, b, tolerance);
  if (a.isBox) return meshBoxOverlap(b, a, tolerance);
  if (b.isBox) return meshBoxOverlap(a, b, tolerance);
  return meshOverlap(a, b, tolerance < 0);
}

export function runInterferenceCheck(parts, { includeTouch = false } = {}) {
  const { world, byId } = buildWorldMatrices(parts);
  const leaves = parts.filter((p) => !isGroup(p) && visibleInTree(p, byId));
  const collisionMap = new Map();
  const solidPairs = [], clearanceHits = [];
  const add = (x, y) => {
    if (!collisionMap.has(x)) collisionMap.set(x, new Set());
    collisionMap.get(x).add(y);
  };
  const tolerance = includeTouch ? -EPS : EPS;
  // Sweep along X. Only build a BVH lazily for overlapping candidates.
  const records = leaves.map((p) => prepare(p, world(p))).sort((a, b) => a.box.min.x - b.box.min.x);
  for (let i = 0; i < records.length; i++) {
    const a = records[i];
    for (let j = i + 1; j < records.length; j++) {
      const b = records[j];
      if (a.box.max.x - b.box.min.x <= tolerance) break;
      const ca = a.part.kind === 'clearance', cb = b.part.kind === 'clearance';
      if (ca && cb) continue;
      if (!intersects(a, b, tolerance)) continue;
      const x = a.part.id, y = b.part.id;
      add(x, y);
      add(y, x);
      if (ca || cb) clearanceHits.push({ clearanceId: ca ? x : y, partId: ca ? y : x });
      else solidPairs.push([x, y]);
    }
  }
  return { collidingIds: [...collisionMap.keys()], solidPairs, clearanceHits, collisionMap, checked: leaves.length };
}
