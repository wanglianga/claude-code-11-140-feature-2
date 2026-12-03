import type { OctreeVolume } from './octree';
import type { Coord3 } from './types';

/**
 * Voxel surface-mesh delivery core.
 *
 * The mesh is read DIRECTLY from the base material volume (the live octree):
 * no smoothing, no dilation/support expansion. A surface quad exists exactly
 * between a non-empty cell and an empty cell (or the outside of the work
 * domain); the shared face of two non-empty cells is never emitted.
 *
 * Two delivery shapes share one pipeline:
 *   - `unit`   — every exposed unit face is its own quad;
 *   - `merged` — coplanar, same-direction, same-material contiguous exposed
 *                faces are greedily merged into maximal rectangles. Merging
 *                never crosses holes (missing unit faces break rectangles)
 *                and never crosses material boundaries (grouping key).
 *
 * Every rectangle is described in integer grid-corner coordinates by
 * `MeshRect`; `rectCorners` is the single source of truth for the outward
 * (counter-clockwise seen from outside) corner ring, so the OBJ writer, the
 * mapping JSON, the verifier and the preview all derive identical geometry.
 */

export type Axis = 0 | 1 | 2;
export type Sign = 1 | -1;

/** One exposed unit face of one solid cell. */
export interface UnitFace {
  /** The solid source cell (never the empty outward neighbour). */
  cell: Coord3;
  axis: Axis;
  /** Outward normal direction along `axis`. */
  sign: Sign;
  mat: number;
}

/**
 * A delivered quad: an axis-aligned rectangle on an integer grid plane.
 * `plane` is the fixed coordinate along `axis`; `[u0,u1) x [v0,v1)` are
 * half-open integer ranges of the other two axes (u/v mapping below).
 */
export interface MeshRect {
  axis: Axis;
  sign: Sign;
  plane: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  mat: number;
}

/** For `axis`, the [uAxis, vAxis] used by the rect parametrisation. */
export const UV_AXES: ReadonlyArray<readonly [Axis, Axis]> = [
  [1, 2], // X faces: u = y, v = z
  [0, 2], // Y faces: u = x, v = z
  [0, 1], // Z faces: u = x, v = y
];

const NORMALS: ReadonlyArray<Coord3> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** Direction index 0..5 matching +X,-X,+Y,-Y,+Z,-Z. */
export function dirIndex(axis: Axis, sign: Sign): number {
  return axis * 2 + (sign > 0 ? 0 : 1);
}

export function normalOf(axis: Axis, sign: Sign): Coord3 {
  const n = NORMALS[dirIndex(axis, sign)];
  return [n[0], n[1], n[2]];
}

/** Plane coordinate of the exposed face of `cell` on (axis, sign). */
export function planeOfCell(cell: Coord3, axis: Axis, sign: Sign): number {
  return sign > 0 ? cell[axis] + 1 : cell[axis];
}

/** The (u, v) grid coordinates of a cell's exposed face on (axis). */
export function uvOfCell(cell: Coord3, axis: Axis): [number, number] {
  const [ua, va] = UV_AXES[axis];
  return [cell[ua], cell[va]];
}

/** Solid source cell owning the unit face at (rect plane, iu, iv). */
export function cellOfUV(rect: Pick<MeshRect, 'axis' | 'sign' | 'plane'>, iu: number, iv: number): Coord3 {
  const c: Coord3 = [0, 0, 0];
  const [ua, va] = UV_AXES[rect.axis];
  c[rect.axis] = rect.sign > 0 ? rect.plane - 1 : rect.plane;
  c[ua] = iu;
  c[va] = iv;
  return c;
}

/**
 * The four outward-CCW corners of a rect, in delivery order. This is THE
 * geometry definition shared by the OBJ writer, the mapping verifier, the
 * preview and the tests.
 */
export function rectCorners(r: Pick<MeshRect, 'axis' | 'sign' | 'plane' | 'u0' | 'v0' | 'u1' | 'v1'>): [Coord3, Coord3, Coord3, Coord3] {
  const p = r.plane;
  const { u0, v0, u1, v1 } = r;
  switch (r.axis) {
    case 0:
      return r.sign > 0
        ? [[p, u0, v0], [p, u1, v0], [p, u1, v1], [p, u0, v1]]
        : [[p, u0, v0], [p, u0, v1], [p, u1, v1], [p, u1, v0]];
    case 1:
      return r.sign > 0
        ? [[u0, p, v0], [u0, p, v1], [u1, p, v1], [u1, p, v0]]
        : [[u0, p, v0], [u1, p, v0], [u1, p, v1], [u0, p, v1]];
    default:
      return r.sign > 0
        ? [[u0, v0, p], [u1, v0, p], [u1, v1, p], [u0, v1, p]]
        : [[u0, v0, p], [u0, v1, p], [u1, v1, p], [u1, v0, p]];
  }
}

/** Convert one unit face to its 1x1 rect. */
export function rectOfUnitFace(f: UnitFace): MeshRect {
  const [u, v] = uvOfCell(f.cell, f.axis);
  return {
    axis: f.axis,
    sign: f.sign,
    plane: planeOfCell(f.cell, f.axis, f.sign),
    u0: u,
    v0: v,
    u1: u + 1,
    v1: v + 1,
    mat: f.mat,
  };
}

/** Expand a rect back to its exact unit-face coverage (verification inverse). */
export function unitFacesOfRect(r: MeshRect): UnitFace[] {
  const out: UnitFace[] = [];
  for (let iu = r.u0; iu < r.u1; iu++) {
    for (let iv = r.v0; iv < r.v1; iv++) {
      out.push({ cell: cellOfUV(r, iu, iv), axis: r.axis, sign: r.sign, mat: r.mat });
    }
  }
  return out;
}

/** Canonical identity key of one exposed unit face (coverage bookkeeping). */
export function unitFaceKey(f: Pick<UnitFace, 'cell' | 'axis' | 'sign'>): string {
  return `${dirIndex(f.axis, f.sign)}:${f.cell[0]},${f.cell[1]},${f.cell[2]}`;
}

export interface ExtractionStats {
  /** vol.get neighbour probes actually performed. */
  probes: number;
  /** Unit leaf-surface cells examined as face candidates. */
  candidateCells: number;
  buildMs: number;
}

export interface ExtractionResult {
  faces: UnitFace[];
  stats: ExtractionStats;
}

/**
 * Extract every exposed unit face by walking solid octree leaves and probing
 * the exact unit neighbour across each leaf-surface cell. Interior cells of a
 * uniform leaf are never visited (they cannot be exposed) — the visit counter
 * records the real, reduced traversal.
 */
export function extractUnitFaces(vol: OctreeVolume): ExtractionResult {
  const t0 = nowMs();
  const faces: UnitFace[] = [];
  let probes = 0;
  let candidateCells = 0;

  const neighborEmpty = (x: number, y: number, z: number): boolean => {
    probes++;
    return vol.get(x, y, z) === 0;
  };

  vol.forEachSolidLeaf((leaf) => {
    const { x, y, z, size: s, mat } = leaf;
    // +X: owning layer x+s-1, outward neighbour at x+s.
    for (let j = 0; j < s; j++) {
      for (let k = 0; k < s; k++) {
        candidateCells++;
        if (neighborEmpty(x + s, y + j, z + k)) {
          faces.push({ cell: [x + s - 1, y + j, z + k], axis: 0, sign: 1, mat });
        }
      }
    }
    // -X: owning layer x, neighbour at x-1.
    for (let j = 0; j < s; j++) {
      for (let k = 0; k < s; k++) {
        candidateCells++;
        if (neighborEmpty(x - 1, y + j, z + k)) {
          faces.push({ cell: [x, y + j, z + k], axis: 0, sign: -1, mat });
        }
      }
    }
    // +Y.
    for (let i = 0; i < s; i++) {
      for (let k = 0; k < s; k++) {
        candidateCells++;
        if (neighborEmpty(x + i, y + s, z + k)) {
          faces.push({ cell: [x + i, y + s - 1, z + k], axis: 1, sign: 1, mat });
        }
      }
    }
    // -Y.
    for (let i = 0; i < s; i++) {
      for (let k = 0; k < s; k++) {
        candidateCells++;
        if (neighborEmpty(x + i, y - 1, z + k)) {
          faces.push({ cell: [x + i, y, z + k], axis: 1, sign: -1, mat });
        }
      }
    }
    // +Z.
    for (let i = 0; i < s; i++) {
      for (let j = 0; j < s; j++) {
        candidateCells++;
        if (neighborEmpty(x + i, y + j, z + s)) {
          faces.push({ cell: [x + i, y + j, z + s - 1], axis: 2, sign: 1, mat });
        }
      }
    }
    // -Z.
    for (let i = 0; i < s; i++) {
      for (let j = 0; j < s; j++) {
        candidateCells++;
        if (neighborEmpty(x + i, y + j, z - 1)) {
          faces.push({ cell: [x + i, y + j, z], axis: 2, sign: -1, mat });
        }
      }
    }
  });

  return { faces, stats: { probes, candidateCells, buildMs: nowMs() - t0 } };
}

/**
 * Greedy maximal-rectangle merge. Faces are grouped by
 * (axis, sign, plane, material); inside a group the exposed unit cells form a
 * 2D set that is covered by maximal rectangles (widest run first, then extend
 * rows). A hole in the set breaks rectangles, and different materials never
 * share a group — so merges can never cross holes or material boundaries.
 * Output order is deterministic (groups sorted, scan row-major).
 */
export function mergeFacesToRects(faces: UnitFace[]): MeshRect[] {
  interface Group {
    axis: Axis;
    sign: Sign;
    plane: number;
    mat: number;
    cells: Set<number>; // (iu - uMin) * width... encoded as iu * 65536 + iv offset below
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
  }
  const groups = new Map<string, Group>();
  for (const f of faces) {
    const plane = planeOfCell(f.cell, f.axis, f.sign);
    const [iu, iv] = uvOfCell(f.cell, f.axis);
    const key = `${f.axis}|${f.sign}|${plane}|${f.mat}`;
    let g = groups.get(key);
    if (!g) {
      g = { axis: f.axis, sign: f.sign, plane, mat: f.mat, cells: new Set(), uMin: iu, uMax: iu, vMin: iv, vMax: iv };
      groups.set(key, g);
    }
    g.cells.add((iu + 32768) * 65536 + (iv + 32768));
    if (iu < g.uMin) g.uMin = iu;
    if (iu > g.uMax) g.uMax = iu;
    if (iv < g.vMin) g.vMin = iv;
    if (iv > g.vMax) g.vMax = iv;
  }

  const sorted = [...groups.values()].sort(
    (a, b) =>
      a.axis - b.axis ||
      (a.sign === b.sign ? 0 : a.sign > 0 ? -1 : 1) ||
      a.plane - b.plane ||
      a.mat - b.mat,
  );

  const rects: MeshRect[] = [];
  const enc = (iu: number, iv: number): number => (iu + 32768) * 65536 + (iv + 32768);
  for (const g of sorted) {
    const remaining = new Set(g.cells);
    for (let iv = g.vMin; iv <= g.vMax; iv++) {
      for (let iu = g.uMin; iu <= g.uMax; iu++) {
        if (!remaining.has(enc(iu, iv))) continue;
        // Widest run of remaining cells along u starting at (iu, iv).
        let w = 0;
        while (remaining.has(enc(iu + w, iv))) w++;
        // Extend rows along v while the full width is present.
        let h = 1;
        outer: while (true) {
          for (let du = 0; du < w; du++) {
            if (!remaining.has(enc(iu + du, iv + h))) break outer;
          }
          h++;
        }
        for (let dv = 0; dv < h; dv++) {
          for (let du = 0; du < w; du++) remaining.delete(enc(iu + du, iv + dv));
        }
        rects.push({
          axis: g.axis,
          sign: g.sign,
          plane: g.plane,
          u0: iu,
          v0: iv,
          u1: iu + w,
          v1: iv + h,
          mat: g.mat,
        });
      }
    }
  }
  return rects;
}

/**
 * Resolve a point ON a delivered quad back to its source cell.
 *
 * Fixed boundary rule (documented and tested): the unit face is selected with
 * `floor` on each of the two in-plane coordinates, so a point exactly on an
 * internal grid line belongs to the cell on the LARGER-coordinate side; a
 * point exactly on the rect's far edge is clamped back into the rect. The
 * result is always the solid cell on the inward side of the plane — the empty
 * outward neighbour (`outwardNeighbor`) is reported for display but is never
 * a valid source.
 */
export function resolveSourceCell(
  r: Pick<MeshRect, 'axis' | 'sign' | 'plane' | 'u0' | 'v0' | 'u1' | 'v1'>,
  point: Coord3,
): { cell: Coord3; normal: Coord3; outwardNeighbor: Coord3 } {
  const [ua, va] = UV_AXES[r.axis];
  const iu = Math.min(Math.max(Math.floor(point[ua]), r.u0), r.u1 - 1);
  const iv = Math.min(Math.max(Math.floor(point[va]), r.v0), r.v1 - 1);
  const cell = cellOfUV(r, iu, iv);
  const normal = normalOf(r.axis, r.sign);
  const outwardNeighbor: Coord3 = [cell[0] + normal[0], cell[1] + normal[1], cell[2] + normal[2]];
  return { cell, normal, outwardNeighbor };
}

export interface MeshProperties {
  /**
   * Total elementary edge segments after splitting every quad edge at all
   * collinear T-junctions (merged rectangles have long edges that overlap
   * several unit edges of the neighbouring side — the "geometric collinear
   * segmentation" this delivery honestly preserves).
   */
  edgeTotal: number;
  /** Elementary segments referenced by exactly one quad (should be 0: the surface is closed). */
  boundaryEdges: number;
  /**
   * Elementary segments referenced by more than two quads. Voxel solids that
   * touch only along an edge produce these; they are non-manifold and are
   * REPORTED, not welded away.
   */
  nonManifoldEdges: number;
  /**
   * Elementary segments whose two incident quads lie in the same plane
   * (internal seams of the segmentation, e.g. between two merged rects of one
   * L-shaped plane or between every pair of unit quads in unit mode).
   */
  coplanarSeamEdges: number;
  /** Connected components of the quad set (corner-touching solids split). */
  components: number;
}

/**
 * Honest topological property counts of the delivered quad set. Quad edges
 * are axis-aligned; within each bundle of collinear edges they are split into
 * elementary segments at every endpoint, and each segment counts its incident
 * quads — so a merged rectangle's long edge and the unit edges it overlaps
 * are compared on the same elementary segments.
 */
export function analyzeMeshProperties(rects: MeshRect[]): MeshProperties {
  interface Iv {
    lo: number;
    hi: number;
    face: number;
  }
  const bundles = new Map<string, Iv[]>();
  rects.forEach((r, fi) => {
    const c = rectCorners(r);
    for (let e = 0; e < 4; e++) {
      const a = c[e];
      const b = c[(e + 1) % 4];
      let axis: Axis = 0;
      for (let k = 0; k < 3; k++) {
        if (a[k as Axis] !== b[k as Axis]) axis = k as Axis;
      }
      const f0 = a[(axis + 1) % 3 as Axis];
      const f1 = a[(axis + 2) % 3 as Axis];
      const key = `${axis}|${f0}|${f1}`;
      const lo = Math.min(a[axis], b[axis]);
      const hi = Math.max(a[axis], b[axis]);
      const g = bundles.get(key);
      if (g) g.push({ lo, hi, face: fi });
      else bundles.set(key, [{ lo, hi, face: fi }]);
    }
  });

  let edgeTotal = 0;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let coplanarSeamEdges = 0;

  // Union-find over faces linked by shared elementary segments.
  const parent = rects.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) {
      const n = parent[i];
      parent[i] = r;
      i = n;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (const ivs of bundles.values()) {
    const pts = new Set<number>();
    for (const iv of ivs) {
      pts.add(iv.lo);
      pts.add(iv.hi);
    }
    const sorted = [...pts].sort((a, b) => a - b);
    for (let i = 0; i + 1 < sorted.length; i++) {
      const p = sorted[i];
      const q = sorted[i + 1];
      const covering: number[] = [];
      for (const iv of ivs) {
        if (iv.lo <= p && iv.hi >= q) covering.push(iv.face);
      }
      if (covering.length === 0) continue;
      edgeTotal++;
      if (covering.length === 1) boundaryEdges++;
      if (covering.length > 2) nonManifoldEdges++;
      for (let k = 1; k < covering.length; k++) union(covering[0], covering[k]);
      if (covering.length === 2) {
        const a = rects[covering[0]];
        const b = rects[covering[1]];
        if (a.axis === b.axis && a.sign === b.sign && a.plane === b.plane) coplanarSeamEdges++;
      }
    }
  }
  const roots = new Set(rects.map((_, i) => find(i)));
  return {
    edgeTotal,
    boundaryEdges,
    nonManifoldEdges,
    coplanarSeamEdges,
    components: roots.size,
  };
}

export type DeliveryMode = 'unit' | 'merged';

export interface DeliveryMesh {
  mode: DeliveryMode;
  rects: MeshRect[];
  unitFaceCount: number;
  properties: MeshProperties;
  extraction: ExtractionStats;
  mergeMs: number;
}

/**
 * Build the delivery mesh for a volume. `unit` keeps every exposed unit face;
 * `merged` greedily merges rectangles. Geometry boundaries are identical —
 * merging only changes the segmentation, never the covered set.
 */
export function buildDeliveryMesh(vol: OctreeVolume, mode: DeliveryMode): DeliveryMesh {
  const t0 = nowMs();
  const { faces, stats } = extractUnitFaces(vol);
  const rects = mode === 'unit' ? faces.map(rectOfUnitFace) : mergeFacesToRects(faces);
  const mergeMs = nowMs() - t0 - stats.buildMs;
  return {
    mode,
    rects,
    unitFaceCount: faces.length,
    properties: analyzeMeshProperties(rects),
    extraction: stats,
    mergeMs,
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}
