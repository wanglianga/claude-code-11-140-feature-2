import { exportSurfaceDelivery } from './meshdelivery';
import { OctreeVolume } from './octree';
import { applyBox } from './ops';
import { DEFAULT_MATERIALS } from './project';
import type { VoxelStore } from './ops';

/**
 * The mandated delivery-comparison scenario, run on a fresh 32^3 domain:
 *
 *   1. box16   — a 16^3 same-material solid box
 *                (expect 1536 unit exposed faces, 6 merged rectangles);
 *   2. checker — repaint the +X surface layer in a two-material checkerboard
 *                (unit faces unchanged; merging cannot cross material edges);
 *   3. hole    — bore a 4x4 through-hole along Z
 *                (openings remove exterior faces, tunnel walls add interior);
 *   4. touch   — attach an 8^3 box that meets the first box ONLY along an
 *                edge line (no shared faces: non-manifold contact, reported
 *                in properties, never welded).
 *
 * Every stage records the real delivered face counts, mapping size, build
 * visits and export byte sizes for BOTH delivery modes.
 */

export interface DeliveryStageReport {
  key: string;
  label: string;
  occupiedCells: number;
  checksum: number;
  unitFaces: number;
  mergedRects: number;
  probes: number;
  candidateCells: number;
  buildMs: number;
  mergeMs: number;
  objBytesUnit: number;
  objBytesMerged: number;
  mappingBytesUnit: number;
  mappingBytesMerged: number;
  mappingFacesUnit: number;
  mappingFacesMerged: number;
  components: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  coplanarSeamEdges: number;
}

export interface DeliveryScenarioReport {
  domainSize: number;
  stages: DeliveryStageReport[];
  totalMs: number;
}

interface ScenarioStage {
  key: string;
  label: string;
  run: (vol: VoxelStore) => void;
}

/** Stage edits, reusable by tests that replay them on a dense reference. */
export const DELIVERY_STAGES: readonly ScenarioStage[] = [
  {
    key: 'box16',
    label: '16³ 同色实心盒（材料 #1）',
    run: (vol) => {
      applyBox(vol, [-8, -8, -8], [8, 8, 8], 1);
    },
  },
  {
    key: 'checker',
    label: '+X 面改棋盘材料（#1/#2 交替）',
    run: (vol) => {
      for (let y = -8; y < 8; y++) {
        for (let z = -8; z < 8; z++) {
          const even = (((y + z) % 2) + 2) % 2 === 0;
          applyBox(vol, [7, y, z], [8, y + 1, z + 1], even ? 2 : 1);
        }
      }
    },
  },
  {
    key: 'hole',
    label: '挖 4×4 贯通孔（沿 Z 轴）',
    run: (vol) => {
      applyBox(vol, [-2, -2, -8], [2, 2, 8], 0);
    },
  },
  {
    key: 'touch',
    label: '接 8³ 盒（仅沿棱线相触，材料 #3）',
    run: (vol) => {
      applyBox(vol, [8, 8, -8], [16, 16, 0], 3);
    },
  },
];

function measureStage(vol: OctreeVolume, key: string, label: string): DeliveryStageReport {
  const stats = vol.stats();
  const checksum = vol.checksum();
  const source = {
    projectId: 'delivery-scenario',
    projectName: `交付场景 ${key}`,
    revision: 0,
    domainSize: vol.size,
    coordinateOrigin: [-vol.size / 2, -vol.size / 2, -vol.size / 2] as [number, number, number],
    volumeChecksum: checksum,
    occupiedCells: stats.occupiedCells,
  };
  const ids = { exportId: `scenario-${key}`, exportedAt: '2026-01-01T00:00:00.000Z' };
  const unit = exportSurfaceDelivery({ vol, materials: DEFAULT_MATERIALS, mode: 'unit', source, ...ids });
  const merged = exportSurfaceDelivery({ vol, materials: DEFAULT_MATERIALS, mode: 'merged', source, ...ids });
  const props = merged.mapping.properties;
  return {
    key,
    label,
    occupiedCells: stats.occupiedCells,
    checksum,
    unitFaces: unit.mesh.unitFaceCount,
    mergedRects: merged.mesh.rects.length,
    probes: merged.mesh.extraction.probes,
    candidateCells: merged.mesh.extraction.candidateCells,
    buildMs: Math.round(merged.mesh.extraction.buildMs * 1000) / 1000,
    mergeMs: Math.round(merged.mesh.mergeMs * 1000) / 1000,
    objBytesUnit: unit.objBytes,
    objBytesMerged: merged.objBytes,
    mappingBytesUnit: unit.mappingBytes,
    mappingBytesMerged: merged.mappingBytes,
    mappingFacesUnit: unit.mapping.faces.length,
    mappingFacesMerged: merged.mapping.faces.length,
    components: props.components,
    boundaryEdges: props.boundaryEdges,
    nonManifoldEdges: props.nonManifoldEdges,
    coplanarSeamEdges: props.coplanarSeamEdges,
  };
}

/** Run the whole scenario on a fresh 32^3 octree and measure every stage. */
export function runDeliveryScenario(): DeliveryScenarioReport {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const vol = new OctreeVolume(32);
  const stages: DeliveryStageReport[] = [];
  for (const stage of DELIVERY_STAGES) {
    stage.run(vol);
    stages.push(measureStage(vol, stage.key, stage.label));
  }
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { domainSize: 32, stages, totalMs: Math.round((t1 - t0) * 1000) / 1000 };
}

const pad = (s: string | number, w: number): string => String(s).padStart(w);

/** Deterministic plain-text report (UI modal + verification artifact). */
export function formatDeliveryScenario(r: DeliveryScenarioReport): string {
  const lines: string[] = [];
  lines.push(`体素表面网格交付场景 · 工作域 ${r.domainSize}³ · 总耗时 ${r.totalMs} ms`);
  lines.push('交付物：OBJ 文本 + 独立映射 JSON（两种模式均保留逐面来源映射）');
  lines.push('');
  for (const s of r.stages) {
    lines.push(`■ ${s.label}`);
    lines.push(
      `  占用格 ${s.occupiedCells} · checksum ${s.checksum} · 单位露面 ${s.unitFaces} · 合并矩形 ${s.mergedRects}`,
    );
    lines.push(
      `  构建访问：邻格探测 ${s.probes} · 叶面候选 ${s.candidateCells} · 提取 ${s.buildMs} ms · 合并/分析 ${s.mergeMs} ms`,
    );
    lines.push(
      `  映射规模：unit ${s.mappingFacesUnit} 面 / merged ${s.mappingFacesMerged} 面 · ` +
        `映射字节 ${s.mappingBytesUnit} / ${s.mappingBytesMerged}`,
    );
    lines.push(`  OBJ 字节：unit ${s.objBytesUnit} / merged ${s.objBytesMerged}`);
    lines.push(
      `  性质：连通组件 ${s.components} · 非流形边 ${s.nonManifoldEdges} · 边界边 ${s.boundaryEdges} · 共面分段缝 ${s.coplanarSeamEdges}`,
    );
    lines.push('');
  }
  lines.push('对照汇总（单位露面 / 合并矩形 / OBJ字节u / OBJ字节m / 映射字节u / 映射字节m）');
  for (const s of r.stages) {
    lines.push(
      `  ${pad(s.key, 8)} ${pad(s.unitFaces, 6)} / ${pad(s.mergedRects, 5)} / ${pad(s.objBytesUnit, 7)} / ${pad(
        s.objBytesMerged,
        7,
      )} / ${pad(s.mappingBytesUnit, 7)} / ${pad(s.mappingBytesMerged, 7)}`,
    );
  }
  lines.push('');
  lines.push('说明：交付为实体几何边界；仅棱/角相触的格体产生非流形边，如实计数，不焊接、不声明可直接打印。');
  return lines.join('\n');
}
