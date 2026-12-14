# 任务：将我的本地机器人策略项目适配并打包为 TeleHub 云端开发容器可用包（dev_live 规范）

请仔细阅读本适配契约，然后分析我当前提供的本地项目代码、依赖环境与模型权重，**完成适配层编写、依赖梳理与轻量代码打包**，使我上传到 TeleHub 云端开发容器（`/workspace`）后，可以直接执行 `telehub check` → `telehub sim` → `telehub real` 完成云仿真与真机测试。

---

## 一、核心架构边界（必须理解，不要把平台已托管的东西搬进去！）

TeleHub 平台 B 端常驻系统容器已统一托管以下能力，**你的适配层严禁重复启动或直连它们**：
- **底层平衡与全身控制（模式 A）**：B 端已运行平台官方 SONIC WBC + 安全代理（Safety Proxy）。你的代码只需输出高层 VLA 动作（`motion_token[64] + left_hand[7] + right_hand[7]`），**不要在容器内启动 SONIC、MuJoCo 仿真器、TongRobot ZMQ/DDS 桥或 Xbox 手柄进程**。
- **相机与机器人状态采集**：B 端会按帧通过 HTTP 把 `VLAObservation`（含头部 RGB 图像、29 轴全身关节、14 轴灵巧手、IMU 四元数）送进你的 `step()`，**不要在代码里自己连 ZMQ 相机或 Unitree DDS**。
- **模式切换（遥操 ↔ 抓取 VLA ↔ 放置 VLA）**：由平台网页与手柄统一调度，通过 `step(obs, prompt, options)` 里的 `prompt` 与 `options.get("slot")` 通知你的策略；**不要在代码里写死循环或手柄监听线程**。
- **推理服务壳子**：平台内置 `telehub` CLI 已经自带 HTTP 服务（`:6000` `/health`、`/reset`、`/step`），你**不需要**自己写 FastAPI/Flask/ZMQ 服务器，只需实现一个继承 `tongrobot_vla_sdk` 基类的 Python 类即可。

---

## 二、目标目录规范（容器内 `/workspace` 结构）

TeleHub 云端开发容器挂载了 **200 GB 持久化卷 `/workspace`**，标准目录如下：

```text
/workspace/
├── code/                      # 【你要打包产出】策略适配代码（仅代码与配置，不含大权重，通常 < 50 MB）
│   ├── main.py                # 必须：定义继承 TongRobotVLAPolicy 或 TongRobotWBCPolicy 的入口类
│   ├── manifest.yaml          # 必须：声明控制模式、入口类、模型槽位、默认仿真场景
│   ├── requirements.txt       # 必须：列出该项目额外需要的 pip 依赖（如 torch、transformers、einops 等）
│   └── ...                    # 你原有项目中推理所需的 Python 子模块（剔除仿真器/手柄/权重文件）
├── models/                    # 【单独上传】大权重目录（如 10~20 GB+ VLA checkpoint，勿打进代码压缩包！）
│   ├── pick/                  # 示例槽位 1：抓取模型完整 checkpoint 目录
│   └── place/                 # 示例槽位 2：放置模型完整 checkpoint 目录
└── scene/                     # 【可选】纯环境 MuJoCo MJCF 场景（严禁含机器人本体 XML 与 <actuator>）
```

---

## 三、严格锁定的 Python SDK 契约（`tongrobot_vla_sdk`）

容器基础镜像已预装 `tongrobot_vla_sdk`（位于 `PYTHONPATH` 中），**直接 `from tongrobot_vla_sdk import ...` 即可，不要自行修改 SDK 文件**。

### 3.1 输入观测对象：`VLAObservation`
每次调用 `step()` 时平台传入：
```python
@dataclass
class VLAObservation:
    ts: float                         # Unix 时间戳 (s)
    q_full: np.ndarray                # shape (29,) float32, G1 29 轴关节角 (rad), 硬件/MuJoCo 顺序
    dq_full: np.ndarray               # shape (29,) float32, G1 29 轴关节速度 (rad/s)
    left_hand_q: np.ndarray           # shape (7,)  float32, 左手 Dex3-1 当前关节角
    right_hand_q: np.ndarray          # shape (7,)  float32, 右手 Dex3-1 当前关节角
    imu_quat: np.ndarray              # shape (4,)  float32, [w, x, y, z]（标量 w 在前！）
    camera_4_rgb: np.ndarray          # shape (H, W, 3) uint8, 头部第一人称 RGB 图像
    projected_gravity: Optional[np.ndarray] = None  # shape (3,) float32

    def get_projected_gravity(self) -> np.ndarray: ...
    def to_groot_observation(self, prompt: str) -> dict[str, Any]:
        """内置辅助方法：一键转为 Isaac-GR00T unitree_g1_sonic 标准嵌套观测字典
        (video.ego_view [1,1,H,W,3], state.{left_leg,right_leg,waist,left_arm,right_arm,
        left_hand,right_hand,projected_gravity} [1,1,D], language.annotation.human.task_description)
        """
```

### 3.2 严格锁定的关节与坐标系（切勿弄反！）
- **G1 29 轴硬件顺序（`q_full` / `dq_full` 索引 0..28）**：
  - `0..5`：`left_hip_pitch, left_hip_roll, left_hip_yaw, left_knee, left_ankle_pitch, left_ankle_roll`
  - `6..11`：`right_hip_pitch, right_hip_roll, right_hip_yaw, right_knee, right_ankle_pitch, right_ankle_roll`
  - `12..14`：`waist_yaw, waist_roll, waist_pitch`
  - `15..21`：`left_shoulder_pitch, left_shoulder_roll, left_shoulder_yaw, left_elbow, left_wrist_roll, left_wrist_pitch, left_wrist_yaw`
  - `22..28`：`right_shoulder_pitch, right_shoulder_roll, right_shoulder_yaw, right_elbow, right_wrist_roll, right_wrist_pitch, right_wrist_yaw`
  - （如需 IsaacLab 交错顺序，SDK 已提供常量 `MUJOCO_TO_ISAACLAB` / `ISAACLAB_TO_MUJOCO`）
- **Dex3-1 7 轴灵巧手顺序（`left_hand_q` / `right_hand_q`）**：
  - `thumb_0, thumb_1, thumb_2, middle_0, middle_1, index_0, index_1`
- **四元数顺序**：`imu_quat` 为 **`[w, x, y, z]`**（标量 `w` 在前）。若原模型使用 `[x, y, z, w]`，必须在 `step()` 内重排。

### 3.3 控制模式与必须实现的基类（按项目类型二选一）

#### 模式 A：`vla_with_sonic`（上层 VLA + 平台 SONIC 保平衡，最推荐）
继承 `TongRobotVLAPolicy`，实现以下 3 个方法：
```python
from typing import Any, Optional
import numpy as np
from tongrobot_vla_sdk import TongRobotVLAPolicy, VLAAction, VLAObservation

class MyAdaptedVLAPolicy(TongRobotVLAPolicy):
    def on_init(self, config: dict[str, Any]) -> None:
        """
        容器预热阶段调用一次。
        - config 即 manifest.yaml 的完整字典（含 config["slots"] 与自定义参数）。
        - 在此一次性加载单个或多个模型权重到 GPU（严禁在 step() 中加载权重！）。
        - 显存提示：B 端 GPU 常见为 RTX 3090/4090 (24 GB)，双 VLA 模型常驻显存时
          务必使用 torch.bfloat16 / torch.float16 + eval() + torch.inference_mode()。
        """
        ...

    def reset(self) -> None:
        """每次切入 VLA、复位仿真或切换任务时调用，清空历史帧/Action Chunk 缓存。"""
        ...

    def step(
        self,
        obs: VLAObservation,
        prompt: str,
        options: Optional[dict[str, Any]] = None,
    ) -> VLAAction:
        """
        单步或 Action Chunk 推理：
        - 若项目有多个模型槽位（如槽位 1=抓取 Pick、槽位 2=放置 Place）：
          读取 slot = str((options or {}).get("slot") or "1") 路由到对应模型，
          prompt 为空时回退使用 manifest.yaml 中该槽位的默认 prompt。
        - 返回 VLAAction：
          - motion_token:      float32, shape (64,) 或 (T, 64) 或 (1, T, 64)，硬护栏 |x| <= 1.25！
          - left_hand_joints:  float32, shape (7,)  或 (T, 7)  或 (1, T, 7)
          - right_hand_joints: float32, shape (7,)  或 (T, 7)  或 (1, T, 7)
          - normalized_action: 可选 float32, shape (T, 78)（GR00T Native RTC 平滑衔接用）
        """
        ...
```

> **重要**：如果是基于 **Isaac-GR00T + SONIC** 的项目（如 `tongrobot_g1_sonic_vla_3pkg`）：
> 1. 直接复用 `obs.to_groot_observation(prompt)` 或按原推理客户端的输入字典拼装观测；
> 2. **直接把 GR00T 策略模型进程内加载到 `on_init()`**（不要走原先的本地 ZMQ 远程推理客户端再去连 `localhost:5551/5552`，而是直接 import 模型加载与推理函数在进程内前向计算）；
> 3. 检查输出是否经过反归一化与 `np.clip(motion_token, -1.25, 1.25)`，确保无 `NaN`/`Inf` 且单步/Chunk 耗时满足红线。

#### 模式 B：`custom_wbc`（自定义全身底层 WBC，支持 `.pt` / `.onnx`）
继承 `TongRobotWBCPolicy`，实现 `on_init(config)`、`reset()` 与：
```python
def step(self, obs: VLAObservation, cmd_vel: tuple[float, float, float]) -> WBCAction:
    # cmd_vel = (vx, vy, wz)
    return WBCAction(
        q_des=q_des,                 # float32[29]
        kp=kp,                       # float32[29], >= 0
        kd=kd,                       # float32[29], >= 0
        left_hand_joints=lh,         # 可选 float32[7]
        right_hand_joints=rh,        # 可选 float32[7]
    )
```

---

## 四、`manifest.yaml` 规范（放入 `code/manifest.yaml`）

### 双模型 VLA 示例（例如 Pick + Place 同时常驻显存）
```yaml
robot_model: g1_dex3
policy_mode: vla_with_sonic        # vla_with_sonic | custom_wbc | vla_with_custom_wbc
entrypoint: main:DualVLAPolicy     # code/main.py 中的策略类名
scene_version: room_vla            # 默认云仿真场景（可选 default / room_vla / 或自定义 /workspace/scene）
service_port: 6000                 # 固定 6000，供 B 端内网调用

slots:
  "1":
    name: pick
    prompt: "pick up the chocolate box"
    model_dir: /workspace/models/pick
  "2":
    name: place
    prompt: "place the chocolate box into the tray"
    model_dir: /workspace/models/place

# 可在此附带传给 on_init(config) 的任意自定义参数（如 dtype、device、denoising_steps 等）
device: cuda:0
dtype: bfloat16
```

### 单模型示例
将 `slots` 改为仅包含 `"1"`，或直接写 `model_dir: /workspace/models/default` 即可。

### 4.1 自定义仿真场景打包规范（`/workspace/scene/`，当原项目包含桌面/客厅等任务场景时强烈建议一并打包！）
如果我的本地项目里带有自定义 MuJoCo 任务场景（例如桌子、货架、抓取物、客厅等 `.xml` + `meshes/`），**请自动将其整理为纯环境 BYOS 场景放入 `./telehub_export/scene/`**（平台 B 端会直接从容器的 `/workspace/scene/scene.xml` 自动加载，无需 B 端预装任何场景！）：
1. **剥离机器人本体**：删除原 XML 中引用 G1 机器人的 `<include file="...g1..."/>`、顶层 `<compiler>` 以及任何 `<actuator>`（云仿真启动时 B 端会自动挂载平台锁定的标准 G1 机器人与第一/第三人称双相机）。
2. **全相对路径、零硬编码**：将所有 `<mesh file="...">`、`<texture file="...">` 中的本地绝对路径（如 `/home/...`）统一改为相对于 `scene/` 的纯相对路径（如 `meshes/Bed_Frame.obj`、`assets/chocolate.png`），严禁 `../` 穿越，确保每一个引用的文件都真实复制到 `./telehub_export/scene/` 下。
3. **声明出生点**：在 `<worldbody>` 顶部添加 `<site name="robot_spawn" pos="0.0 0.0 0.785" size="0.02"/>`（按原项目的 `default_pelvis_pos` 填写）。
4. **验证与使用**：容器内放入 `/workspace/scene/scene.xml` 后，运行 `telehub check` 与 `telehub sim`（**不要加 `--scene`**），CLI 会自动识别 `/workspace/scene/*.xml` 并生成 `scene:<sha12>`，B 端即直接从你的容器加载该场景。

---

## 五、容器环境与离线安全约束

1. **基础镜像现状**：`mvp/g1-dev-base:1.0` 已含 Python 3.11、MuJoCo、`tongrobot_vla_sdk`、`telehub` CLI、`pyyaml`、`numpy`，**不含 `torch` / `transformers` / `flash-attn` / 项目私有包**。
2. **依赖清单要求**：你必须生成精确、可复现的 `code/requirements.txt`（注明 PyTorch CUDA 版本安装命令，例如 `pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124`），并确保在容器内执行 `pip install` 时不会和预装的 `numpy`/`pyyaml` 冲突。
3. **推理阶段严禁联网下载权重**：所有模型权重、tokenizer、processor config、统计文件（`statistics.json` / `embodiment_config` 等）必须全部从 `/workspace/models/...` 本地加载（例如 HuggingFace 传 `local_files_only=True`），禁止运行时访问 HuggingFace Hub。
4. **硬性自检红线（`telehub check` 必检）**：
   - `on_init(config)` 成功加载模型；
   - `reset()` + 连续 10 步 `step()` 无报错；
   - 输出数组形状精确匹配、无 `NaN`/`Inf`、`max(|motion_token|) <= 1.25`；
   - 平均推理耗时建议 `<= 200 ms`（若是多步 Action Chunk，可通过 `telehub check --max-avg-ms 500` 放宽阈值）。

---

## 六、请你为我执行的完整步骤与交付物

请严格按以下 5 步改造我的当前项目，**不要跳过任何一步**：

1. **深度分析我的本地项目**：找出模型加载代码、推理前处理/后处理、关节映射、观测构造、依赖包版本以及本地 checkpoint 目录路径，列出哪些部分保留（推理核心）、哪些部分剔除（本地 MuJoCo/SONIC/ZMQ/手柄）。
2. **在临时输出目录 `./telehub_export/code/` 生成完整适配代码**：
   - `main.py`（实现 `TongRobotVLAPolicy` 或 `TongRobotWBCPolicy`，所有模型路径读取 `/workspace/models/...`，带清晰的中文注释与 `local_files_only=True`）；
   - 复制或精简项目推理依赖的内部 Python 模块（确保所有 `import` 在 `PYTHONPATH=/workspace/code` 下可直接成功，无硬编码的本地绝对路径 `/home/...`）；
   - `manifest.yaml`（严格按第四节格式填写实际类名、模式、槽位与默认 prompt）；
   - `requirements.txt` + `install_env.sh`（一键在容器 `/workspace/.venv` 中安装全部依赖的脚本，含 PyTorch CUDA 安装行）。
3. **本地静态与语法检查**：
   - 对 `./telehub_export/code/` 下全部 `.py` 执行 `python3 -m py_compile`；
   - 检查无 `/home/`、`/Users/`、`C:\` 硬编码路径，无运行时联网拉权重代码；
   - 核对 `manifest.yaml` 中的 `entrypoint` 与 `main.py` 类名完全一致。
4. **打包代码压缩包（不含大权重！）**：
   - 仅将 `./telehub_export/code/` 内部文件打包为 **`telehub_code_bundle.tar.gz`**（根目录直接包含 `main.py`、`manifest.yaml`、`requirements.txt`、`install_env.sh` 等，解压即用，大小应控制在几十 MB 以内）：
     ```bash
     tar -czvf telehub_code_bundle.tar.gz -C ./telehub_export/code .
     ```
   - **切勿把数 GB~20 GB 的模型权重打包进 `telehub_code_bundle.tar.gz`**！
5. **输出一份《上传与启动清单》给我**，明确列出：
   - ① 生成的 `telehub_code_bundle.tar.gz` 绝对路径与大小；
   - ② 我需要单独上传到容器 `/workspace/models/` 的每个本地权重文件夹映射表（例如：`本地 /xxx/pick_ckpt  →  容器 /workspace/models/pick`）；
   - ③ 若需要自定义仿真场景，说明是否上传到 `/workspace/scene/`；
   - ④ 我在容器 IDE 终端依次复制执行的 4 条命令（解压代码 → 安装环境 → `telehub check` → `telehub sim`）。
