import { describe, expect, it } from 'vitest';
import { OctreeVolume } from '../src/core/octree';
import { applyBox, applySingleCell } from '../src/core/ops';
import { DEFAULT_MATERIALS } from '../src/core/project';
import {
  analyzeMeshProperties,
  buildDeliveryMesh,
  cellOfUV,
  extractUnitFaces,
  mergeFacesToRects,
  rectCorners,
  resolveSourceCell,
  unitFaceKey,
  unitFacesOfRect,
  type Axis,
  type MeshRect,
  type Sign,
} from '../src/core/surfacemesh';
import {
  exportSurfaceDelivery,
  mappingBadge,
  parseMappingJson,
  parseObjText,
  verifyDeliveryPair,
  type DeliveryMapping,
  type DeliverySourceMeta,
} from '../src/core/meshdelivery';
import {
  DELIVERY_STAGES,
  formatDeliveryScenario,
  runDeliveryScenario,
} from '../src/core/deliveryscenario';
import type { Coord3 } from '../src/core/types';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const DIRS: Array<[Coord3, Axis, Sign]> = [
  [[1, 0, 0], 0, 1],
  [[-1, 0, 0], 0, -1],
  [[0, 1, 0], 1, 1],
  [[0, -1, 0], 1, -1],
  [[0, 0, 1], 2, 1],
  [[0, 0, -1], 2, -1],
];

/** Independent brute-force exposed-face set over every cell of the domain. */
function bruteForceKeys(vol: OctreeVolume): Set<string> {
  const S = vol.size;
  const lo = -S / 2;
  const hi = S / 2;
  const set = new Set<string>();
  for (let x = lo; x < hi; x++) {
    for (let y = lo; y < hi; y++) {
      for (let z = lo; z < hi; z++) {
        if (vol.get(x, y, z) === 0) continue;
        for (const [d, ax, sg] of DIRS) {
          if (vol.get(x + d[0], y + d[1], z + d[2]) === 0) {
            set.add(unitFaceKey({ cell: [x, y, z], axis: ax, sign: sg }));
          }
        }
      }
    }
  }
  return set;
}

function sourceMeta(vol: OctreeVolume, projectId = 'test-project'): DeliverySourceMeta {
  return {
    projectId,
    projectName: '测试工程',
    revision: 7,
    domainSize: vol.size,
    coordinateOrigin: [-vol.size / 2, -vol.size / 2, -vol.size / 2],
    volumeChecksum: vol.checksum(),
    occupiedCells: vol.stats().occupiedCells,
  };
}

function exportVol(vol: OctreeVolume, mode: 'unit' | 'merged', projectId = 'test-project') {
  return exportSurfaceDelivery({
    vol,
    materials: DEFAULT_MATERIALS,
    mode,
    source: sourceMeta(vol, projectId),
    exportId: 'test-export',
    exportedAt: '2026-01-01T00:00:00.000Z',
  });
}

function box16Vol(): OctreeVolume {
  const vol = new OctreeVolume(32);
  applyBox(vol, [-8, -8, -8], [8, 8, 8], 1);
  return vol;
}

function stageVol(upTo: number): OctreeVolume {
  const vol = new OctreeVolume(32);
  for (let i = 0; i <= upTo; i++) DELIVERY_STAGES[i].run(vol);
  return vol;
}

/** Expand rects to the unit-face multiset and assert exact-once coverage of
 *  the brute-force set, with matching material on every unit face. */
function expectCoverageExact(vol: OctreeVolume, rects: MeshRect[]): void {
  const seen = new Map<string, number>();
  for (const r of rects) {
    for (const uf of unitFacesOfRect(r)) {
      const key = unitFaceKey(uf);
      seen.set(key, (seen.get(key) ?? 0) + 1);
      // Material of the delivered unit face must equal the live source cell.
      expect(uf.mat).toBe(vol.get(uf.cell[0], uf.cell[1], uf.cell[2]));
    }
  }
  for (const [key, n] of seen) {
    expect(n, `单位露面被重复覆盖: ${key}`).toBe(1);
  }
  const brute = bruteForceKeys(vol);
  expect(seen.size).toBe(brute.size);
  for (const key of brute) expect(seen.has(key), `缺少单位露面 ${key}`).toBe(true);
}

// ---------------------------------------------------------------------------
// extraction & merging
// ---------------------------------------------------------------------------

describe('surface extraction from the base material volume', () => {
  it('extracts exactly the brute-force exposed faces of a 16^3 box (1536)', () => {
    const vol = box16Vol();
    const { faces, stats } = extractUnitFaces(vol);
    expect(faces.length).toBe(1536);
    expect(stats.probes).toBe(stats.candidateCells);
    expect(stats.probes).toBeGreaterThan(0);
    const keys = new Set(faces.map(unitFaceKey));
    expect(keys.size).toBe(1536);
    const brute = bruteForceKeys(vol);
    expect(keys).toEqual(brute);
  });

  it('never emits a wall between two non-empty cells of different materials', () => {
    const vol = new OctreeVolume(32);
    applyBox(vol, [0, 0, 0], [2, 2, 2], 1);
    applyBox(vol, [2, 0, 0], [4, 2, 2], 2); // different material, face-adjacent
    const { faces } = extractUnitFaces(vol);
    // Two 2x2x2 boxes joined: 2*6*4 - 2*4 (shared wall) = 40 faces.
    expect(faces.length).toBe(40);
    for (const f of faces) {
      const n = [0, 0, 0];
      n[f.axis] = f.sign;
      const nx = f.cell[0] + n[0];
      const ny = f.cell[1] + n[1];
      const nz = f.cell[2] + n[2];
      expect(vol.get(nx, ny, nz)).toBe(0);
    }
  });

  it('merges the 16^3 box into exactly 6 rectangles without changing coverage', () => {
    const vol = box16Vol();
    const unit = buildDeliveryMesh(vol, 'unit');
    const merged = buildDeliveryMesh(vol, 'merged');
    expect(merged.rects.length).toBe(6);
    expect(merged.unitFaceCount).toBe(1536);
    expectCoverageExact(vol, merged.rects);
    // Merged mode covers exactly the same unit faces as unit mode.
    const unitKeys = new Set(unit.rects.flatMap((r) => unitFacesOfRect(r).map(unitFaceKey)));
    const mergedKeys = new Set(merged.rects.flatMap((r) => unitFacesOfRect(r).map(unitFaceKey)));
    expect(mergedKeys).toEqual(unitKeys);
  });

  it('merged rectangles are axis-aligned, single-material and hole-bounded', () => {
    const vol = new OctreeVolume(32);
    applyBox(vol, [-4, -4, -4], [4, 4, 4], 1);
    applySingleCell(vol, [0, 0, 3], 0); // punch a 1-cell notch into the +Z surface
    applySingleCell(vol, [2, 2, 3], 2); // recolor one surface cell
    const { faces } = extractUnitFaces(vol);
    const rects = mergeFacesToRects(faces);
    expectCoverageExact(vol, rects);
    // No rectangle crosses the hole: the notched cell's would-be face is absent.
    const keys = new Set(rects.flatMap((r) => unitFacesOfRect(r).map(unitFaceKey)));
    expect(keys.has(unitFaceKey({ cell: [0, 0, 3], axis: 2, sign: 1 }))).toBe(false);
    // No rectangle mixes materials.
    for (const r of rects) {
      for (const uf of unitFacesOfRect(r)) expect(uf.mat).toBe(r.mat);
    }
  });

  it('rectCorners produces outward-wound rings for all six directions', () => {
    const rectBase = { plane: 3, u0: 0, v0: 0, u1: 2, v1: 2, mat: 1 };
    const expected: Array<[Axis, Sign, Coord3]> = [
      [0, 1, [1, 0, 0]],
      [0, -1, [-1, 0, 0]],
      [1, 1, [0, 1, 0]],
      [1, -1, [0, -1, 0]],
      [2, 1, [0, 0, 1]],
      [2, -1, [0, 0, -1]],
    ];
    for (const [axis, sign, n] of expected) {
      const [a, b, c] = rectCorners({ ...rectBase, axis, sign });
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const cross = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ];
      const dot = cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2];
      expect(dot, `axis=${axis} sign=${sign}`).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// source resolution (click -> source cell)
// ---------------------------------------------------------------------------

describe('source-cell resolution on delivered faces', () => {
  const vol = box16Vol();
  const merged = buildDeliveryMesh(vol, 'merged');
  const px = merged.rects.find((r) => r.axis === 0 && r.sign === 1)!;

  it('resolves interior points to the actual covered cell and outward normal', () => {
    const hit = resolveSourceCell(px, [8, 0.5, 0.5]);
    expect(hit.cell).toEqual([7, 0, 0]);
    expect(hit.normal).toEqual([1, 0, 0]);
    expect(hit.outwardNeighbor).toEqual([8, 0, 0]);
    // The outward neighbour is empty and must never be reported as source.
    expect(vol.get(...hit.outwardNeighbor)).toBe(0);
    expect(hit.cell).not.toEqual(hit.outwardNeighbor);
  });

  it('applies the fixed floor rule exactly on internal grid lines', () => {
    // Exactly on the line y=0 between cells y=-1 and y=0: floor picks y=0
    // (the larger-coordinate side), deterministically.
    const hit = resolveSourceCell(px, [8, 0, -3]);
    expect(hit.cell).toEqual([7, 0, -3]);
    const hit2 = resolveSourceCell(px, [8, -5, 2]);
    expect(hit2.cell).toEqual([7, -5, 2]);
  });

  it('clamps points exactly on the rect far edge back into coverage', () => {
    const hit = resolveSourceCell(px, [8, 8, 8]);
    expect(hit.cell).toEqual([7, 7, 7]);
    const near = resolveSourceCell(px, [8, 7.9999, 7.9999]);
    expect(near.cell).toEqual([7, 7, 7]);
    const corner = resolveSourceCell(px, [8, -8, -8]);
    expect(corner.cell).toEqual([7, -8, -8]);
  });

  it('resolves every unit of a merged rect back to a distinct in-domain cell', () => {
    const cells = new Set<string>();
    for (let y = -8; y < 8; y++) {
      for (let z = -8; z < 8; z++) {
        const hit = resolveSourceCell(px, [8, y + 0.5, z + 0.5]);
        expect(hit.cell).toEqual([7, y, z]);
        cells.add(hit.cell.join(','));
      }
    }
    expect(cells.size).toBe(256);
  });

  it('cellOfUV is the exact inverse of the rect parametrisation', () => {
    const r: MeshRect = { axis: 2, sign: -1, plane: -8, u0: -8, v0: -8, u1: 8, v1: 8, mat: 1 };
    expect(cellOfUV(r, -3, 5)).toEqual([-3, 5, -8]);
    const r2: MeshRect = { axis: 1, sign: 1, plane: 8, u0: -8, v0: -8, u1: 8, v1: 8, mat: 1 };
    expect(cellOfUV(r2, 4, -2)).toEqual([4, 7, -2]);
  });
});

// ---------------------------------------------------------------------------
// topological properties
// ---------------------------------------------------------------------------

describe('mesh property reporting', () => {
  it('reports a clean closed manifold for the plain 16^3 box', () => {
    const vol = box16Vol();
    const props = analyzeMeshProperties(buildDeliveryMesh(vol, 'merged').rects);
    expect(props.components).toBe(1);
    expect(props.boundaryEdges).toBe(0);
    expect(props.nonManifoldEdges).toBe(0);
  });

  it('detects the 8 non-manifold edges of an edge-only touching box', () => {
    const vol = stageVol(3); // box16 + checker + hole + edge-touching box
    const mesh = buildDeliveryMesh(vol, 'merged');
    expect(mesh.unitFaceCount).toBe(2144);
    expect(mesh.properties.nonManifoldEdges).toBe(8);
    expect(mesh.properties.components).toBe(1); // faces linked through the shared edge
    expect(mesh.properties.boundaryEdges).toBe(0);
  });

  it('splits corner-only touching solids into separate components', () => {
    const vol = new OctreeVolume(32);
    applyBox(vol, [-8, -8, -8], [0, 0, 0], 1);
    applyBox(vol, [0, 0, 0], [8, 8, 8], 1); // touches the first box at one corner point only
    const props = analyzeMeshProperties(buildDeliveryMesh(vol, 'merged').rects);
    expect(props.components).toBe(2);
    expect(props.nonManifoldEdges).toBe(0);
    expect(props.boundaryEdges).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// export pair generation
// ---------------------------------------------------------------------------

describe('OBJ + mapping pair generation', () => {
  it('emits a legal OBJ: integer vertices, valid indices, no zero-area faces', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'merged');
    const obj = parseObjText(d.objText);
    expect(obj.errors).toEqual([]);
    expect(obj.faces.length).toBe(6);
    for (const p of obj.positions) {
      for (const c of p) expect(Number.isInteger(c)).toBe(true);
    }
    for (const f of obj.faces) {
      for (const vi of f.verts) {
        expect(vi).toBeGreaterThanOrEqual(0);
        expect(vi).toBeLessThan(obj.positions.length);
      }
    }
    expect(d.objText).toContain('# format: voxel-surface-obj/1');
    expect(d.objText).toContain('usemtl mat_1');
  });

  it('unit mode delivers 1536 quads; merged delivers 6; geometry identical', () => {
    const vol = box16Vol();
    const unit = exportVol(vol, 'unit');
    const merged = exportVol(vol, 'merged');
    expect(parseObjText(unit.objText).faces.length).toBe(1536);
    expect(parseObjText(merged.objText).faces.length).toBe(6);
    expect(unit.mapping.stats.unitFaceCount).toBe(1536);
    expect(merged.mapping.stats.unitFaceCount).toBe(1536);
    // Merged is smaller but never reshapes the boundary.
    expect(merged.objBytes).toBeLessThan(unit.objBytes);
    expect(merged.mappingBytes).toBeLessThan(unit.mappingBytes);
  });

  it('freezes the material table and source identity at export time', () => {
    const vol = box16Vol();
    const mats = DEFAULT_MATERIALS.map((m) => ({ ...m, rgb: [...m.rgb] as [number, number, number] }));
    const d = exportSurfaceDelivery({
      vol,
      materials: mats,
      mode: 'merged',
      source: sourceMeta(vol),
      exportId: 'freeze-test',
      exportedAt: '2026-01-01T00:00:00.000Z',
    });
    mats.push({ id: 99, name: '后加材料', rgb: [1, 2, 3] });
    mats[0].rgb = [9, 9, 9];
    expect(d.mapping.materials.length).toBe(12);
    expect(d.mapping.materials[0].rgb).toEqual([128, 134, 148]);
    expect(d.mapping.source.volumeChecksum).toBe(vol.checksum());
    expect(d.mapping.source.revision).toBe(7);
  });

  it('empty volume yields a legal empty pair (0 faces, still verifiable)', () => {
    const vol = new OctreeVolume(32);
    for (const mode of ['unit', 'merged'] as const) {
      const d = exportVol(vol, mode);
      expect(d.mesh.rects.length).toBe(0);
      expect(d.mapping.faces).toEqual([]);
      expect(d.mapping.stats.unitFaceCount).toBe(0);
      expect(d.mapping.properties.components).toBe(0);
      expect(parseObjText(d.objText).faces.length).toBe(0);
      const v = verifyDeliveryPair(d.objText, d.mappingText, vol);
      expect(v.ok).toBe(true);
      expect(v.liveDiff).toBe('match');
    }
  });

  it('keeps independent material numbering in OBJ usemtl and mapping', () => {
    const vol = new OctreeVolume(32);
    applyBox(vol, [0, 0, 0], [2, 2, 2], 9);
    applyBox(vol, [4, 0, 0], [6, 2, 2], 12);
    const d = exportVol(vol, 'merged');
    expect(d.objText).toContain('usemtl mat_9');
    expect(d.objText).toContain('usemtl mat_12');
    const mats = new Set(d.mapping.faces.map((f) => f.mat));
    expect(mats).toEqual(new Set([9, 12]));
    const v = verifyDeliveryPair(d.objText, d.mappingText, vol);
    expect(v.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// verification of re-read pairs (the import checker logic)
// ---------------------------------------------------------------------------

describe('pair verification after re-reading files', () => {
  it('round-trips a merged export through text and verifies clean', () => {
    const vol = stageVol(3);
    const d = exportVol(vol, 'merged');
    // Simulate refresh/reopen: only the two file texts survive.
    const v = verifyDeliveryPair(d.objText, d.mappingText, vol);
    expect(v.ok).toBe(true);
    expect(v.liveDiff).toBe('match');
    expect(v.expandedUnitFaces).toBe(2144);
    expect(v.declaredUnitFaces).toBe(2144);
  });

  it('locates a reversed OBJ face to its face index', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'unit');
    const lines = d.objText.split('\n');
    const idx = lines.findIndex((l) => l.startsWith('f '));
    const parts = lines[idx].split(' ');
    // f a b c d  ->  f a d c b   (reverse the ring)
    lines[idx] = ['f', parts[1], parts[4], parts[3], parts[2]].join(' ');
    const v = verifyDeliveryPair(lines.join('\n'), d.mappingText, vol);
    expect(v.ok).toBe(false);
    const reversed = v.issues.filter((i) => i.kind === 'reversed-face');
    expect(reversed.length).toBeGreaterThan(0);
    expect(reversed[0].faceIndex).toBe(1);
  });

  it('locates a missing unit face to its cell via the live-volume diff', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'unit');
    const mapping: DeliveryMapping = JSON.parse(d.mappingText);
    // The 16^3 box spans octant boundaries, so the first delivered unit face
    // is the -X face of the corner cell (-8,-8,-8).
    expect(mapping.faces[0].cell).toEqual([-8, -8, -8]);
    // Consistently drop face #1 from BOTH files and fix the declared counts,
    // so only the live-volume comparison can catch the loss.
    const objLines = d.objText.split('\n');
    let seen = -1;
    const objKept = objLines.filter((ln) => {
      if (ln.startsWith('f ')) {
        seen++;
        return seen !== 0;
      }
      return true;
    });
    mapping.faces.splice(0, 1);
    mapping.faces.forEach((f, i) => {
      f.f = i + 1;
    });
    mapping.stats.faceCount = mapping.faces.length;
    mapping.stats.unitFaceCount = mapping.faces.reduce((n, f) => n + f.units, 0);
    const v = verifyDeliveryPair(objKept.join('\n'), JSON.stringify(mapping), vol);
    expect(v.liveDiff).toBe('mismatch');
    const missing = v.issues.filter((i) => i.kind === 'missing-unit');
    expect(missing.length).toBe(1);
    expect(missing[0].cell).toEqual([-8, -8, -8]);
    // Everything else still checks out.
    expect(v.issues.every((i) => i.kind === 'missing-unit')).toBe(true);
  });

  it('flags a face count mismatch when only the OBJ loses a face', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'unit');
    const lines = d.objText.split('\n');
    const idx = lines.findIndex((l) => l.startsWith('f '));
    lines.splice(idx, 1);
    const v = verifyDeliveryPair(lines.join('\n'), d.mappingText, vol);
    expect(v.ok).toBe(false);
    expect(v.issues.some((i) => i.kind === 'count-mismatch')).toBe(true);
  });

  it('locates an out-of-domain mapping cell (映射越界)', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'unit');
    const mapping: DeliveryMapping = JSON.parse(d.mappingText);
    // Move face #1's rect so its source cell leaves the domain (y=16).
    mapping.faces[0].rect = [16, -8, 17, -7];
    delete mapping.faces[0].cell;
    const v = verifyDeliveryPair(d.objText, JSON.stringify(mapping), vol);
    const oob = v.issues.filter((i) => i.kind === 'mapping-oob');
    expect(oob.length).toBe(1);
    expect(oob[0].faceIndex).toBe(1);
    expect(oob[0].cell).toEqual([-8, 16, -8]);
  });

  it('rejects broken OBJ syntax and illegal indices with line info', () => {
    const bad = [
      'v 0 0 0',
      'v 1 0 0',
      'v 1 1 0',
      'v 0 1 0',
      'vn 0 0 1',
      'f 1//1 2//1 3//1 99//1', // vertex 99 out of range
      'f 1//1 2//1 3//1', // triangle: not the delivery format
      'bogus statement',
    ].join('\n');
    const v = verifyDeliveryPair(bad, null, null);
    expect(v.issues.some((i) => i.kind === 'index-range' && i.faceIndex === 1)).toBe(true);
    expect(v.issues.filter((i) => i.kind === 'obj-syntax').length).toBe(2);
  });

  it('detects zero-area faces from the OBJ alone', () => {
    const text = [
      'v 0 0 0',
      'v 0 0 0',
      'v 0 0 0',
      'v 0 0 0',
      'vn 0 0 1',
      'f 1//1 2//1 3//1 4//1',
    ].join('\n');
    const v = verifyDeliveryPair(text, null, null);
    expect(v.issues.some((i) => i.kind === 'zero-area' && i.faceIndex === 1)).toBe(true);
  });

  it('detects reversed winding from OBJ vn alone', () => {
    const text = [
      'v 0 0 0',
      'v 0 1 0',
      'v 0 1 1',
      'v 0 0 1',
      'vn 1 0 0',
      'f 1//1 4//1 3//1 2//1', // ring wound against the declared +X normal
    ].join('\n');
    const v = verifyDeliveryPair(text, null, null);
    expect(v.issues.some((i) => i.kind === 'reversed-face' && i.faceIndex === 1)).toBe(true);
  });

  it('rejects schema-broken mapping JSON with a path', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'merged');
    const mapping = JSON.parse(d.mappingText);
    mapping.faces[1].units = 999; // inconsistent with the rect coverage
    const v = verifyDeliveryPair(d.objText, JSON.stringify(mapping), vol);
    expect(v.ok).toBe(false);
    const schema = v.issues.filter((i) => i.kind === 'mapping-schema');
    expect(schema.length).toBe(1);
    expect(schema[0].message).toContain('faces[1]');
  });

  it('marks edits after export as a historical draft, still internally valid', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'merged');
    const before = verifyDeliveryPair(d.objText, d.mappingText, vol);
    expect(before.liveDiff).toBe('match');
    expect(
      mappingBadge(d.mapping, { projectId: 'test-project', volumeChecksum: vol.checksum() }),
    ).toBe('current');

    // The author keeps sculpting: recolour + dig AFTER the export was frozen.
    applySingleCell(vol, [7, 0, 0], 5);
    applyBox(vol, [-1, -1, -8], [1, 1, 8], 0);

    const after = verifyDeliveryPair(d.objText, d.mappingText, vol);
    expect(after.ok).toBe(true); // the frozen pair itself is still consistent
    expect(after.liveDiff).toBe('skipped-historical');
    expect(
      mappingBadge(d.mapping, { projectId: 'test-project', volumeChecksum: vol.checksum() }),
    ).toBe('historical');
    expect(
      mappingBadge(d.mapping, { projectId: 'another-project', volumeChecksum: vol.checksum() }),
    ).toBe('foreign');
  });
});

// ---------------------------------------------------------------------------
// the mandated comparison scenario
// ---------------------------------------------------------------------------

describe('delivery scenario: box16 → checker → through-hole → edge-touch box', () => {
  it('stage 1: 16^3 solid box has 1536 unit faces and merges to 6', () => {
    const vol = stageVol(0);
    const unit = buildDeliveryMesh(vol, 'unit');
    const merged = buildDeliveryMesh(vol, 'merged');
    expect(unit.rects.length).toBe(1536);
    expect(merged.rects.length).toBe(6);
    expectCoverageExact(vol, merged.rects);
  });

  it('stage 2: checkerboard face blocks merging (256 rects on +X), unit faces stay 1536', () => {
    const vol = stageVol(1);
    const mesh = buildDeliveryMesh(vol, 'merged');
    expect(mesh.unitFaceCount).toBe(1536);
    const px = mesh.rects.filter((r) => r.axis === 0 && r.sign === 1);
    expect(px.length).toBe(256);
    for (const r of px) {
      expect(r.u1 - r.u0).toBe(1);
      expect(r.v1 - r.v0).toBe(1);
    }
    expect(mesh.rects.length).toBe(325); // 256 + 1 (-X) + 4×17 (±Y,±Z)
    expectCoverageExact(vol, mesh.rects);
  });

  it('stage 3: through-hole yields 1760 unit faces, coverage still exact', () => {
    const vol = stageVol(2);
    const mesh = buildDeliveryMesh(vol, 'merged');
    expect(mesh.unitFaceCount).toBe(1760);
    expectCoverageExact(vol, mesh.rects);
  });

  it('stage 4: edge-only touching box adds 384 faces and 8 non-manifold edges', () => {
    const vol = stageVol(3);
    const mesh = buildDeliveryMesh(vol, 'merged');
    expect(mesh.unitFaceCount).toBe(2144);
    expect(mesh.properties.nonManifoldEdges).toBe(8);
    expect(mesh.properties.components).toBe(1);
    expectCoverageExact(vol, mesh.rects);
  });

  it('every stage exports a self-consistent pair in both modes', () => {
    for (let s = 0; s < 4; s++) {
      const vol = stageVol(s);
      for (const mode of ['unit', 'merged'] as const) {
        const d = exportVol(vol, mode);
        const v = verifyDeliveryPair(d.objText, d.mappingText, vol);
        expect(v.ok, `stage ${s} mode ${mode}: ${v.issues[0]?.message ?? ''}`).toBe(true);
        expect(v.liveDiff).toBe('match');
      }
    }
  });

  it('runDeliveryScenario records counts, visits and bytes per stage', () => {
    const report = runDeliveryScenario();
    expect(report.stages.length).toBe(4);
    const [s1, s2, s3, s4] = report.stages;
    expect(s1.unitFaces).toBe(1536);
    expect(s1.mergedRects).toBe(6);
    expect(s2.unitFaces).toBe(1536);
    expect(s2.mergedRects).toBe(325);
    expect(s3.unitFaces).toBe(1760);
    expect(s4.unitFaces).toBe(2144);
    expect(s4.nonManifoldEdges).toBe(8);
    // Real build visits recorded.
    for (const s of report.stages) {
      expect(s.probes).toBeGreaterThan(0);
      expect(s.candidateCells).toBeGreaterThan(0);
      expect(s.objBytesUnit).toBeGreaterThan(0);
      expect(s.mappingBytesMerged).toBeGreaterThan(0);
    }
    // Byte sizes respond to the delivery mode and the geometry.
    expect(s1.objBytesMerged).toBeLessThan(s1.objBytesUnit);
    expect(s1.mappingBytesMerged).toBeLessThan(s1.mappingBytesUnit);
    expect(s2.objBytesUnit).toBeGreaterThan(s1.objBytesUnit); // more materials → more text
    const text = formatDeliveryScenario(report);
    expect(text).toContain('1536');
    expect(text).toContain('非流形');
  });
});

// ---------------------------------------------------------------------------
// strict mapping parsing
// ---------------------------------------------------------------------------

describe('mapping JSON strict parsing', () => {
  it('round-trips a real mapping and rejects foreign formats', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'merged');
    const parsed = parseMappingJson(JSON.parse(d.mappingText));
    expect(parsed.faces.length).toBe(6);
    expect(parsed.source.domainSize).toBe(32);
    expect(() => parseMappingJson({ format: 'other' })).toThrowError(/format/);
    expect(() => parseMappingJson(null)).toThrowError();
  });

  it('enforces sequential face numbering', () => {
    const vol = box16Vol();
    const d = exportVol(vol, 'merged');
    const mapping = JSON.parse(d.mappingText);
    mapping.faces[2].f = 42;
    expect(() => parseMappingJson(mapping)).toThrowError(/面序号必须连续/);
  });
});
