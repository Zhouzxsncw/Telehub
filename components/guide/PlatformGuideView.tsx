"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { artifactsApi } from "@/lib/api/artifacts";
import { devContainersApi } from "@/lib/api/devContainers";

import { sandboxGuide } from "@/lib/sim/sandboxGuide";

type SpecId = "local-service" | "local-policy" | "local-scene" | "cloud-policy" | "cloud-scene";

interface AdapterSpec {
  id: SpecId;
  shortTitle: string;
  targetPage: string;
  targetHref: string;
  uploadFormat: string;
  weightSupport: string;
  filename: string;
  aiDoc: string;
}

const ADAPTER_SPECS: AdapterSpec[] = [
  {
    id: "local-service",
    shortTitle: "本地服务 · 通用接口",
    targetPage: "本地沙盒 (/m/sandbox)",
    targetHref: "/m/sandbox",
    uploadFormat: "WebSocket + HTTP · v1",
    weightSupport: "本地运行 WBC、VLA 及自定义策略",
    filename: "telehub_sandbox_v1.md",
    aiDoc: sandboxGuide,
  },
  {
    id: "local-policy",
    shortTitle: "① 浏览器离线 · WBC 策略包",
    targetPage: "本地沙盒 (/m/sandbox)",
    targetHref: "/m/sandbox",
    uploadFormat: ".onnx 或 .zip / .tar.gz（≤ 50 MiB）",
    weightSupport: "仅 .onnx",
    filename: "telehub_local_wbc_adapter_prompt.md",
    aiDoc: `# 任务：将我的底层 WBC 策略适配并打包为 TeleHub 本地 WASM 沙盒可用包

请检查我当前项目的模型权重与训练配置文件，严格按照以下 TeleHub v2.1 契约完成转换与打包：

## 1. 目标产出（二选一）
- 推荐：\`my_local_wbc.tar.gz\`（或 \`.zip\`），总大小 **≤ 50 MiB**，根目录包含：
  - \`policy.onnx\`（必须，opset 17，单精度 float32，输入 \`obs\`、输出 \`actions\`）
  - \`deploy.yaml\`（必须，声明关节顺序与 PD 参数）
- 若仅传单个 \`.onnx\` 文件，则其关节顺序必须严格匹配 Unitree G1 29 轴硬件序，无法自动重映射。

## 2. 若源权重是 PyTorch \`.pt\` / \`.pth\`，请先导出 \`.onnx\`
\`\`\`python
import torch
policy = torch.jit.load("wbc.pt", map_location="cpu").eval()  # 或 nn.Module.load_state_dict(...)
dummy_obs = torch.zeros(1, OBS_DIM, dtype=torch.float32)      # 替换 OBS_DIM 为实际观测维度
torch.onnx.export(
    policy, dummy_obs, "policy.onnx",
    opset_version=17, input_names=["obs"], output_names=["actions"],
    dynamic_axes={"obs": {0: "batch"}, "actions": {0: "batch"}},
)
\`\`\`
> 提示：如果该 \`.pt\` 策略依赖复杂 PyTorch 算子不便转 ONNX，请改用「云端策略包 (BYOC)」直接上传 \`.pt\` 在云端 GPU 运行。

## 3. 生成 \`deploy.yaml\`（以下两套 Schema 任选其一，平台自动识别）

### Schema A（v2.1 精简格式 · 推荐，自动按关节名双向重映射）
\`\`\`yaml
robot_type: g1-full          # 可选: g1-full | g1-body | go2 | h1
policy_file: policy.onnx
control_dt: 0.02             # 控制周期 (s)，50Hz 填 0.02
action_scale: 0.25           # 标量或与 joint_names 等长的数组
history_length: 1            # 单帧填 1；5 帧历史填 5

# 严格按策略训练时的输入/输出关节顺序填写 MuJoCo 关节名（平台自动对齐重排）
joint_names: [left_hip_pitch_joint, left_hip_roll_joint, ...]
default_angles: [-0.1, 0.0, ...]   # 与 joint_names 等长 (rad)
kps: [100.0, 100.0, ...]           # 与 joint_names 等长
kds: [2.0, 2.0, ...]               # 与 joint_names 等长

# 按策略训练时的观测拼接顺序与缩放系数填写
obs_order:
  - { name: base_ang_vel,      scale: 0.25 }
  - { name: projected_gravity, scale: 1.0 }
  - { name: velocity_commands, scale: [2.0, 2.0, 0.25] }
  - { name: joint_pos_rel,     scale: 1.0 }
  - { name: joint_vel_rel,     scale: 0.05 }
  - { name: last_action,       scale: 1.0 }
\`\`\`

### Schema B（Unitree RL Lab 原生格式，直接兼容）
保留原有 \`joint_ids_map\`、\`default_joint_pos\`、\`stiffness\`、\`damping\`、\`step_dt\`、\`actions.JointPositionAction.scale/offset\`、\`observations.*.history_length\` 即可（注意勿在顶层加 \`joint_names\`）。

## 4. 校验与打包命令
1. 确认 \`policy.onnx\` 输入维度 == \`sum(obs_order) * history_length\`，输出维度 == \`len(joint_names)\`。
2. 打包：\`tar -czvf my_local_wbc.tar.gz policy.onnx deploy.yaml\`
3. 上传路径：网页左侧「本地沙盒」→「+ 上传 .onnx / .tar.gz」。`,
  },
  {
    id: "local-scene",
    shortTitle: "② 浏览器离线 · 场景 / 机器人包",
    targetPage: "本地沙盒 / 本地资产库",
    targetHref: "/m/sandbox",
    uploadFormat: ".zip / .mjz / .tar.gz / .tgz / .xml（≤ 50 MiB）",
    weightSupport: "MuJoCo MJCF (.xml) + STL / OBJ / PNG",
    filename: "telehub_local_scene_adapter_prompt.md",
    aiDoc: `# 任务：将我的 MuJoCo 场景或机器人模型打包为 TeleHub 本地 WASM 可用包

请检查并修复我当前项目中的 MJCF XML 与网格/纹理引用，严格满足以下 TeleHub v2.1 契约后打包：

## 1. 目标产出
- \`my_local_scene.tar.gz\`（或 \`.zip\` / \`.mjz\`），压缩包 **≤ 50 MiB**，解压总大小 **≤ 128 MiB**，文件数 **≤ 2048**。
- 目录示例：
\`\`\`text
my_local_scene.tar.gz
├── scene.xml           # 入口 XML
├── assets/             # .stl / .obj 网格
└── textures/           # .png 纹理
\`\`\`

## 2. 两类场景规则（请根据我的资产类型处理）
- **情况 A：纯环境场景（推荐，想用平台标准 G1 跑进去）**
  - XML 内**不要包含**机器人本体及 \`<actuator>\`；
  - 在 \`<worldbody>\` 中添加 \`<site name="robot_spawn" pos="0.0 0.0 0.80" size="0.02"/>\` 指定 G1 出生点；
  - 加载时平台会自动挂载标准 Unitree G1 29-DoF 并启用内置 50Hz ONNX 行走策略。
- **情况 B：完整自定义机器人本体**
  - XML 内包含机器人完整关节与 \`<actuator>\`，平台会加载做 3D/物理仿真预览，并自动禁用内置 G1 WBC。

## 3. 强约束校验（违反会被浏览器直接拦截）
1. **严禁绝对路径**：检查所有 \`<mesh file="...">\`、\`<texture file="...">\`、\`<include file="...">\` 及 \`meshdir\`/\`texturedir\`，绝不能出现 \`/home/...\`、\`/Users/...\`、\`C:\\...\`。
2. **严禁跨目录穿越**：绝不能出现 \`../\`。
3. **资源完整性**：确认 XML 引用的每一个 STL/OBJ/PNG 文件都在压缩包内存在且大小写一致。

## 4. 打包与上传
1. 打包：\`tar -czvf my_local_scene.tar.gz scene.xml assets/ textures/\`
2. 上传路径：网页左侧「资产与策略 → 本地 WASM 资产库」或「本地沙盒」内直接加载。`,
  },
  {
    id: "cloud-policy",
    shortTitle: "③ 云端开发容器（dev_live 推荐）/ BYOC 策略",
    targetPage: "资产与策略 → 云端开发容器 (/m/assets)",
    targetHref: "/m/assets",
    uploadFormat: "容器内 telehub check / sim / real（或小包 .tar.gz）",
    weightSupport: "20 GB+ VLA 双模型 (.safetensors / .pt / .onnx / .engine)",
    filename: "telehub_cloud_policy_adapter_prompt.md",
    aiDoc: `# 任务：将我的 VLA / 自定义 WBC 代码适配到 TeleHub 云端开发容器（dev_live 直连模式）

> 适用于 20 GB+ VLA 模型（如 3pkg Pick + Place 双模型常驻显存）或需要自建 CUDA / PyTorch 环境的项目。**无需 docker commit 冻结、无需重打包 20 GB 权重**，容器内直接 \`telehub check\` → \`telehub sim\` → \`telehub real\` 一键上仿真与真机。

## 1. 云端开发容器目录规范（持久化 200 GB \`/workspace\`）
在网页「资产与策略 → 云端开发容器」基于 \`mvp/g1-dev-base:1.0\`（默认已挂 GPU + 开放外网 \`pip install\`）创建容器并打开 IDE，按如下结构放入文件：
\`\`\`text
/workspace/
├── START_HERE.md            # 容器预置极简上手文档
├── code/                    # 你的策略适配代码（每次 check/sim/real 仅毫秒级哈希校验）
│   ├── main.py              # 实现 TongRobotVLAPolicy / TongRobotWBCPolicy
│   ├── manifest.yaml        # 声明控制模式、入口类、双 VLA 槽位与默认场景
│   └── ...                  # 你的其他项目模块
├── models/                  # 大权重目录（20 GB+，首次 check 建 .model_manifest.json 缓存，后续秒检不重读）
│   ├── pick/                # 槽位 1：抓取模型权重
│   └── place/               # 槽位 2：放置模型权重
└── scene/                   # 可选：自定义仿真场景（不放则使用平台默认场景或 --scene room_vla）
\`\`\`

## 2. \`manifest.yaml\` 模板（支持 Pick + Place 双模型同时常驻显存）
\`\`\`yaml
robot_model: g1_dex3
policy_mode: vla_with_sonic       # vla_with_sonic | custom_wbc | vla_with_custom_wbc
entrypoint: main:DualVLAPolicy    # code/main.py 中的策略类名
scene: room_vla                   # 默认云仿真场景标识
service_port: 6000                # 容器内推理服务端口（仅 B 端内网可访问）

slots:
  "1":
    name: pick
    prompt: "pick up the chocolate box"
    model_dir: /workspace/models/pick
  "2":
    name: place
    prompt: "place the chocolate box into the tray"
    model_dir: /workspace/models/place
\`\`\`

## 3. 必须实现的 Python 接口（\`tongrobot_vla_sdk\`）
### 模式 A：\`vla_with_sonic\`（上层 VLA + 平台 SONIC 保平衡，推荐）
继承 \`TongRobotVLAPolicy\`：
- \`on_init(self, config: dict) -> None\`：启动服务时一次性将模型（可同时加载 Pick + Place 两个槽位）加载到 GPU。
- \`reset(self) -> None\`：手柄切入 VLA 或复位场景时清空 Action Chunk / 历史帧缓存。
- \`step(self, obs: VLAObservation, prompt: str) -> VLAAction\`（5~30 Hz）：
  - 若使用多槽位，可通过 \`getattr(obs, "slot", 1)\` 或 \`prompt\` 路由到 Pick(1) / Place(2)；
  - 返回 \`VLAAction(motion_token=float32[64], left_hand_joints=float32[7], right_hand_joints=float32[7])\`。

### 模式 B：\`custom_wbc\`（自定义全身底层 WBC，原生支持 PyTorch \`.pt\`）
继承 \`TongRobotWBCPolicy\`，实现 \`step(self, obs, cmd_vel) -> WBCAction(q_des[29], kp[29], kd[29])\`（50 Hz）。

### 严格锁定的观测坐标系（切勿弄反！）
- \`q_full: float32[29]\`、\`dq_full: float32[29]\`（Unitree G1 29 轴硬件序：左腿 0..5、右腿 6..11、腰 12..14、左臂 15..21、右臂 22..28）
- \`left_hand_q / right_hand_q: float32[7]\`（Dex3-1 序：\`thumb_0, thumb_1, thumb_2, middle_0, middle_1, index_0, index_1\`）
- \`imu_quat: float32[4]\`：**\`[w, x, y, z]\`**（标量 w 在前！IsaacGym \`xyzw\` 必须在 \`step()\` 内重排）
- \`camera_4_rgb: uint8[H, W, 3]\`（第一人称头部 RGB 图像）

## 4. 环境安装与统一三步命令（在 IDE 终端执行）
\`\`\`bash
# 0. 安装你的项目依赖（容器支持外网 pip install；建议安装到 /workspace/.venv 持久保留）
pip install torch torchvision transformers ...

# 1. 容器内自检（加载模型 + 30 步干跑 + 检查维度/NaN/延迟，上报 check-report 生成运行版本 rev_xxx）
telehub check

# 2. 启动本容器推理服务 (:6000) 并直连云仿真（免选工位，终端直接打印仿真网页链接）
telehub sim --scene room_vla

# 3. 云仿真验收通过后，生成真机选工位链接（打开网页后选择物理工位；申请真机租约时平台会实时向 B 端探测 :6000/health 核对代码/权重/环境/实例 ID 完全一致后放行）
telehub real
\`\`\`

> **真机安全红线**：云仿真通过后若修改了 \`/workspace/code\`、替换了 \`/workspace/models\`、重装了依赖或重启了推理服务，真机申请将被自动拦截（\`409 DEV_RUNTIME_MISMATCH\`），需重新运行 \`telehub check && telehub sim\` 后再上真机。

---

## 附：轻量小包 BYOC 离线上传（可选，仅适合 ≤ 500 MB 无额外 pip 依赖的策略）
可将 \`main.py + manifest.yaml + weights/\` 打包为 \`.tar.gz\` 上传至「资产与策略 → 云端策略包」，走传统的 ① 冒烟验签 (\`verified\`) → ② 云仿真 (\`sim_verified\`) → ③ 真机流程。`,
  },
  {
    id: "cloud-scene",
    shortTitle: "④ 云端仿真场景包 · BYOS",
    targetPage: "资产与策略 → 云端仿真场景 (/m/assets)",
    targetHref: "/m/assets",
    uploadFormat: ".zip / .tar.gz / .tgz",
    weightSupport: "纯环境 scene.xml + 网格/纹理（严禁含机器人本体）",
    filename: "telehub_cloud_scene_adapter_prompt.md",
    aiDoc: `# 任务：将我的任务环境打包为 TeleHub 云端仿真场景包（BYOS）

请将我当前项目的仿真环境资产整理并打包为符合 TeleHub v2.1 BYOS 契约的压缩包：

## 1. 目标产出
- \`my_cloud_scene.tar.gz\`（或 \`.zip\`），目录结构：
\`\`\`text
my_cloud_scene.tar.gz
├── scene.xml            # 纯环境 MJCF（桌椅、目标物体、地面、光照）
├── assets/              # STL / OBJ 网格
└── textures/            # PNG 纹理
\`\`\`

## 2. 必须遵守的 4 条红线
1. **严禁包含机器人本体**：删除任何机器人 XML、关节与 \`<actuator>\`。云端启动时 B 端会自动 \`<include>\` 平台锁定的标准 G1 机器人模型，确保动力学一致。
2. **建议标注出生点**：在 \`<worldbody>\` 中添加 \`<site name="robot_spawn" pos="0.0 0.0 0.80" size="0.02"/>\`。
3. **全相对路径、无软链**：禁止绝对路径（\`/home/...\`、\`C:\\...\`）、禁止 \`../\` 路径穿越、禁止符号链接（symlink）。
4. **仅作用于云仿真**：若不上传场景包，云端实验室默认使用平台标准空地场景。

## 3. 打包与上传
1. 打包：\`tar -czvf my_cloud_scene.tar.gz scene.xml assets/ textures/\`
2. 上传路径：网页左侧「资产与策略 → 云端仿真场景」→ 上传后即可在「冒烟验签」与「云端实验室 → 云端仿真」中下拉选用。`,
  },
];

const ALL_IN_ONE_DOC = ADAPTER_SPECS.map((s) => s.aiDoc).join("\n\n---\n\n");

function downloadMarkdown(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function resolveInitialSpec(tabParam: string | null): SpecId {
  if (tabParam === "local-service") return "local-service";
  if (tabParam === "local-policy" || tabParam === "local-wasm") return "local-policy";
  if (tabParam === "local-scene") return "local-scene";
  if (tabParam === "cloud-policy") return "cloud-policy";
  if (tabParam === "cloud-scene" || tabParam === "cloud-scene-dev") return "cloud-scene";
  return "local-policy";
}

export default function PlatformGuideView() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const searchParams = useSearchParams();
  const router = useRouter();
  const activeId = resolveInitialSpec(searchParams.get("tab"));
  const activeSpec = ADAPTER_SPECS.find((s) => s.id === activeId) ?? ADAPTER_SPECS[0];

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string>("");

  const handleCopy = useCallback(async (key: string, text: string) => {
    setCopyError("");
    let ok = false;

    // 1. Modern Clipboard API (requires HTTPS or localhost)
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        ok = false;
      }
    }

    // 2. Fallback for LAN HTTP (e.g. http://10.x.x.x:3000) where navigator.clipboard is undefined
    if (!ok && typeof document !== "undefined") {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "0";
        ta.style.left = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }

    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } else {
      setCopyError("复制被拦截 · 请用下载 .md 或手动复制");
    }
  }, []);

  const selectSpec = (id: SpecId) => {
    router.replace(`/m/guide?tab=${id}`, { scroll: false });
  };

  return (
    <div className="page" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Header */}
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>AI 适配契约与上传指南（v2.1）</h1>
        </div>
        <div className="sp">
          <button
            type="button"
            className="btn"
            onClick={() => void handleCopy("all", ALL_IN_ONE_DOC)}
          >
            {copiedKey === "all" ? "已复制 ✓" : "复制全部"}
          </button>
          <a
            href={mounted ? devContainersApi.aiAdapterPromptDownloadUrl() : undefined}
            download="云端开发容器_AI代码适配提示词.md"
            className="btn primary"
          >
            下载 AI 适配提示词 (.md)
          </a>
          <a
            href={mounted ? artifactsApi.sdkDownloadUrl() : undefined}
            download="tongrobot_vla_sdk.py"
            className="btn"
          >
            下载 SDK 模板
          </a>
          <a
            href={mounted ? devContainersApi.telehubCliDownloadUrl() : undefined}
            download="telehub_cli.py"
            className="btn"
          >
            下载 telehub CLI
          </a>
          <a
            href={mounted ? devContainersApi.startHereDownloadUrl() : undefined}
            download="START_HERE.md"
            className="btn"
          >
            下载 START_HERE.md
          </a>
        </div>
      </div>

      {/* 1-Line Workflow Strip */}
      {copyError && (
        <div
          style={{
            padding: "8px 12px",
            borderRadius: 10,
            background: "var(--warn-soft)",
            border: "1px solid var(--warn-line)",
            color: "var(--warn)",
            fontSize: 12,
          }}
        >
          {copyError}
        </div>
      )}
      <div
        style={{
          background: "var(--surface)",
          border: "1px solid var(--line)",
          borderRadius: 12,
          padding: "10px 14px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "8px 14px",
          fontSize: 12,
        }}
      >
        <span style={{ fontWeight: 600, color: "var(--accent-strong)" }}>流程：</span>
        <span><b>1.</b> 本地练手</span>
        <span style={{ color: "var(--muted)" }}>→</span>
        <span><b>2.</b> 打包上传</span>
        <span style={{ color: "var(--muted)" }}>→</span>
        <span><b>3.</b> 验签 + 云仿真</span>
        <span style={{ color: "var(--muted)" }}>→</span>
        <span><b>4.</b> 上真机</span>
      </div>

      {/* 4 Upload Spec Selector Cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 10,
        }}
      >
        {ADAPTER_SPECS.map((spec) => {
          const on = spec.id === activeSpec.id;
          return (
            <button
              key={spec.id}
              type="button"
              onClick={() => selectSpec(spec.id)}
              style={{
                textAlign: "left",
                padding: "12px 13px",
                borderRadius: 12,
                border: on ? "1.5px solid var(--accent)" : "1px solid var(--line)",
                background: on ? "var(--accent-soft)" : "var(--surface)",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: 5,
                transition: "all 0.15s ease",
              }}
            >
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: on ? "var(--accent-strong)" : "var(--text)",
                }}
              >
                {spec.shortTitle}
              </div>
              <div className="mono" style={{ fontSize: 11, color: "var(--text-2)" }}>
                {spec.uploadFormat}
              </div>
            </button>
          );
        })}
      </div>

      {/* Active AI-Ready Spec Panel */}
      <section
        style={{
          background: "var(--surface)",
          border: "1px solid var(--line)",
          borderRadius: 14,
          overflow: "hidden",
          boxShadow: "var(--shadow-sm)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Summary Bar */}
        <div
          style={{
            padding: "12px 16px",
            background: "var(--surface-2)",
            borderBottom: "1px solid var(--line)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <b style={{ fontSize: 14 }}>{activeSpec.shortTitle}</b>
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  padding: "1px 8px",
                  borderRadius: 999,
                  background: "var(--info-soft)",
                  border: "1px solid var(--info-line)",
                  color: "var(--info)",
                }}
              >
                适用页面 · {activeSpec.targetPage}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "var(--text-2)" }}>
              <b>支持格式：</b>
              {activeSpec.weightSupport}
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn primary"
              onClick={() => void handleCopy(activeSpec.id, activeSpec.aiDoc)}
            >
              {copiedKey === activeSpec.id ? "已复制 ✓" : "复制"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => downloadMarkdown(activeSpec.filename, activeSpec.aiDoc)}
            >
              下载 .md
            </button>
            {activeSpec.id === "local-service" && <a className="btn" download href="/api/sandbox-sdk">下载 Python 示例</a>}
            <Link href={activeSpec.targetHref} className="btn">
              {activeSpec.id === "local-service" ? "去连接 →" : "去上传 →"}
            </Link>
          </div>
        </div>

        {/* Raw AI-Ready Markdown Prompt */}
        <pre
          className="mono"
          style={{
            margin: 0,
            padding: "16px 18px",
            background: "#1c2421",
            color: "#e6efeb",
            fontSize: 12,
            lineHeight: 1.62,
            overflowX: "auto",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          {activeSpec.aiDoc}
        </pre>
      </section>

      {/* Ultra-Compact Controls & Dev Container Footer Note */}
      <div
        style={{
          background: "var(--surface)",
          border: "1px solid var(--line)",
          borderRadius: 12,
          padding: "10px 14px",
          display: "flex",
          flexWrap: "wrap",
          gap: "6px 18px",
          fontSize: 11.5,
          color: "var(--text-2)",
        }}
      >
        <span>
          <b style={{ color: "var(--text)" }}>20 GB+ VLA / pip 依赖：</b>
          云端开发容器 → <code className="mono">telehub check</code> → <code className="mono">telehub sim</code> → <code className="mono">telehub real</code>
        </span>
        <span>
          <b style={{ color: "var(--text)" }}>通用操控：</b>
          <code className="mono">LB / Shift</code> 死人开关 ·{" "}
          <code className="mono">WASD / 左摇杆</code> 移动 ·{" "}
          <code className="mono">QE / 右摇杆</code> 转向 ·{" "}
          <code className="mono">方向键 / 十字键</code> 右臂 ·{" "}
          <code className="mono">Space / B</code> 挥手 ·{" "}
          <code className="mono">Esc / LB+RB</code> 物理急停
        </span>
      </div>
    </div>
  );
}
