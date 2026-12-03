import { inDomain } from './coords';
import type { OctreeVolume } from './octree';
import {
  buildDeliveryMesh,
  dirIndex,
  extractUnitFaces,
  normalOf,
  rectCorners,
  unitFacesOfRect,
  unitFaceKey,
  cellOfUV,
  type Axis,
  type DeliveryMesh,
  type DeliveryMode,
  type MeshRect,
  type Sign,
} from './surfacemesh';
import type { Coord3, MaterialDef } from './types';

/**
 * Surface-mesh DELIVERY format: an OBJ text plus an independent mapping JSON.
 *
 *  - The OBJ carries the geometry: integer grid-corner vertices, one quad per
 *    delivered face (unit or merged rectangle), `vn` normals and `usemtl`
 *    material names `mat_<id>` that keep the project's independent material
 *    numbering.
 *  - The mapping JSON carries the semantics: the frozen material table, the
 *    frozen source identity (project id / revision / volume checksum), the
 *    honest topological property counts, and one entry per OBJ face with the
 *    exact rect coverage needed to attribute EVERY unit face back to its
 *    source cell — never just a representative cell.
 *
 * `exportSurfaceDelivery` self-checks the pair before returning; a failed
 * self-check throws, so a caller can never hand out a half-valid pair.
 */

export const MAPPING_FORMAT = 'voxel-surface-mapping';
export const MAPPING_FORMAT_VERSION = 1;
export const OBJ_FORMAT_TAG = 'voxel-surface-obj/1';

export interface MappingFace {
  /** 1-based OBJ face order (faces[i].f === i + 1). */
  f: number;
  mat: number;
  axis: Axis;
  sign: Sign;
  plane: number;
  /** [u0, v0, u1, v1] half-open integer grid ranges. */
  rect: [number, number, number, number];
  /** Covered unit faces: (u1-u0) * (v1-v0). */
  units: number;
  /** Unit mode only: the single source cell (redundant with rect). */
  cell?: Coord3;
}

export interface DeliveryMapping {
  format: typeof MAPPING_FORMAT;
  formatVersion: typeof MAPPING_FORMAT_VERSION;
  exportId: string;
  exportedAt: string;
  mode: DeliveryMode;
  source: {
    projectId: string;
    projectName: string;
    revision: number;
    domainSize: number;
    coordinateOrigin: Coord3;
    volumeChecksum: number;
    occupiedCells: number;
  };
  /** Frozen material table at export time (independent numbering kept). */
  materials: MaterialDef[];
  stats: {
    unitFaceCount: number;
    faceCount: number;
    vertexCount: number;
    probes: number;
    candidateCells: number;
    buildMs: number;
    mergeMs: number;
    objBytes: number;
    mappingBytes: number;
  };
  properties: {
    boundaryKind: 'solid-geometry-boundary';
    components: number;
    edgeTotal: number;
    boundaryEdges: number;
    nonManifoldEdges: number;
    coplanarSeamEdges: number;
    declarations: string[];
  };
  faces: MappingFace[];
}

/** Honest declarations shipped inside every mapping file. */
export const DELIVERY_DECLARATIONS: readonly string[] = [
  '本交付是实体几何边界面（surface boundary），不是可打印实体认证；仅边/角相触的格体会产生非流形边或顶点分裂，文件如实保留，绝不焊接为另一实体。',
  '矩形合并只改变分段方式，不改变几何边界；相邻共面矩形之间（以及单位露面模式的全部内部边）存在几何共线分段，见 coplanarSeamEdges 计数。',
  '不声明可直接 3D 打印；连通组件数、非流形边数见 properties，需下游自行评估。',
  '导出冻结体积与材料表：之后的改色/挖孔只影响下一稿；源校验和变化后，本网格及其导入结果标记为历史稿。',
];

export function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Filesystem-safe base name shared by the OBJ and its mapping companion. */
export function deliveryFileBase(projectName: string): string {
  return projectName.replace(/[^\w一-龥.-]+/g, '_').slice(0, 60) || 'voxel-surface';
}

// ---------------------------------------------------------------------------
// OBJ text generation
// ---------------------------------------------------------------------------

export interface ObjGeneration {
  text: string;
  vertexCount: number;
  faceCount: number;
}

/**
 * Serialise delivered rects as OBJ. Vertices are deduplicated integer grid
 * corners; faces are quads in mapping order with `v//vn` references; `usemtl`
 * lines keep the project's material ids (`mat_<id>`).
 */
export function generateObjText(
  mesh: DeliveryMesh,
  meta: {
    projectName: string;
    projectId: string;
    revision: number;
    volumeChecksum: number;
    domainSize: number;
    exportId: string;
    mappingFile: string;
  },
): ObjGeneration {
  const vIndex = new Map<string, number>();
  const verts: Coord3[] = [];
  const indexOf = (c: Coord3): number => {
    const key = `${c[0]},${c[1]},${c[2]}`;
    const hit = vIndex.get(key);
    if (hit !== undefined) return hit;
    verts.push(c);
    vIndex.set(key, verts.length);
    return verts.length;
  };

  const faceLines: string[] = [];
  let lastMat: number | null = null;
  for (const r of mesh.rects) {
    if (r.mat !== lastMat) {
      faceLines.push(`usemtl mat_${r.mat}`);
      lastMat = r.mat;
    }
    const corners = rectCorners(r);
    const n = dirIndex(r.axis, r.sign) + 1;
    const idx = corners.map(indexOf);
    faceLines.push(`f ${idx.map((i) => `${i}//${n}`).join(' ')}`);
  }

  const lines: string[] = [
    `# voxel-tunnel-studio surface mesh delivery`,
    `# format: ${OBJ_FORMAT_TAG}`,
    `# project: ${meta.projectName}`,
    `# projectId: ${meta.projectId}`,
    `# exportId: ${meta.exportId}`,
    `# sourceRevision: ${meta.revision}`,
    `# sourceChecksum: ${meta.volumeChecksum}`,
    `# mode: ${mesh.mode}`,
    `# domainSize: ${meta.domainSize}`,
    `# unitFaces: ${mesh.unitFaceCount}`,
    `# faces: ${mesh.rects.length}`,
    `# companion mapping (per-face source cells): ${meta.mappingFile}`,
    `o voxel_surface`,
  ];
  for (const v of verts) lines.push(`v ${v[0]} ${v[1]} ${v[2]}`);
  // The six possible outward normals, referenced as vn 1..6 (dirIndex + 1).
  for (let d = 0; d < 6; d++) {
    const axis = Math.floor(d / 2) as Axis;
    const sign: Sign = d % 2 === 0 ? 1 : -1;
    const n = normalOf(axis, sign);
    lines.push(`vn ${n[0]} ${n[1]} ${n[2]}`);
  }
  lines.push(...faceLines);
  return { text: `${lines.join('\n')}\n`, vertexCount: verts.length, faceCount: mesh.rects.length };
}

// ---------------------------------------------------------------------------
// Mapping JSON generation
// ---------------------------------------------------------------------------

export interface DeliverySourceMeta {
  projectId: string;
  projectName: string;
  revision: number;
  domainSize: number;
  coordinateOrigin: Coord3;
  volumeChecksum: number;
  occupiedCells: number;
}

export function buildMapping(
  mesh: DeliveryMesh,
  source: DeliverySourceMeta,
  materials: MaterialDef[],
  obj: { file: string; bytes: number; vertexCount: number },
  ids: { exportId: string; exportedAt: string },
): DeliveryMapping {
  const faces: MappingFace[] = mesh.rects.map((r, i) => {
    const entry: MappingFace = {
      f: i + 1,
      mat: r.mat,
      axis: r.axis,
      sign: r.sign,
      plane: r.plane,
      rect: [r.u0, r.v0, r.u1, r.v1],
      units: (r.u1 - r.u0) * (r.v1 - r.v0),
    };
    if (entry.units === 1) entry.cell = cellOfUV(r, r.u0, r.v0);
    return entry;
  });
  const p = mesh.properties;
  return {
    format: MAPPING_FORMAT,
    formatVersion: MAPPING_FORMAT_VERSION,
    exportId: ids.exportId,
    exportedAt: ids.exportedAt,
    mode: mesh.mode,
    source: { ...source, coordinateOrigin: [...source.coordinateOrigin] as Coord3 },
    materials: materials.map((m) => ({ ...m, rgb: [...m.rgb] as [number, number, number] })),
    stats: {
      unitFaceCount: mesh.unitFaceCount,
      faceCount: mesh.rects.length,
      vertexCount: obj.vertexCount,
      probes: mesh.extraction.probes,
      candidateCells: mesh.extraction.candidateCells,
      buildMs: Math.round(mesh.extraction.buildMs * 1000) / 1000,
      mergeMs: Math.round(mesh.mergeMs * 1000) / 1000,
      objBytes: obj.bytes,
      mappingBytes: 0, // fixed-point filled by exportSurfaceDelivery
    },
    properties: {
      boundaryKind: 'solid-geometry-boundary',
      components: p.components,
      edgeTotal: p.edgeTotal,
      boundaryEdges: p.boundaryEdges,
      nonManifoldEdges: p.nonManifoldEdges,
      coplanarSeamEdges: p.coplanarSeamEdges,
      declarations: [...DELIVERY_DECLARATIONS],
    },
    faces,
  };
}

export interface SurfaceDelivery {
  mesh: DeliveryMesh;
  mapping: DeliveryMapping;
  objText: string;
  mappingText: string;
  objBytes: number;
  mappingBytes: number;
  objFile: string;
  mappingFile: string;
}

/**
 * Build the frozen OBJ + mapping pair for the CURRENT volume/materials.
 * The pair is verified before returning; any self-check failure throws, so
 * callers never download/persist a half-valid companion set.
 */
export function exportSurfaceDelivery(args: {
  vol: OctreeVolume;
  materials: MaterialDef[];
  mode: DeliveryMode;
  source: DeliverySourceMeta;
  exportId: string;
  exportedAt: string;
}): SurfaceDelivery {
  const mesh = buildDeliveryMesh(args.vol, args.mode);
  const base = deliveryFileBase(args.source.projectName);
  const objFile = `${base}.surface.obj`;
  const mappingFile = `${base}.surface.map.json`;
  const obj = generateObjText(mesh, {
    projectName: args.source.projectName,
    projectId: args.source.projectId,
    revision: args.source.revision,
    volumeChecksum: args.source.volumeChecksum,
    domainSize: args.source.domainSize,
    exportId: args.exportId,
    mappingFile,
  });
  const objBytes = utf8Bytes(obj.text);

  const mapping = buildMapping(
    mesh,
    args.source,
    args.materials,
    { file: objFile, bytes: objBytes, vertexCount: obj.vertexCount },
    { exportId: args.exportId, exportedAt: args.exportedAt },
  );
  // Fixpoint for the self-referential mappingBytes field.
  let mappingText = '';
  for (let i = 0; i < 5; i++) {
    mappingText = JSON.stringify(mapping, null, 2);
    const bytes = utf8Bytes(mappingText);
    if (bytes === mapping.stats.mappingBytes) break;
    mapping.stats.mappingBytes = bytes;
  }
  mappingText = JSON.stringify(mapping, null, 2);
  mapping.stats.mappingBytes = utf8Bytes(mappingText);

  // Self-check the exact pair before it can leave the builder.
  const check = verifyDeliveryPair(obj.text, mapping, null);
  if (!check.ok) {
    const first = check.issues[0];
    throw new Error(`交付自检失败（不产出任何文件）：${first?.message ?? '未知问题'}`);
  }
  return {
    mesh,
    mapping,
    objText: obj.text,
    mappingText,
    objBytes,
    mappingBytes: mapping.stats.mappingBytes,
    objFile,
    mappingFile,
  };
}

// ---------------------------------------------------------------------------
// OBJ parsing (strict, error-collecting)
// ---------------------------------------------------------------------------

export interface ParsedObjFace {
  /** 0-based vertex indices, 4 of them (quads only in this format). */
  verts: [number, number, number, number];
  /** 0-based normal index when the refs carry one. */
  normalIndex: number | null;
  usemtl: string | null;
  line: number;
}

export interface ParsedObj {
  positions: Coord3[];
  normals: Coord3[];
  faces: ParsedObjFace[];
  usemtlNames: string[];
  header: Record<string, string>;
  errors: string[];
}

const FACE_REF = /^(\d+)(?:\/(\d*))?(?:\/(\d+))?$/;

/** Parse OBJ text; never throws — syntax problems are collected per line. */
export function parseObjText(text: string): ParsedObj {
  const positions: Coord3[] = [];
  const normals: Coord3[] = [];
  const faces: ParsedObjFace[] = [];
  const usemtlNames: string[] = [];
  const header: Record<string, string> = {};
  const errors: string[] = [];
  let currentMtl: string | null = null;

  const lines = text.split(/\r?\n/);
  for (let ln = 0; ln < lines.length; ln++) {
    const lineNo = ln + 1;
    const raw = lines[ln].trim();
    if (raw === '') continue;
    if (raw.startsWith('#')) {
      const m = /^#\s*([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(raw);
      if (m) header[m[1]] = m[2].trim();
      continue;
    }
    const parts = raw.split(/\s+/);
    const kw = parts[0];
    if (kw === 'v') {
      if (parts.length !== 4) {
        errors.push(`第 ${lineNo} 行：v 需要恰好 3 个坐标`);
        continue;
      }
      const nums = parts.slice(1).map(Number);
      if (nums.some((n) => !Number.isFinite(n))) {
        errors.push(`第 ${lineNo} 行：v 坐标必须是数字`);
        continue;
      }
      positions.push([nums[0], nums[1], nums[2]]);
    } else if (kw === 'vn') {
      if (parts.length !== 4) {
        errors.push(`第 ${lineNo} 行：vn 需要恰好 3 个分量`);
        continue;
      }
      const nums = parts.slice(1).map(Number);
      if (nums.some((n) => !Number.isFinite(n))) {
        errors.push(`第 ${lineNo} 行：vn 分量必须是数字`);
        continue;
      }
      normals.push([nums[0], nums[1], nums[2]]);
    } else if (kw === 'vt') {
      errors.push(`第 ${lineNo} 行：本交付格式不使用 vt 纹理坐标`);
    } else if (kw === 'f') {
      if (parts.length !== 5) {
        errors.push(`第 ${lineNo} 行：交付格式要求四边形面（f 恰好 4 个顶点引用），收到 ${parts.length - 1} 个`);
        continue;
      }
      const verts: number[] = [];
      let normalIndex: number | null = null;
      let bad = false;
      for (const tok of parts.slice(1)) {
        const m = FACE_REF.exec(tok);
        if (!m) {
          errors.push(`第 ${lineNo} 行：非法面引用 "${tok}"（仅接受 正整数v、v//n、v/t/n）`);
          bad = true;
          break;
        }
        const vi = parseInt(m[1], 10);
        if (vi < 1) {
          errors.push(`第 ${lineNo} 行：顶点索引必须 ≥ 1（不支持相对索引）`);
          bad = true;
          break;
        }
        verts.push(vi - 1);
        if (m[3] !== undefined) {
          const ni = parseInt(m[3], 10);
          if (normalIndex === null) normalIndex = ni - 1;
          else if (normalIndex !== ni - 1) {
            errors.push(`第 ${lineNo} 行：同一面引用了多个不同法线`);
            bad = true;
            break;
          }
        }
      }
      if (bad) continue;
      faces.push({
        verts: [verts[0], verts[1], verts[2], verts[3]],
        normalIndex,
        usemtl: currentMtl,
        line: lineNo,
      });
    } else if (kw === 'usemtl') {
      if (parts.length !== 2) {
        errors.push(`第 ${lineNo} 行：usemtl 需要恰好一个材料名`);
        continue;
      }
      currentMtl = parts[1];
      if (!usemtlNames.includes(currentMtl)) usemtlNames.push(currentMtl);
    } else if (kw === 'o' || kw === 'g' || kw === 's' || kw === 'mtllib') {
      // Accepted OBJ structure statements; not meaningful for verification.
      continue;
    } else {
      errors.push(`第 ${lineNo} 行：无法识别的语句 "${kw}"`);
    }
  }
  return { positions, normals, faces, usemtlNames, header, errors };
}

// ---------------------------------------------------------------------------
// Mapping JSON parsing (strict schema, throws with path)
// ---------------------------------------------------------------------------

export class MappingParseError extends Error {
  constructor(message: string, public readonly path: string) {
    super(message);
    this.name = 'MappingParseError';
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function needInt(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new MappingParseError(`必须是 ${min}..${max} 的整数，收到 ${String(v)}`, path);
  }
  return v;
}

function needStr(v: unknown, path: string, maxLen = 200): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > maxLen) {
    throw new MappingParseError(`必须是 1..${maxLen} 字符的字符串`, path);
  }
  return v;
}

function needNum(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new MappingParseError(`必须是有限数字，收到 ${String(v)}`, path);
  }
  return v;
}

/** Strictly validate a parsed mapping document. Throws MappingParseError. */
export function parseMappingJson(raw: unknown): DeliveryMapping {
  if (!isObj(raw)) throw new MappingParseError('映射 JSON 根必须是对象', '$');
  if (raw.format !== MAPPING_FORMAT) {
    throw new MappingParseError(`不是 ${MAPPING_FORMAT} 文件 (format=${String(raw.format)})`, 'format');
  }
  if (raw.formatVersion !== MAPPING_FORMAT_VERSION) {
    throw new MappingParseError(`不支持的映射版本: ${String(raw.formatVersion)}`, 'formatVersion');
  }
  const exportId = needStr(raw.exportId, 'exportId', 80);
  const exportedAt = needStr(raw.exportedAt, 'exportedAt', 40);
  const mode = raw.mode;
  if (mode !== 'unit' && mode !== 'merged') {
    throw new MappingParseError(`mode 必须是 unit 或 merged，收到 ${String(mode)}`, 'mode');
  }

  const source = raw.source;
  if (!isObj(source)) throw new MappingParseError('缺少 source 源信息', 'source');
  const domainSize = needInt(source.domainSize, 'source.domainSize', 32, 128);
  if (domainSize !== 32 && domainSize !== 64 && domainSize !== 128) {
    throw new MappingParseError('domainSize 必须是 32/64/128', 'source.domainSize');
  }
  const origin = source.coordinateOrigin;
  if (
    !Array.isArray(origin) ||
    origin.length !== 3 ||
    !origin.every((v) => typeof v === 'number' && v === -domainSize / 2)
  ) {
    throw new MappingParseError(`coordinateOrigin 必须是 [-${domainSize / 2}, ...]`, 'source.coordinateOrigin');
  }
  const src = {
    projectId: needStr(source.projectId, 'source.projectId', 80),
    projectName: needStr(source.projectName, 'source.projectName', 80),
    revision: needInt(source.revision, 'source.revision', 0, 1e9),
    domainSize,
    coordinateOrigin: [-domainSize / 2, -domainSize / 2, -domainSize / 2] as Coord3,
    volumeChecksum: needInt(source.volumeChecksum, 'source.volumeChecksum', 0, 0xffffffff),
    occupiedCells: needInt(source.occupiedCells, 'source.occupiedCells', 0, 1e9),
  };

  const materialsRaw = raw.materials;
  if (!Array.isArray(materialsRaw) || materialsRaw.length === 0 || materialsRaw.length > 64) {
    throw new MappingParseError('材料表必须是 1..64 项的数组', 'materials');
  }
  const matIds = new Set<number>();
  const materials: MaterialDef[] = materialsRaw.map((m, i) => {
    const path = `materials[${i}]`;
    if (!isObj(m)) throw new MappingParseError('材料必须是对象', path);
    const id = needInt(m.id, `${path}.id`, 1, 255);
    if (matIds.has(id)) throw new MappingParseError(`材料 id 重复: ${id}`, `${path}.id`);
    matIds.add(id);
    const name = needStr(m.name, `${path}.name`, 40);
    const rgb = m.rgb;
    if (
      !Array.isArray(rgb) ||
      rgb.length !== 3 ||
      !rgb.every((c) => typeof c === 'number' && Number.isInteger(c) && c >= 0 && c <= 255)
    ) {
      throw new MappingParseError('RGB 必须是三个 0..255 整数', `${path}.rgb`);
    }
    return { id, name: name.trim(), rgb: [rgb[0], rgb[1], rgb[2]] as [number, number, number] };
  });

  const statsRaw = raw.stats;
  if (!isObj(statsRaw)) throw new MappingParseError('缺少 stats', 'stats');
  const stats = {
    unitFaceCount: needInt(statsRaw.unitFaceCount, 'stats.unitFaceCount', 0, 1e9),
    faceCount: needInt(statsRaw.faceCount, 'stats.faceCount', 0, 1e9),
    vertexCount: needInt(statsRaw.vertexCount, 'stats.vertexCount', 0, 1e9),
    probes: needInt(statsRaw.probes, 'stats.probes', 0, 1e12),
    candidateCells: needInt(statsRaw.candidateCells, 'stats.candidateCells', 0, 1e12),
    buildMs: needNum(statsRaw.buildMs, 'stats.buildMs'),
    mergeMs: needNum(statsRaw.mergeMs, 'stats.mergeMs'),
    objBytes: needInt(statsRaw.objBytes, 'stats.objBytes', 0, 1e12),
    mappingBytes: needInt(statsRaw.mappingBytes, 'stats.mappingBytes', 0, 1e12),
  };

  const propsRaw = raw.properties;
  if (!isObj(propsRaw)) throw new MappingParseError('缺少 properties', 'properties');
  const declarations = propsRaw.declarations;
  if (!Array.isArray(declarations) || !declarations.every((d) => typeof d === 'string')) {
    throw new MappingParseError('declarations 必须是字符串数组', 'properties.declarations');
  }
  const properties = {
    boundaryKind: 'solid-geometry-boundary' as const,
    components: needInt(propsRaw.components, 'properties.components', 0, 1e9),
    edgeTotal: needInt(propsRaw.edgeTotal, 'properties.edgeTotal', 0, 1e12),
    boundaryEdges: needInt(propsRaw.boundaryEdges, 'properties.boundaryEdges', 0, 1e12),
    nonManifoldEdges: needInt(propsRaw.nonManifoldEdges, 'properties.nonManifoldEdges', 0, 1e12),
    coplanarSeamEdges: needInt(propsRaw.coplanarSeamEdges, 'properties.coplanarSeamEdges', 0, 1e12),
    declarations: declarations as string[],
  };

  const facesRaw = raw.faces;
  if (!Array.isArray(facesRaw)) throw new MappingParseError('faces 必须是数组', 'faces');
  const faces: MappingFace[] = facesRaw.map((f, i) => {
    const path = `faces[${i}]`;
    if (!isObj(f)) throw new MappingParseError('面条目必须是对象', path);
    const fno = needInt(f.f, `${path}.f`, 1, 1e9);
    if (fno !== i + 1) {
      throw new MappingParseError(`面序号必须连续（期望 ${i + 1}，收到 ${fno}）`, `${path}.f`);
    }
    const mat = needInt(f.mat, `${path}.mat`, 1, 255);
    const axis = needInt(f.axis, `${path}.axis`, 0, 2) as Axis;
    const signRaw = needInt(f.sign, `${path}.sign`, -1, 1);
    if (signRaw !== 1 && signRaw !== -1) {
      throw new MappingParseError('sign 必须是 1 或 -1', `${path}.sign`);
    }
    const plane = needInt(f.plane, `${path}.plane`, -1e6, 1e6);
    const rect = f.rect;
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every((v) => typeof v === 'number' && Number.isInteger(v))) {
      throw new MappingParseError('rect 必须是 4 个整数 [u0, v0, u1, v1]', `${path}.rect`);
    }
    const [u0, v0, u1, v1] = rect as [number, number, number, number];
    if (!(u0 < u1 && v0 < v1)) {
      throw new MappingParseError(`rect 必须满足 u0<u1 且 v0<v1，收到 [${rect.join(', ')}]`, `${path}.rect`);
    }
    const units = needInt(f.units, `${path}.units`, 1, 1e9);
    if (units !== (u1 - u0) * (v1 - v0)) {
      throw new MappingParseError(
        `units=${units} 与矩形覆盖 ${(u1 - u0) * (v1 - v0)} 不一致`,
        `${path}.units`,
      );
    }
    const entry: MappingFace = { f: fno, mat, axis, sign: signRaw as Sign, plane, rect: [u0, v0, u1, v1], units };
    if (f.cell !== undefined) {
      const c = f.cell;
      if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => typeof v === 'number' && Number.isInteger(v))) {
        throw new MappingParseError('cell 必须是 3 个整数', `${path}.cell`);
      }
      entry.cell = [c[0], c[1], c[2]];
    }
    return entry;
  });

  return {
    format: MAPPING_FORMAT,
    formatVersion: MAPPING_FORMAT_VERSION,
    exportId,
    exportedAt,
    mode,
    source: src,
    materials,
    stats,
    properties,
    faces,
  };
}

// ---------------------------------------------------------------------------
// Pair verification
// ---------------------------------------------------------------------------

export type DeliveryIssueKind =
  | 'obj-syntax'
  | 'index-range'
  | 'zero-area'
  | 'reversed-face'
  | 'geometry-mismatch'
  | 'material-mismatch'
  | 'mapping-syntax'
  | 'mapping-schema'
  | 'mapping-oob'
  | 'unknown-material'
  | 'count-mismatch'
  | 'duplicate-unit'
  | 'unit-count-mismatch'
  | 'missing-unit'
  | 'extra-unit';

export interface DeliveryIssue {
  kind: DeliveryIssueKind;
  /** 1-based face index when the issue is tied to one delivered face. */
  faceIndex?: number;
  /** Source cell when the issue can be located to a cell. */
  cell?: Coord3;
  message: string;
}

export type LiveDiffState = 'match' | 'mismatch' | 'skipped-historical' | 'not-requested';

export interface DeliveryVerification {
  ok: boolean;
  issues: DeliveryIssue[];
  obj: ParsedObj;
  mapping: DeliveryMapping | null;
  expandedUnitFaces: number;
  declaredUnitFaces: number | null;
  liveDiff: LiveDiffState;
}

const MAX_ISSUES_PER_KIND = 40;

function crossOf(a: Coord3, b: Coord3, c: Coord3): Coord3 {
  const e1: Coord3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2: Coord3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0],
  ];
}

const coordKey = (c: Coord3): string => `${c[0]},${c[1]},${c[2]}`;

/**
 * Verify an OBJ + mapping pair. With `liveVol` given, a live-volume diff also
 * runs when the mapping's frozen checksum matches the live volume (missing /
 * extra unit faces located to their cells); a different checksum marks the
 * pair as a historical draft and skips the live diff.
 */
export function verifyDeliveryPair(
  objText: string,
  mappingRaw: unknown,
  liveVol: OctreeVolume | null,
): DeliveryVerification {
  const issues: DeliveryIssue[] = [];
  const push = (issue: DeliveryIssue): void => {
    const count = issues.reduce((n, i) => (i.kind === issue.kind ? n + 1 : n), 0);
    if (count < MAX_ISSUES_PER_KIND) issues.push(issue);
  };

  // ---- 1. OBJ syntax ----
  const obj = parseObjText(objText);
  for (const e of obj.errors) push({ kind: 'obj-syntax', message: e });

  // ---- 2. mapping parse ----
  let mapping: DeliveryMapping | null = null;
  let mappingText = mappingRaw;
  if (typeof mappingText === 'string') {
    try {
      mappingText = JSON.parse(mappingText) as unknown;
    } catch (e) {
      push({ kind: 'mapping-syntax', message: `映射 JSON 解析失败: ${(e as Error).message}` });
      mappingText = null;
    }
  }
  if (mappingText !== null && mappingText !== undefined) {
    try {
      mapping = parseMappingJson(mappingText);
    } catch (e) {
      if (e instanceof MappingParseError) {
        push({ kind: 'mapping-schema', message: `映射校验失败 @${e.path}: ${e.message}` });
      } else {
        push({ kind: 'mapping-schema', message: `映射校验失败: ${(e as Error).message}` });
      }
    }
  }

  // ---- 3. OBJ face index legality + zero-area + internal winding ----
  const vCount = obj.positions.length;
  const nCount = obj.normals.length;
  obj.faces.forEach((face, i) => {
    const fno = i + 1;
    for (const vi of face.verts) {
      if (vi < 0 || vi >= vCount) {
        push({ kind: 'index-range', faceIndex: fno, message: `面 #${fno} 引用顶点 ${vi + 1}，超出 1..${vCount}` });
        break;
      }
    }
    if (face.normalIndex !== null && (face.normalIndex < 0 || face.normalIndex >= nCount)) {
      push({ kind: 'index-range', faceIndex: fno, message: `面 #${fno} 引用法线 ${face.normalIndex + 1}，超出 1..${nCount}` });
    }
    const [a, b, c] = face.verts.map((vi) => obj.positions[vi] ?? ([0, 0, 0] as Coord3));
    const cross = crossOf(a, b, c);
    const area2 = cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2];
    if (area2 < 1e-12) {
      push({ kind: 'zero-area', faceIndex: fno, message: `面 #${fno} 面积为零（第 ${face.line} 行）` });
      return;
    }
    if (face.normalIndex !== null && obj.normals[face.normalIndex]) {
      const n = obj.normals[face.normalIndex];
      if (cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2] <= 0) {
        push({
          kind: 'reversed-face',
          faceIndex: fno,
          message: `面 #${fno} 绕序与其 vn 法线 (${n.join(', ')}) 相反（第 ${face.line} 行）`,
        });
      }
    }
  });

  // ---- 4. OBJ <-> mapping cross checks ----
  let expandedUnitFaces = 0;
  let liveDiff: LiveDiffState = 'not-requested';
  if (mapping) {
    if (obj.faces.length !== mapping.faces.length) {
      push({
        kind: 'count-mismatch',
        message: `OBJ 面数 ${obj.faces.length} 与映射面数 ${mapping.faces.length} 不一致（配套文件不完整或被改动）`,
      });
    }
    if (mapping.stats.faceCount !== mapping.faces.length) {
      push({
        kind: 'count-mismatch',
        message: `映射 stats.faceCount=${mapping.stats.faceCount} 与实际 faces 数组 ${mapping.faces.length} 不一致`,
      });
    }
    const matIds = new Set(mapping.materials.map((m) => m.id));
    const coverage = new Map<string, { count: number; mat: number; cell: Coord3 }>();
    const S = mapping.source.domainSize;

    mapping.faces.forEach((mf, i) => {
      const fno = i + 1;
      if (!matIds.has(mf.mat)) {
        push({ kind: 'unknown-material', faceIndex: fno, message: `面 #${fno} 引用材料 #${mf.mat}，不在冻结材料表中` });
      }
      const rect: MeshRect = {
        axis: mf.axis,
        sign: mf.sign,
        plane: mf.plane,
        u0: mf.rect[0],
        v0: mf.rect[1],
        u1: mf.rect[2],
        v1: mf.rect[3],
        mat: mf.mat,
      };
      // unit-mode informational cell must agree with the authoritative rect.
      if (mf.cell) {
        const expect = cellOfUV(rect, rect.u0, rect.v0);
        if (expect[0] !== mf.cell[0] || expect[1] !== mf.cell[1] || expect[2] !== mf.cell[2]) {
          push({
            kind: 'geometry-mismatch',
            faceIndex: fno,
            cell: mf.cell,
            message: `面 #${fno} 的 cell (${mf.cell.join(', ')}) 与 rect 推导 (${expect.join(', ')}) 不一致`,
          });
        }
      }
      // Expand to unit faces: domain bounds + coverage bookkeeping.
      for (const uf of unitFacesOfRect(rect)) {
        expandedUnitFaces++;
        if (!inDomain(S, uf.cell[0], uf.cell[1], uf.cell[2])) {
          push({
            kind: 'mapping-oob',
            faceIndex: fno,
            cell: uf.cell,
            message: `面 #${fno} 的源格 (${uf.cell.join(', ')}) 超出工作域 [-${S / 2}, ${S / 2})³（映射越界）`,
          });
        }
        const key = unitFaceKey(uf);
        const hit = coverage.get(key);
        if (hit) {
          hit.count++;
          push({
            kind: 'duplicate-unit',
            faceIndex: fno,
            cell: uf.cell,
            message: `单位露面 格(${uf.cell.join(', ')}) 法向${normalOf(uf.axis, uf.sign).join(',')} 被重复覆盖（面 #${fno}）`,
          });
        } else {
          coverage.set(key, { count: 1, mat: uf.mat, cell: uf.cell });
        }
      }

      // OBJ quad must equal the rect-derived quad, in delivery order.
      const of = obj.faces[i];
      if (of) {
        const expected = rectCorners(rect);
        const actual = of.verts.map((vi) => obj.positions[vi]);
        const exact = actual.every((c, k) => {
          const e = expected[k];
          return c && c[0] === e[0] && c[1] === e[1] && c[2] === e[2];
        });
        if (!exact) {
          const setOf = (cs: (Coord3 | undefined)[]): string =>
            cs
              .filter((c): c is Coord3 => !!c)
              .map(coordKey)
              .sort()
              .join(' ');
          if (setOf(actual) === setOf(expected)) {
            const cross = crossOf(actual[0]!, actual[1]!, actual[2]!);
            const n = normalOf(mf.axis, mf.sign);
            const reversed = cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2] <= 0;
            push({
              kind: reversed ? 'reversed-face' : 'geometry-mismatch',
              faceIndex: fno,
              message: reversed
                ? `面 #${fno} 顶点集合正确但绕序反向（外法向应为 (${n.join(', ')})）`
                : `面 #${fno} 顶点顺序与交付约定不一致`,
            });
          } else {
            push({
              kind: 'geometry-mismatch',
              faceIndex: fno,
              message: `面 #${fno} 的 OBJ 顶点与映射矩形 [${mf.rect.join(', ')}] @plane=${mf.plane} 不一致`,
            });
          }
        }
        // usemtl keeps the independent material numbering: mat_<id>.
        if (of.usemtl !== null && of.usemtl !== `mat_${mf.mat}`) {
          push({
            kind: 'material-mismatch',
            faceIndex: fno,
            message: `面 #${fno} 的 OBJ 材料 ${of.usemtl} 与映射材料 mat_${mf.mat} 不一致`,
          });
        }
      }
    });

    if (mapping.stats.unitFaceCount !== expandedUnitFaces) {
      push({
        kind: 'unit-count-mismatch',
        message: `声明单位露面 ${mapping.stats.unitFaceCount}，映射实际展开 ${expandedUnitFaces}（可能存在漏面）`,
      });
    }

    // ---- 5. live-volume diff (only meaningful for the current draft) ----
    if (liveVol) {
      const liveChecksum = liveVol.checksum();
      if (liveChecksum === mapping.source.volumeChecksum >>> 0) {
        const liveSet = new Map<string, Coord3>();
        for (const uf of extractUnitFaces(liveVol).faces) {
          liveSet.set(unitFaceKey(uf), uf.cell);
        }
        let missing = 0;
        let extra = 0;
        for (const [key, cell] of liveSet) {
          if (!coverage.has(key)) {
            missing++;
            push({
              kind: 'missing-unit',
              cell,
              message: `当前体积的单位露面 格(${cell.join(', ')}) 在导入网格中缺失（漏面）`,
            });
          }
        }
        for (const [key, v] of coverage) {
          if (!liveSet.has(key)) {
            extra++;
            push({
              kind: 'extra-unit',
              cell: v.cell,
              message: `导入网格的单位露面 格(${v.cell.join(', ')}) 在当前体积中不存在（多面）`,
            });
          }
        }
        liveDiff = missing === 0 && extra === 0 ? 'match' : 'mismatch';
      } else {
        liveDiff = 'skipped-historical';
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    obj,
    mapping,
    expandedUnitFaces,
    declaredUnitFaces: mapping ? mapping.stats.unitFaceCount : null,
    liveDiff,
  };
}

/** Draft badge for an imported pair against the live project. */
export function mappingBadge(
  mapping: DeliveryMapping,
  live: { projectId: string; volumeChecksum: number },
): 'current' | 'historical' | 'foreign' {
  if (mapping.source.projectId !== live.projectId) return 'foreign';
  return mapping.source.volumeChecksum >>> 0 === live.volumeChecksum >>> 0 ? 'current' : 'historical';
}
