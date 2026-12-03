import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectController } from '../core/controller';
import {
  exportSurfaceDelivery,
  mappingBadge,
  verifyDeliveryPair,
  type DeliveryMapping,
  type DeliveryVerification,
  type MappingFace,
  type SurfaceDelivery,
} from '../core/meshdelivery';
import { formatDeliveryScenario, runDeliveryScenario } from '../core/deliveryscenario';
import {
  normalOf,
  resolveSourceCell,
  type DeliveryMode,
  type MeshRect,
} from '../core/surfacemesh';
import {
  clampCamera,
  createDefaultCamera,
  rayFromScreen,
  type OrbitCamera,
} from '../core/camera';
import { rgbToCss } from '../core/coords';
import { downloadTextFile } from '../storage/idb';
import { VoxelRenderer } from '../webgl/renderer';
import type { SurfaceGeometry } from '../core/geometry';
import type { Coord3 } from '../core/types';
import type { Ray } from '../core/raycast';

/**
 * 网格交付中心 — the surface-mesh delivery modal.
 *
 * 导出页 builds the frozen OBJ + mapping pair from the CURRENT volume (with
 * the exporter's self-check) and downloads both companions together or none.
 * 导入检查页 is a read-only previewer: it re-reads the actual files the user
 * picks, verifies the pair (indices, zero-area, winding, OBJ↔mapping
 * geometry, mapping bounds, unit-face coverage exactly once, live-volume
 * diff) and renders the PARSED FILE bytes — never the in-memory mesh.
 */

type ToastFn = (message: string, kind?: 'info' | 'error' | 'success') => void;

export function MeshDeliveryModal({
  open,
  controller,
  onClose,
  onToast,
}: {
  open: boolean;
  controller: ProjectController;
  onClose: () => void;
  onToast: ToastFn;
}) {
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-xwide" role="dialog" aria-label="网格交付中心">
        <MeshDeliveryBody controller={controller} onClose={onClose} onToast={onToast} />
      </div>
    </div>
  );
}

function MeshDeliveryBody({
  controller,
  onClose,
  onToast,
}: {
  controller: ProjectController;
  onClose: () => void;
  onToast: ToastFn;
}) {
  const [tab, setTab] = useState<'export' | 'import'>('export');
  return (
    <>
      <div className="modal-head">
        <h2>网格交付中心 · 体素表面网格（OBJ + 独立映射 JSON）</h2>
        <button className="modal-close" onClick={onClose} aria-label="关闭">
          ✕
        </button>
      </div>
      <div className="modal-body">
        <div className="right-tabs deliver-tabs">
          <button className={tab === 'export' ? 'rtab active' : 'rtab'} onClick={() => setTab('export')}>
            导出交付
          </button>
          <button className={tab === 'import' ? 'rtab active' : 'rtab'} onClick={() => setTab('import')}>
            导入检查（只读预览器）
          </button>
        </div>
        {tab === 'export' ? (
          <ExportTab controller={controller} onToast={onToast} />
        ) : (
          <ImportTab controller={controller} onToast={onToast} />
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// export tab
// ---------------------------------------------------------------------------

function ExportTab({ controller, onToast }: { controller: ProjectController; onToast: ToastFn }) {
  const [mode, setMode] = useState<DeliveryMode>('merged');
  const [scenarioText, setScenarioText] = useState<string | null>(null);
  const [scenarioRunning, setScenarioRunning] = useState(false);

  // Build the real pair in memory for honest stats; the exporter self-checks
  // it, so what we show is exactly what would be downloaded.
  const delivery: SurfaceDelivery = useMemo(() => {
    const vol = controller.vol;
    const stats = vol.stats();
    return exportSurfaceDelivery({
      vol,
      materials: controller.doc.materials,
      mode,
      source: {
        projectId: controller.doc.id,
        projectName: controller.doc.name,
        revision: controller.doc.revision,
        domainSize: vol.size,
        coordinateOrigin: [-vol.size / 2, -vol.size / 2, -vol.size / 2],
        volumeChecksum: vol.checksum(),
        occupiedCells: stats.occupiedCells,
      },
      exportId: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `exp-${Date.now()}`,
      exportedAt: new Date().toISOString(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, controller.volumeVersion, mode]);

  const p = delivery.mapping.properties;
  const st = delivery.mapping.stats;

  const onDownload = (): void => {
    try {
      // The pair was self-checked at build time; download both companions
      // together. Closing the modal without this click writes nothing.
      downloadTextFile(delivery.objFile, delivery.objText, 'text/plain;charset=utf-8');
      downloadTextFile(delivery.mappingFile, delivery.mappingText, 'application/json;charset=utf-8');
      onToast(
        `已导出配套文件 ${delivery.objFile} + ${delivery.mappingFile}（${st.faceCount} 面 / ${st.unitFaceCount} 单位露面，自检通过）`,
        'success',
      );
    } catch (e) {
      onToast(`导出失败，未写出任何文件：${(e as Error).message}`, 'error');
    }
  };

  const onScenario = (): void => {
    setScenarioRunning(true);
    setScenarioText(null);
    // Let the spinner paint before the (synchronous) scenario run.
    window.setTimeout(() => {
      try {
        const report = runDeliveryScenario();
        setScenarioText(formatDeliveryScenario(report));
      } catch (e) {
        onToast(`场景演示失败：${(e as Error).message}`, 'error');
      } finally {
        setScenarioRunning(false);
      }
    }, 30);
  };

  return (
    <div className="deliver-export">
      <div className="panel-section">
        <div className="panel-title">交付模式（两种模式几何边界完全一致，均保留逐面来源映射）</div>
        <div className="mode-row">
          <label className="mode-radio">
            <input type="radio" checked={mode === 'merged'} onChange={() => setMode('merged')} />
            矩形合并 — 同平面同方向同材料的连续露面合为矩形（16³ 盒 → 6 面）
          </label>
          <label className="mode-radio">
            <input type="radio" checked={mode === 'unit'} onChange={() => setMode('unit')} />
            单位露面 — 每格露面独立四边形（16³ 盒 → 1536 面）
          </label>
        </div>
      </div>

      <div className="deliver-stat-grid">
        <div className="stat-group">
          <div className="stat-group-title">交付规模（实时构建自当前体积）</div>
          <div className="stat-grid">
            <MiniStat label="单位露面" value={st.unitFaceCount.toLocaleString()} />
            <MiniStat label={`交付面片（${mode === 'merged' ? '合并矩形' : '单位四边形'}）`} value={st.faceCount.toLocaleString()} accent />
            <MiniStat label="OBJ 顶点" value={st.vertexCount.toLocaleString()} />
            <MiniStat label="构建访问（邻格探测 / 叶面候选）" value={`${st.probes.toLocaleString()} / ${st.candidateCells.toLocaleString()}`} />
            <MiniStat label="提取 / 合并耗时" value={`${st.buildMs} ms / ${st.mergeMs} ms`} />
          </div>
        </div>
        <div className="stat-group">
          <div className="stat-group-title">导出字节</div>
          <div className="stat-grid">
            <MiniStat label="OBJ 文本" value={`${st.objBytes.toLocaleString()} B`} />
            <MiniStat label="映射 JSON" value={`${st.mappingBytes.toLocaleString()} B`} />
            <MiniStat label="合计" value={`${(st.objBytes + st.mappingBytes).toLocaleString()} B`} accent />
          </div>
        </div>
        <div className="stat-group">
          <div className="stat-group-title">拓扑性质（如实报告，不焊接、不声明可直接打印）</div>
          <div className="stat-grid">
            <MiniStat label="连通组件" value={String(p.components)} />
            <MiniStat label="非流形边（&gt;2 面共边）" value={String(p.nonManifoldEdges)} warn={p.nonManifoldEdges > 0} />
            <MiniStat label="边界边（应为 0）" value={String(p.boundaryEdges)} warn={p.boundaryEdges > 0} />
            <MiniStat label="共面分段缝（共线分段）" value={p.coplanarSeamEdges.toLocaleString()} />
          </div>
        </div>
        <div className="stat-group">
          <div className="stat-group-title">冻结源（导出后改色/挖孔只影响下一稿）</div>
          <div className="stat-grid">
            <MiniStat label="工程" value={controller.doc.name} small />
            <MiniStat label="revision" value={`v${controller.doc.revision}`} />
            <MiniStat label="体积校验和" value={String(delivery.mapping.source.volumeChecksum)} />
            <MiniStat label="冻结材料表" value={`${delivery.mapping.materials.length} 种`} />
          </div>
        </div>
      </div>

      <div className="declarations">
        {delivery.mapping.properties.declarations.map((d, i) => (
          <div key={i} className="declaration-item">
            · {d}
          </div>
        ))}
      </div>

      <div className="modal-toolbar deliver-actions">
        <button className="mini-btn primary" onClick={onDownload}>
          下载配套 OBJ + 映射 JSON（已自检）
        </button>
        <button className="mini-btn" onClick={onScenario} disabled={scenarioRunning}>
          {scenarioRunning ? '场景运行中…' : '运行交付场景演示（16³ 盒 → 棋盘 → 通孔 → 棱触盒）'}
        </button>
        <span className="muted">
          取消（关闭本窗口）不会写出任何文件；自检失败时两个文件都不会下载，不会留下半份配套。
        </span>
      </div>

      {scenarioText && <pre className="bench-report deliver-scenario">{scenarioText}</pre>}
    </div>
  );
}

function MiniStat({ label, value, accent, warn, small }: { label: string; value: string; accent?: boolean; warn?: boolean; small?: boolean }) {
  const cls = accent ? 'stat-value accent' : warn ? 'stat-value warn' : 'stat-value';
  return (
    <div className="stat-item">
      <div className="stat-label">{label}</div>
      <div className={`${cls} ${small ? 'small' : ''}`}>{value}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// import tab (read-only re-reading previewer)
// ---------------------------------------------------------------------------

interface ImportSession {
  objName: string;
  mapName: string;
  objText: string;
  mappingText: string;
  verification: DeliveryVerification;
}

const ISSUE_KIND_LABEL: Record<string, string> = {
  'obj-syntax': 'OBJ 语法',
  'index-range': '索引越界',
  'zero-area': '零面积面',
  'reversed-face': '反向面',
  'geometry-mismatch': '几何不一致',
  'material-mismatch': '材料不一致',
  'mapping-syntax': '映射语法',
  'mapping-schema': '映射结构',
  'mapping-oob': '映射越界',
  'unknown-material': '未知材料',
  'count-mismatch': '数量不符',
  'duplicate-unit': '重复覆盖',
  'unit-count-mismatch': '单位面数不符',
  'missing-unit': '缺单位面',
  'extra-unit': '多单位面',
};

function ImportTab({ controller, onToast }: { controller: ProjectController; onToast: ToastFn }) {
  const [objFile, setObjFile] = useState<File | null>(null);
  const [mapFile, setMapFile] = useState<File | null>(null);
  const [session, setSession] = useState<ImportSession | null>(null);
  const [selectedFace, setSelectedFace] = useState<number | null>(null);
  const [pickPoint, setPickPoint] = useState<Coord3 | null>(null);
  const [checking, setChecking] = useState(false);

  const runVerification = (objText: string, mappingText: string): DeliveryVerification => {
    // Re-verify against the LIVE volume: the live diff locates missing/extra
    // unit faces to their cells when the frozen checksum still matches.
    return verifyDeliveryPair(objText, mappingText, controller.vol);
  };

  const onCheck = async (): Promise<void> => {
    if (!objFile || !mapFile) {
      onToast('请同时选择 OBJ 文件与映射 JSON 文件（配套检查）', 'error');
      return;
    }
    setChecking(true);
    try {
      const objText = await objFile.text();
      const mappingText = await mapFile.text();
      const verification = runVerification(objText, mappingText);
      setSession({ objName: objFile.name, mapName: mapFile.name, objText, mappingText, verification });
      setSelectedFace(null);
      setPickPoint(null);
      if (verification.ok) {
        onToast(`配套核验通过：${verification.expandedUnitFaces.toLocaleString()} 个单位露面恰覆盖一次`, 'success');
      } else {
        onToast(`核验发现 ${verification.issues.length} 个问题，可在列表中定位到面/格`, 'error');
      }
    } catch (e) {
      onToast(`读取文件失败：${(e as Error).message}`, 'error');
    } finally {
      setChecking(false);
    }
  };

  const onRecheck = (): void => {
    if (!session) return;
    const verification = runVerification(session.objText, session.mappingText);
    setSession({ ...session, verification });
    onToast('已用当前体积重新核验（活体比对已刷新）', 'info');
  };

  // Live badge: flips to 历史稿 when the author edits the source after import.
  const badge = useMemo(() => {
    const mapping = session?.verification.mapping;
    if (!mapping) return null;
    return mappingBadge(mapping, {
      projectId: controller.doc.id,
      volumeChecksum: controller.vol.checksum(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, controller, controller.volumeVersion]);

  const v = session?.verification ?? null;
  const mapping = v?.mapping ?? null;

  return (
    <div className="deliver-import">
      <div className="file-pick-row">
        <FilePick label="OBJ 文件" accept=".obj,text/plain" file={objFile} onPick={setObjFile} />
        <FilePick label="映射 JSON" accept=".json,application/json" file={mapFile} onPick={setMapFile} />
        <button className="mini-btn primary" onClick={() => void onCheck()} disabled={checking}>
          {checking ? '检查中…' : '重读文件并检查'}
        </button>
        {session && (
          <button className="mini-btn" onClick={onRecheck}>
            用当前体积重新核验
          </button>
        )}
      </div>
      <div className="muted deliver-note">
        预览器只读取你选择的实际文件并重新解析核验，不会用内存中的原网格代替导入结果；刷新页面后重新选择同一对文件即可重现全部定位。
      </div>

      {session && v && (
        <>
          <div className="deliver-status">
            <span className={`draft-badge ${badge === 'current' ? 'badge-current' : badge === 'historical' ? 'badge-historical' : 'badge-foreign'}`}>
              {badge === 'current' ? '当前稿' : badge === 'historical' ? '历史稿（源已变更）' : '另一工程'}
            </span>
            <span className={v.ok ? 'verify-ok' : 'verify-bad'}>
              {v.ok
                ? `配套核验通过 · ${v.expandedUnitFaces.toLocaleString()} 单位露面恰覆盖一次`
                : `核验未通过 · ${v.issues.length} 个问题`}
            </span>
            <span className="muted">
              {session.objName} + {session.mapName} · OBJ {v.obj.positions.length} 顶点 / {v.obj.faces.length} 面
              {mapping ? ` · 映射 ${mapping.faces.length} 面 · 模式 ${mapping.mode === 'merged' ? '矩形合并' : '单位露面'}` : ' · 映射不可用'}
            </span>
            <span className="muted">
              活体比对：
              {v.liveDiff === 'match'
                ? '与当前体积逐单位面一致'
                : v.liveDiff === 'mismatch'
                  ? '与当前体积存在差异（见问题列表）'
                  : v.liveDiff === 'skipped-historical'
                    ? '源校验和已变，跳过（历史稿）'
                    : '未执行'}
            </span>
          </div>

          <div className="deliver-import-grid">
            <div className="deliver-left">
              <MeshPreview
                verification={v}
                selectedFace={selectedFace}
                domainSize={mapping?.source.domainSize ?? 64}
                onPick={(face, point) => {
                  setSelectedFace(face);
                  setPickPoint(point);
                }}
              />
              <div className="muted preview-hint">拖动旋转 · 滚轮缩放 · 点击面定位来源格与法向</div>
              <FaceDetail mapping={mapping} faceIndex={selectedFace} pickPoint={pickPoint} verification={v} />
            </div>
            <div className="deliver-right">
              <div className="panel-title">
                核验问题（{v.issues.length}）{v.issues.length > 0 && ' · 点击定位到面'}
              </div>
              {v.issues.length === 0 ? (
                <div className="empty-hint">
                  索引合法、无零面积面、绕序朝外、OBJ↔映射几何一致、映射未越界、单位露面展开恰覆盖一次。
                </div>
              ) : (
                <div className="issue-list">
                  {v.issues.map((issue, i) => (
                    <button
                      key={i}
                      className={`issue-item ${issue.faceIndex != null && issue.faceIndex === selectedFace ? 'active' : ''}`}
                      onClick={() => {
                        if (issue.faceIndex != null) {
                          setSelectedFace(issue.faceIndex);
                          setPickPoint(null);
                        }
                      }}
                      title={issue.faceIndex != null ? `定位到面 #${issue.faceIndex}` : undefined}
                    >
                      <span className="issue-kind">{ISSUE_KIND_LABEL[issue.kind] ?? issue.kind}</span>
                      <span className="issue-msg">{issue.message}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function FilePick({
  label,
  accept,
  file,
  onPick,
}: {
  label: string;
  accept: string;
  file: File | null;
  onPick: (f: File | null) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  return (
    <span className="file-pick">
      <button className="mini-btn" onClick={() => inputRef.current?.click()}>
        {label}
      </button>
      <span className="file-pick-name">{file ? file.name : '未选择'}</span>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        style={{ display: 'none' }}
        onChange={(e) => {
          onPick(e.target.files?.[0] ?? null);
          e.target.value = '';
        }}
      />
    </span>
  );
}

// ---------------------------------------------------------------------------
// face detail panel
// ---------------------------------------------------------------------------

function rectOfMappingFace(mf: MappingFace): MeshRect {
  return {
    axis: mf.axis,
    sign: mf.sign,
    plane: mf.plane,
    u0: mf.rect[0],
    v0: mf.rect[1],
    u1: mf.rect[2],
    v1: mf.rect[3],
    mat: mf.mat,
  };
}

const AXIS_NAME = ['X', 'Y', 'Z'];

function FaceDetail({
  mapping,
  faceIndex,
  pickPoint,
  verification,
}: {
  mapping: DeliveryMapping | null;
  faceIndex: number | null;
  pickPoint: Coord3 | null;
  verification: DeliveryVerification;
}) {
  if (faceIndex == null) {
    return <div className="empty-hint">在左侧预览中点击一个面，或在问题列表中定位，查看法向 / 材质 / 源格还原。</div>;
  }
  const mf = mapping?.faces[faceIndex - 1] ?? null;
  const of = verification.obj.faces[faceIndex - 1] ?? null;
  if (!of) return <div className="empty-hint">面 #{faceIndex} 不在 OBJ 中。</div>;

  let normalText = '—';
  let matText = '—';
  let matRgb: [number, number, number] | null = null;
  let coverageText = '—';
  let sourceCell: Coord3 | null = null;
  let outward: Coord3 | null = null;

  if (mf) {
    const n = normalOf(mf.axis, mf.sign);
    normalText = `(${n.join(', ')}) · ${mf.sign > 0 ? '+' : '−'}${AXIS_NAME[mf.axis]}`;
    const mat = mapping?.materials.find((m) => m.id === mf.mat);
    matText = `#${mf.mat} ${mat?.name ?? '（不在冻结材料表）'}`;
    matRgb = mat?.rgb ?? null;
    coverageText = `rect [${mf.rect.join(', ')}] @plane=${mf.plane} · ${mf.units} 单位露面`;
    const rect = rectOfMappingFace(mf);
    if (pickPoint) {
      const hit = resolveSourceCell(rect, pickPoint);
      sourceCell = hit.cell;
      outward = hit.outwardNeighbor;
    } else if (mf.cell) {
      sourceCell = mf.cell;
      const n2 = normalOf(mf.axis, mf.sign);
      outward = [mf.cell[0] + n2[0], mf.cell[1] + n2[1], mf.cell[2] + n2[2]];
    }
  }

  return (
    <div className="face-detail">
      <div className="face-detail-head">
        面 <b>#{faceIndex}</b> / {verification.obj.faces.length}
        {mapping ? ` · ${mapping.mode === 'merged' ? '合并矩形' : '单位露面'}` : ' · 仅 OBJ（映射不可用）'}
        {of.usemtl ? ` · OBJ ${of.usemtl}` : ''} · 第 {of.line} 行
      </div>
      <div className="stat-grid">
        <MiniStat label="外法向" value={normalText} />
        <div className="stat-item">
          <div className="stat-label">材料（冻结表独立编号）</div>
          <div className="stat-value small">
            {matRgb && <span className="mat-swatch" style={{ background: rgbToCss(matRgb) }} />}
            {matText}
          </div>
        </div>
        <MiniStat label="覆盖" value={coverageText} small />
        <MiniStat
          label={pickPoint ? '点选位置还原源格' : '源格'}
          value={sourceCell ? `(${sourceCell.join(', ')})` : '点击预览面逐点还原'}
        />
        <MiniStat label="外侧空格（非来源）" value={outward ? `(${outward.join(', ')})` : '—'} />
      </div>
      {mf && mf.units > 1 && !pickPoint && (
        <div className="muted">该合并面覆盖 {mf.units} 个单位露面；点击预览面上的具体位置可按覆盖逐点还原源格（边界按 floor 固定次序取格）。</div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// WebGL preview of the re-read file bytes
// ---------------------------------------------------------------------------

function cross3(a: Coord3, b: Coord3): Coord3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function buildPreviewGeometry(
  verification: DeliveryVerification,
  selectedFace: number | null,
): SurfaceGeometry {
  const obj = verification.obj;
  const mapping = verification.mapping;
  const matColor = new Map<number, [number, number, number]>();
  if (mapping) for (const m of mapping.materials) matColor.set(m.id, m.rgb);

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  obj.faces.forEach((f, i) => {
    const pts = f.verts.map((vi) => obj.positions[vi] ?? ([0, 0, 0] as Coord3));
    const e1: Coord3 = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]];
    const e2: Coord3 = [pts[2][0] - pts[0][0], pts[2][1] - pts[0][1], pts[2][2] - pts[0][2]];
    const c = cross3(e1, e2);
    const len = Math.hypot(c[0], c[1], c[2]) || 1;
    const n: Coord3 = [c[0] / len, c[1] / len, c[2] / len];
    let rgb: [number, number, number] = [150, 156, 168];
    const mf = mapping?.faces[i];
    if (mf) {
      const hit = matColor.get(mf.mat);
      if (hit) rgb = hit;
    }
    if (selectedFace === i + 1) rgb = [255, 196, 40];
    const base = positions.length / 3;
    for (const p of pts) {
      positions.push(p[0], p[1], p[2]);
      normals.push(n[0], n[1], n[2]);
      colors.push(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    indices: new Uint32Array(indices),
    faceCount: obj.faces.length,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    buildMs: 0,
  };
}

/** Möller–Trumbore; returns ray parameter t or null. */
function rayTriangle(origin: Coord3, dir: Coord3, a: Coord3, b: Coord3, c: Coord3): number | null {
  const e1: Coord3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2: Coord3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const p = cross3(dir, e2);
  const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const t: Coord3 = [origin[0] - a[0], origin[1] - a[1], origin[2] - a[2]];
  const u = (t[0] * p[0] + t[1] * p[1] + t[2] * p[2]) * inv;
  if (u < -1e-9 || u > 1 + 1e-9) return null;
  const q = cross3(t, e1);
  const v = (dir[0] * q[0] + dir[1] * q[1] + dir[2] * q[2]) * inv;
  if (v < -1e-9 || u + v > 1 + 1e-9) return null;
  const tt = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv;
  return tt > 1e-9 ? tt : null;
}

function MeshPreview({
  verification,
  selectedFace,
  domainSize,
  onPick,
}: {
  verification: DeliveryVerification;
  selectedFace: number | null;
  domainSize: number;
  onPick: (faceIndex: number | null, point: Coord3 | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<VoxelRenderer | null>(null);
  const camRef = useRef<OrbitCamera>(createDefaultCamera(domainSize));
  const [glError, setGlError] = useState<string | null>(null);
  const downPosRef = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  // Renderer + render loop (mounted once).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: VoxelRenderer;
    try {
      renderer = new VoxelRenderer(canvas);
    } catch (e) {
      setGlError((e as Error).message);
      return;
    }
    rendererRef.current = renderer;
    let raf = 0;
    const loop = (): void => {
      renderer.render(camRef.current);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const cam = camRef.current;
      cam.distance *= Math.exp(e.deltaY * 0.0012);
      clampCamera(cam, 128);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('wheel', onWheel);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  // Reset the camera for each newly checked pair.
  useEffect(() => {
    camRef.current = createDefaultCamera(domainSize);
  }, [verification, domainSize]);

  // Rebuild the displayed geometry FROM THE PARSED FILE BYTES whenever the
  // verification result or the highlight changes.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setGeometry(buildPreviewGeometry(verification, selectedFace));
  }, [verification, selectedFace]);

  const eventRay = (clientX: number, clientY: number): Ray | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return rayFromScreen(camRef.current, rect.width / Math.max(1, rect.height), rect, clientX, clientY);
  };

  const pickFace = (clientX: number, clientY: number): void => {
    const ray = eventRay(clientX, clientY);
    if (!ray) return;
    const obj = verification.obj;
    let bestT = Infinity;
    let bestFace: number | null = null;
    for (let i = 0; i < obj.faces.length; i++) {
      const f = obj.faces[i];
      const p0 = obj.positions[f.verts[0]] ?? ([0, 0, 0] as Coord3);
      const p1 = obj.positions[f.verts[1]] ?? ([0, 0, 0] as Coord3);
      const p2 = obj.positions[f.verts[2]] ?? ([0, 0, 0] as Coord3);
      const p3 = obj.positions[f.verts[3]] ?? ([0, 0, 0] as Coord3);
      const t1 = rayTriangle(ray.origin, ray.dir, p0, p1, p2);
      const t2 = rayTriangle(ray.origin, ray.dir, p0, p2, p3);
      const t = t1 !== null && t2 !== null ? Math.min(t1, t2) : (t1 ?? t2);
      if (t !== null && t < bestT) {
        bestT = t;
        bestFace = i + 1;
      }
    }
    if (bestFace === null) {
      onPick(null, null);
      return;
    }
    const point: Coord3 = [
      ray.origin[0] + ray.dir[0] * bestT,
      ray.origin[1] + ray.dir[1] * bestT,
      ray.origin[2] + ray.dir[2] * bestT,
    ];
    onPick(bestFace, point);
  };

  return (
    <div className="preview-wrap">
      <canvas
        ref={canvasRef}
        className="preview-canvas"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          downPosRef.current = { x: e.clientX, y: e.clientY };
          dragRef.current = { x: e.clientX, y: e.clientY };
          try {
            canvasRef.current?.setPointerCapture(e.pointerId);
          } catch {
            /* best effort */
          }
        }}
        onPointerMove={(e) => {
          const drag = dragRef.current;
          if (!drag) return;
          const dx = e.clientX - drag.x;
          const dy = e.clientY - drag.y;
          drag.x = e.clientX;
          drag.y = e.clientY;
          const cam = camRef.current;
          cam.yaw -= dx * 0.006;
          cam.pitch -= dy * 0.006;
          clampCamera(cam, 128);
        }}
        onPointerUp={(e) => {
          const down = downPosRef.current;
          dragRef.current = null;
          downPosRef.current = null;
          if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
            pickFace(e.clientX, e.clientY);
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
      />
      {glError && <div className="viewport-error"><strong>预览 WebGL 失败</strong><span>{glError}</span></div>}
    </div>
  );
}
