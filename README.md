# 体素隧道工坊 · Voxel Tunnel Studio

一个**纯浏览器运行**的积木体素造型应用：React 承载操作界面，TypeScript 实现体积数据与编辑算法，原生 WebGL 绘制三维外露面，Canvas 绘制逐层真实剖面，工程存入浏览器 IndexedDB，可导出/导入带完整语义的 JSON。不依赖任何外部建模服务或后端。

作者可以在 32 / 64 / 128 边长的整数格工作域里旋转视角、点面增删单格、拖框填充、挖盒、使用球形笔刷、选材换色、连续撤销重做，并通过 X/Y/Z 逐层截面检查内部（贯通孔、封闭腔、不同色接面都真实可见）。

本批次新增**体素表面网格交付**：把当前体积的实体几何边界导出为 **OBJ 文本 + 独立映射 JSON** 配套文件（每面可回溯到源体素格），并附带一个**只读导入预览器**——重读真实文件重新解析核验，点选交付面可还原源格与外法向，方便把道具交给只读取多边面模型的软件后仍能从某一露面回到源体素。

---

## 1. 快速开始

环境要求：Node.js 22（本仓库在 Node `v22.14.0` 验证）、npm 10。

```bash
# 安装依赖（如网络受限可使用镜像）
npm install --registry=https://registry.npmmirror.com

# 本地开发（Vite dev server，默认 http://localhost:5173）
npm run dev

# 生产构建（先 tsc 严格类型检查，再 vite build，产物在 dist/）
npm run build

# 以生产产物启动静态服务（http://localhost:8080）
npm run preview
```

> 本工作区的 npm 默认缓存目录有权限问题时，可加 `--cache /tmp/npm-cache`。

### 一键 Docker / Compose

仓库附带 `Dockerfile`（多阶段：`node:22-alpine` 构建 + 运行 `vite preview`）与 `docker-compose.yml`：

```bash
docker compose up --build
# 浏览器打开 http://localhost:8080
```

或直接：

```bash
docker build -t voxel-tunnel-studio .
docker run --rm -p 8080:8080 voxel-tunnel-studio
```

容器内应用是纯静态前端，工程数据保存在**使用者浏览器的 IndexedDB** 中，容器不需要数据库或卷。

### 测试账号

本应用是**无登录、无后端的本地前端**，没有测试账号，也不需要任何账号/密钥：打开页面即用，内置「隧道示范 · 128」工程；所有工程数据只存在当前浏览器的 IndexedDB 与用户主动导出的 JSON 文件中。

---

## 2. 功能与操作

| 能力 | 说明 |
| --- | --- |
| 工作域 | 边长 S ∈ {32, 64, 128}；整数格坐标 `x,y,z ∈ [-S/2, S/2)`（半开）；格 `(x,y,z)` 表示单位立方体 `[x,x+1)×[y,y+1)×[z,z+1)`，格心为 `(x+0.5,y+0.5,z+0.5)` |
| 视角 | 「旋转视角」工具左键拖动；任何工具下**右键拖动 / Shift+左键 / 中键**旋转；滚轮缩放；相机为轨道球模型，射线由相机逆投影构造 |
| 点面增删 | 相机射线经 DDA 找到**第一个实体格的进入面**：删除命中格；增格写入该面的**外邻格**。射线同刻跨多面（棱/角）时按 **X > Y > Z** 优先级确定显示面，且所有共时轴一起步进以进入真实角后格 |
| 起点在实体中 | 射线原点位于实体内时返回 `originInside`，界面提示「先离开实体」，不会用负距离命中背后的格 |
| 越界保护 | 外邻格/笔刷候选超出工作域一律不写入并计入 `outOfDomain`；射线从远处穿过域外空格仍能正确进入域内 |
| 拖框填充 / 挖盒 | 在实体格上按下并拖到目标格，按**半开整数范围** `[lo, hi)` 写入（端点格含、远界不含）；松开为一笔原子编辑；框预览实时显示真实整数范围 |
| 球形笔刷 | 格心到给定中心距离 `≤ radius` 的格纳入（`r²` 判定，含 `1e-12` 容差），与屏幕像素无关；拖动的多个 dab 合并为一次撤销 |
| 材料 | 12 种默认不透明 RGB 材料（id 1..12，id 0 为空），可新增自定义颜色材料；「材料涂色」对已有格换色 |
| 原子历史 | 每次点击/整次拖划/每个基准阶段 = 一条 HistoryEntry，保存逐格 `{key, from, to}` diff、增/删/变色计数与编辑前后选中坐标；撤销恢复全部材料与选中坐标，重做沿同一版本前进；撤销后新编辑清空重做分支 |
| 截面 | 右侧面板 X/Y/Z 三个轴、整数层滑块（含 ± 按钮），Canvas 以 S×S 真实材料栅格放大绘制（最近邻），悬停显示坐标与材料，点击定位选中坐标；**切面只是观察，绝不修改源体积** |
| 3D 切面指示 | 可开关在 WebGL 视图中显示当前剖面层的半透明平面与边框 |
| 持久化 | 编辑后 450ms 防抖自动保存到 IndexedDB（`voxel-tunnel-studio-db` / `projects` store），页面隐藏时立即 flush；顶栏可手动保存、打开工程库（打开/删除）、导出 JSON、导入 JSON |
| 严格导入 | 导入时全量校验：format/version、S∈{32,64,128} 与坐标原点、材料表（id 唯一、RGB 合法）、八叉树结构（根覆盖全域、内部节点恰 8 子、单位格不可再分）、叶子材料必须在材料表中、**逐格 FNV-1a 校验和**；任一失败抛出带路径的错误且当前工程不被替换（不半导入） |
| 性能基准 | 顶栏「示例 / 基准 → 128 性能基准」：新建 S=128 工程，依次执行 空域→64³ 实心盒→24³ 中心封闭腔→12 次反复补删 `(0,0,0)`→穿过 +X 域边界的 8-dab 球笔拖划→穿过盒面 x=−32 的球笔，并测量真实节点/拆并/笔刷访问/几何构建/截面/射线探测代价，弹窗给出完整报告并可复制；每个阶段都是可撤销历史步骤 |
| 网格交付（导出） | 顶栏「网格交付」：**直接读取基础材料体积**（八叉树，无平滑、无支撑扩展）提取实体↔空（含域外）外露面，两个非空格之间绝不生成面。两种模式：**单位露面**（每格露面一个四边形）与**矩形合并**（同平面、同方向、同材料的连续露面贪心合为矩形，绝不跨孔洞或材料界）。顶点为整数格角坐标、面环朝外（外法向）、材料保持工程独立编号（`usemtl mat_<id>`） |
| 逐面来源映射 | 配套映射 JSON 对 OBJ 每个面记录矩形覆盖 `[u0,v0,u1,v1]`、所在平面、法向轴与材料；点选合并面任意位置按实际覆盖还原**源格 + 外法向**（恰在格界按 floor 固定次序取格，即归入坐标较大一侧），外侧空格永不被指为来源 |
| 交付核验（导入检查页） | 只读预览器**重读真实文件**（绝不用内存中的原网格代替导入结果）：OBJ 顶点/面索引合法、无零面积面、绕序朝外、OBJ↔映射几何逐面一致、映射源格不越界、材料在冻结表内、**按单位露面展开恰覆盖一次**（含方向与材质，不只核总面积）；源校验和一致时与当前体积逐单位面比对，漏面/多面定位到格 |
| 性质如实声明 | 交付为实体几何边界；连通组件数、非流形边（>2 面共边，仅棱/角相触格体产生）、边界边、共面分段缝（合并矩形间的几何共线分段）全部计数单列；**不焊接为另一实体、不声明可直接 3D 打印** |
| 冻结与历史稿 | 导出即冻结体积与材料表（含 revision 与逐格校验和）；导出后的改色/挖孔只影响下一稿，已导入网格在源变更后自动标「历史稿」（活体比对跳过）；取消（关闭窗口）或自检失败时**不写出任何文件**，不会留下看似完整的半份配套 |
| 空造型 | 空体积导出合法的零面 OBJ + 空映射，核验照常通过 |

快捷键：`V` 视角，`1..7` 对应七个编辑工具；`Ctrl/Cmd+Z` 撤销，`Ctrl/Cmd+Shift+Z` 或 `Ctrl+Y` 重做。

---

## 3. 架构与选定结构

```
src/
  core/                    与 DOM/框架无关的纯 TypeScript 体积内核（可被 Node 测试直接执行）
    types.ts               领域类型（坐标、材料、PickResult、Diff、HistoryEntry、ProjectDoc）
    coords.ts              坐标语义、半开框、key/coord 互转、FNV-1a
    octree.ts              均匀叶可合并八叉树 OctreeVolume + DenseVolume 对照实现 + 严格反序列化
    ops.ts                 applyBox / applySphere / applySingleCell / mergeDiffs / applyDiff（VoxelStore 接口）
    raycast.ts             角/棱共时 Tie 优先 X>Y>Z 的 DDA 射线拾取、域 slab 裁剪、原点内嵌检测
    geometry.ts            纯表面提取：仅 实体↔空（含域外） 外露面，索引网格 + 绕序校验
    section.ts             纯截面栅格（RGBA + materialIds + 像素↔坐标映射）
    history.ts            原子撤销/重做与选中快照
    controller.ts          React 无关的工程控制器（版本令牌 volumeVersion、订阅、保存状态）
    project.ts             ProjectDoc 工厂与 parseAndBuild 全量校验
    samples.ts             隧道示范场景
    benchmark.ts           128 场景阶段定义、逐阶段度量、文本报告
    camera.ts              列主序 mat4（perspective/lookAt/invert）、轨道相机、屏幕射线
    surfacemesh.ts         交付网格核心：单位露面提取（真实访问计数）、贪心矩形合并、
                           rectCorners 单一几何源、点选位置→源格还原（floor 固定次序）、
                           共线分段感知的拓扑性质统计（非流形边/组件/共面缝）
    meshdelivery.ts        OBJ 文本生成/严格解析、独立映射 JSON 生成/严格校验、
                           配套核验（索引/零面积/反向面/几何一致/越界/单位面恰一次/活体比对）、
                           导出前自检（失败则不产出任何文件）
    deliveryscenario.ts    交付对照场景：16³ 盒→棋盘面→贯通孔→棱触盒，逐阶段记录
                           实际面片/映射规模/构建访问/导出字节
  storage/idb.ts            IndexedDB 封装、JSON 导入读取、导出下载（含通用文本下载）
  webgl/
    renderer.ts            原生 WebGL2（WebGL1+uint 索引回退）渲染器：实体光照网格 + 平面叠加通道
    overlayGeometry.ts     悬停格/进入面/补格目标/框选/球笔/切面的纯叠加几何
  ui/                      React 组件
    App.tsx                布局、状态、自动保存、快捷键、工程/示例/基准编排、模态
    Toolbar.tsx            工具组 + 半径 + 材料表/自定义材料
    Viewport.tsx           Canvas + WebGL 生命周期 + 指针交互状态机（点击/拖框/球笔/涂色/轨道/缩放）
    SectionPanel.tsx       守卫式异步截面（job id + 版本令牌，旧切片不得盖新造型）
    Panels.tsx             历史面板、结构/代价面板
    Overlays.tsx           Toast、工程库、基准报告、帮助模态
    MeshDelivery.tsx       网格交付中心：导出页（模式/实时统计/性质/原子双文件下载/场景演示）
                           + 导入检查页（重读文件、WebGL 预览、点面查源格、问题定位、历史稿徽标）
  main.tsx / styles.css
tests/
  core.test.ts             27 项：坐标负侧/边界、八叉树拆并、半开框、球距、全部射线边角情形、
                           异色接面无墙、贯通孔/封闭腔面数、截面映射、整盒撤销与选中恢复、
                           JSON 逐格往返、各类非法导入拒绝、隧道样例
  scenario.test.ts         3 项：128 全流程 vs 稠密 Uint8Array 逐格比对（2,097,152 格）+
                           面数/计数/射线断言、整盒撤销回到空树 checksum、刷新式 JSON 重开
  mesh.test.ts             36 项：1536 单位面/6 合并矩形、稠密暴力交叉核对、棋盘面 256 矩形、
                           贯通孔 1760、棱触盒 2144 与非流形边 8、角触组件分裂、空造型合法、
                           反向面/漏面/映射越界定位、点选还原含边界规则、冻结与历史稿、
                           刷新重开往返、交付场景逐阶段字节对照
scripts/
  browser-smoke.mjs        Playwright 真实浏览器 E2E（可选，见下）
  delivery-scenario.ts     交付场景报告生成（npm run scenario:delivery）
verification/              实际验证产物：基准报告、交付场景报告文本与浏览器截图
```

**为什么选八叉树**：工作域最大 128³（稠密槽位 2,097,152 字节，本应用也记录该常驻槽位数），而题目场景同时包含大片空腔/整块实心与局部逐格修整。采用「均匀叶可合并八叉树」：空域只有 1 个根叶；64³ 实心盒写入后经 `compact()` 合并为 73 个存活节点（8 个 32³ 实心叶 + 56 个空叶 + 9 个祖先内部节点）；单格修整只拆分路径并在事后按 8 子同质合并。代码中**真实维护并在 UI/报告中记录**：存活节点/叶/内部节点数、占用格（按叶体积求和）、累计 `splitCount`/`mergeCount`、每笔 `visited/changed/outOfDomain`、每次拾取 DDA `probes`、几何构建毫秒与面数、截面构建毫秒。

**表面规则**：遍历非空均匀叶，把每个叶面 Tessellate 到单位补丁，仅当对应**精确单位邻格材料为 0**（或在域外）时输出四边形；两个非空材料相邻（即使颜色不同）不生成任何墙。四边形绕序与法线在 `checkWinding` 中被测试逐三角形校验。

**陈旧任务防护**：控制器每次体积变更递增 `volumeVersion`；截面构建用单调 job id + 版本令牌双重守卫，过期任务即使晚完成也不会绘制；几何在每次提交后由最新体积同步重建；自动保存始终序列化当前控制器（不持有旧快照）。

---

## 4. 工程 JSON 格式

```jsonc
{
  "format": "voxel-tunnel-project",
  "formatVersion": 1,
  "id": "uuid",
  "name": "隧道示范 · 128",
  "domain": {
    "size": 128,
    "coordinateOrigin": [-64, -64, -64],
    "coordinateConvention": "integer cell (x,y,z) is unit cube [x,x+1)...; range [-S/2,S/2)^3; cell centre (x+0.5,...)"
  },
  "materials": [ { "id": 1, "name": "石砖", "rgb": [128, 134, 148] } ],
  "volume": { "encoding": "octree-v1", "root": { "l": 0 } },
  "checksum": 1509493587,
  "revision": 18,
  "createdAt": "...",
  "updatedAt": "..."
}
```

八叉树节点：`{ "l": <materialId> }` 为均匀叶（`l:0` 是空区域），`{ "c": [8 个节点] }` 为内部节点（子节点按 `(dx<<2)|(dy<<1)|dz` 排序，覆盖父立方体的八个半区）。`checksum` 是按规范稠密 key 顺序 `((x+S/2)*S+(y+S/2))*S+(z+S/2)` 对全部 S³ 材料字节计算的 FNV-1a 32 位哈希；导入时重建八叉树并重新计算比对，因此「重读核逐格材料」而非只比截图。

---

## 5. 表面网格交付格式（OBJ + 独立映射 JSON）

**OBJ 文本**（`<工程名>.surface.obj`）：注释头携带 format 标记、工程 id、源 revision、源校验和、模式与单位露面总数；`v` 为去重后的**整数格角坐标**顶点；`vn` 固定 6 条外法向；`usemtl mat_<id>` 保持工程材料独立编号；`f v//n …` 每面恰 4 个顶点（四边形），绕序朝外。

**映射 JSON**（`<工程名>.surface.map.json`）：

```jsonc
{
  "format": "voxel-surface-mapping",
  "formatVersion": 1,
  "exportId": "uuid",
  "exportedAt": "...",
  "mode": "merged",                // 或 "unit"
  "source": {                      // 冻结的源身份
    "projectId": "...", "projectName": "...", "revision": 16,
    "domainSize": 128, "coordinateOrigin": [-64, -64, -64],
    "volumeChecksum": 1509493587, "occupiedCells": 248596
  },
  "materials": [ { "id": 1, "name": "石砖", "rgb": [128, 134, 148] } ],  // 冻结材料表
  "stats": { "unitFaceCount": 28354, "faceCount": 104, "vertexCount": 139,
             "probes": 123960, "candidateCells": 123960,
             "buildMs": 82.3, "mergeMs": 199.2, "objBytes": 5149, "mappingBytes": 24481 },
  "properties": {                  // 如实声明，不焊接、不声明可打印
    "boundaryKind": "solid-geometry-boundary",
    "components": 3, "edgeTotal": 237, "boundaryEdges": 0,
    "nonManifoldEdges": 0, "coplanarSeamEdges": 36,
    "declarations": ["本交付是实体几何边界面……", "…"]
  },
  "faces": [                       // 与 OBJ 面一一对应（f 从 1 连续编号）
    { "f": 1, "mat": 1, "axis": 0, "sign": 1, "plane": -12,
      "rect": [-12, -12, 12, 12], "units": 576 }
    // unit 模式（或 1×1 矩形）另带 "cell": [x, y, z] 便于阅读；rect 始终是权威覆盖
  ]
}
```

- **矩形参数化**：`axis` 为法向轴，`plane` 为该轴上的整数格平面坐标；`rect=[u0,v0,u1,v1)` 是另两轴的半开整数范围（X 面 u=y,v=z；Y 面 u=x,v=z；Z 面 u=x,v=y）。面 `(axis,sign,plane,iu,iv)` 的源格：`sign>0` 时该轴坐标 `plane-1`，否则 `plane`。
- **点选还原**：面上点按 `floor` 取单位格（恰在格界归入坐标较大一侧，矩形远界钳回界内）→ 源格恒为平面内侧实体格；外侧空格只作展示，永不被指为来源。
- **核验规则**：OBJ 面 i 的 4 顶点必须与映射面 i 由 rect 推导的角点逐一相等（顺序敏感）；映射展开的单位露面集合不得重复、总数须等于 `stats.unitFaceCount`；源校验和与当前体积一致时，还须与活体体积逐单位面比对（漏面/多面定位到格）。
- **原子性**：OBJ 与映射在内存中构建并自检通过后才会同时触发两个下载；取消或自检失败不产出任何文件。

---

## 6. 验证方式与实际执行结果

以下均为本任务在当前容器内**实际执行**的验证（2026-12-03）：

1. **类型与构建**
   - `/opt/node-22/bin/npx tsc --noEmit`：0 错误（strict + noUnusedLocals）。
   - `npm run build`（tsc + vite build）：成功，55 模块；产物 `dist/assets/index-*.js` ≈ 248.5 KB（gzip 87 KB）、CSS ≈ 20.1 KB。
   - `npm run preview` 后 `curl http://127.0.0.1:8080/` 返回 200。

2. **核心自动化测试**：`npm test`（Vitest，Node 环境）——**3 个测试文件、66 个用例全部通过**（既有 30 项 + 网格交付 36 项）。
   - 既有覆盖：负侧取格、射线恰过格边角、贯通孔面数公式、封闭腔 `6·64²+6·24²=28032` 面、不同色接面无共享墙、整盒撤销、刷新式 JSON 重开；`tests/scenario.test.ts` 在 128 域与稠密 `Uint8Array` 参考体逐格比对全部 2,097,152 格。
   - 新增 `tests/mesh.test.ts` 覆盖本题点名情形：
     - 16³ 同色实心盒 **1536 单位露面 / 矩形合并 6 面**，并与稠密暴力提取逐键相等；
     - 一面改棋盘材料后单位面仍 1536，+X 平面合并为 **256 个 1×1 矩形**（材料界不可跨），全盒 325 矩形；
     - 挖 4×4 贯通孔后 **1760 单位面**；再接仅棱线相触的 8³ 盒后 **2144 单位面、非流形边 8、连通组件 1**（角触盒则组件分裂为 2）；
     - 合并矩形按单位露面展开**恰覆盖一次**且逐格材质与活体一致（4 个阶段均核）；
     - 点选合并面还原源格：内部点、格界点（floor 固定次序）、远界钳回、外侧空格永不为来源；
     - 空造型导出合法空 OBJ + 空映射并核验通过；
     - 篡改检测：OBJ 反向面定位到面号、双文件一致删面后由活体比对把**漏面定位到格**、映射越界定位到格、索引越界/零面积/绕序反向（仅 OBJ 即可检出）、材料编号不符、映射结构错误带路径；
     - 导出冻结材料表与源校验和；导出后改色/挖孔 → 旧配套仍内部一致、活体比对跳过、徽标「历史稿」、异工程「另一工程」；刷新重开仅凭两份文件文本即可完整复核。

3. **交付场景对照报告**：`npm run scenario:delivery`（等价 `npx vite-node scripts/delivery-scenario.ts --write`）生成 `verification/delivery-scenario.txt`，逐阶段记录**实际面片、映射规模、构建访问、导出字节**：

   | 阶段 | 单位露面 | 合并矩形 | OBJ 字节 u/m | 映射字节 u/m | 性质 |
   | --- | --- | --- | --- | --- | --- |
   | 16³ 同色实心盒 | 1536 | 6 | 62,758 / 647 | 377,196 / 4,040 | 组件 1 · 非流形边 0 |
   | +X 面棋盘化 | 1536 | 325 | 65,298 / 13,100 | 377,199 / 81,063 | 组件 1 · 共面缝 604 |
   | 挖 4×4 贯通孔 | 1760 | 335 | 74,977 / 13,542 | 431,898 / 82,858 | 组件 1 |
   | 接棱触 8³ 盒 | 2144 | 341 | 91,908 / 13,872 | 526,654 / 83,976 | **非流形边 8** · 组件 1 |

   （字节数为确定性的固定标识导出实测值；合并模式不改变几何边界，只改变分段。）

4. **真实浏览器 E2E**：`node scripts/browser-smoke.mjs`（Playwright + Chromium headless shell 159，SwiftShader WebGL2，1440×900，访问 `http://127.0.0.1:8080`）——**33/33 检查通过，0 个 pageerror / 0 条应用控制台错误**。
   - 既有链路：WebGL2 激活、画布中心真实点击增格、撤销/重做、剖面栅格 30,684 材料像素、IndexedDB 持久化、整页 reload 后占用格 360,486 = 样例+1、应用内 128 基准报告（面数 24,576、checksum 1509493587 与 Node 一致）、工程库列出 2 个工程。
   - 新增交付链路：导出页实时统计与拓扑性质展示、单位/合并模式切换、场景演示报告（1536/6、非流形边 8）；**真实下载**配套 `.surface.obj` + `.surface.map.json` 两文件；导入检查页**重读这两个真实文件**：配套核验通过（28,354 单位露面恰覆盖一次）、徽标「当前稿」、活体比对逐单位面一致；点击预览画布命中面 #87（合并矩形覆盖 4096 单位面）并还原源格 `(28,19,31)`；主视图改一格后重新导入同一对文件 → 徽标翻转「历史稿」且配套仍内部一致。
   - 截图见 `verification/01-initial-tunnel.png` … `verification/09-delivery-historical.png`（截图环境以本地解压方式补齐了 Chromium 运行库与文泉驿中文字体；普通桌面浏览器无需这些步骤）。
   - 复现方式：`npm run build && npm run preview`，另装 Playwright 浏览器后 `npm run smoke`（脚本优先用项目内 playwright，找不到时回退 `/tmp/pwtest`，并自动发现 `~/.cache/ms-playwright` 下的 headless shell / chrome）。

5. **Docker**：本验证容器内没有 Docker CLI/守护进程，因此**未实际构建镜像**；`Dockerfile`/`docker-compose.yml` 已按多阶段 + 镜像源参数编写，构建所需的 `npm ci`、`tsc && vite build` 与 `vite preview` 均已在本机等价执行通过。

---

## 7. 目录与开发备注

- 所有体积算法为纯 TS、不依赖 React/DOM，可在 Node 下用 Vitest 直接验证；WebGL 层只负责上传 `geometry.ts` 的纯数据。
- 无后端、无外部模型服务、无运行时网络依赖（依赖仅 react/react-dom 与构建/测试工具链）。
- 若在受限网络安装 Playwright 浏览器：`PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright npx playwright install chromium`（本环境中完整 Chromium 可下载；headless-shell 需用官方 `https://cdn.playwright.dev/builds/...`）。
