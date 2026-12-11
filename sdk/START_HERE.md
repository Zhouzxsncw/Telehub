# TeleHub 云端开发容器快速上手（`dev_live` 直连模式）

欢迎进入 TeleHub 云端开发容器！本容器已挂载 GPU 与外网（可自由 `pip install`），但严格隔离真机网口——底层 SONIC 平衡、急停与真机硬件通信由平台 B 端统一托管，你只需要专注跑通自己的策略模型。

---

## 一、标准目录结构

```text
/workspace/
├── START_HERE.md          # 本说明文档
├── code/                  # 【放你的适配代码，仅几 MB】
│   ├── main.py            # 继承 TongRobotVLAPolicy / TongRobotWBCPolicy 的入口类
│   ├── manifest.yaml      # 声明模式、入口类、模型路径与 Pick/Place 槽位
│   └── tongrobot_vla_sdk.py
├── models/                # 【放 20 GB+ 模型权重与 tokenizer】
│   ├── pick/              # 例如抓取 VLA checkpoint
│   ├── place/             # 例如放置 VLA checkpoint
│   └── Cosmos-Reason2-2B/ # 离线 backbone config / tokenizer
└── scene/                 # 【可选】自定义纯环境 scene.xml（也可直接用 --scene room_vla）
```

> **提示**：以 `tongrobot_g1_sonic_vla_3pkg` 为例，只需把 `03_Isaac-GR00T_VLA_Server` 适配进 `/workspace/code/`、权重放进 `/workspace/models/`；原包里的 `01_TongRobot` 与 `02_GR00T-WholeBodyControl` 无需上传，仿真与真机时由 B 端托管。

---

## 二、4 步跑通「自检 → 云仿真 → 真机」

### 1. 安装依赖（已放开外网）
```bash
pip install torch transformers safetensors ...   # 按你的项目 requirements 安装
```

### 2. 本地 GPU 自检（替代笨重的冻结打包与冒烟）
```bash
telehub check --scene room_vla
```
- 加载你的模型并跑 10 步标准 G1 观测，检查输出维度（`64+7+7` 或 `29` 轴）、无 `NaN/Inf`、平均延迟 `≤ 200 ms`；
- 计算轻量指纹（代码哈希 + 权重版本清单 + `pip freeze` 环境哈希），**不会反复重读 20 GB 权重**；
- 通过后自动向平台上报独立运行版本（`revision_id`）。

### 3. 启动云仿真（免选工位，直出网页链接）
```bash
telehub sim --scene room_vla
```
- 自动在容器 `:6000` 启动你的策略推理服务（支持 Pick + Place 双模型常驻显存）；
- 终端输出可点击链接，点开即进入 TeleHub 云仿真画面；
- 放绳站稳、手柄遥操并热切入 VLA 测试抓取/放置无误后，在网页点击 **「确认仿真通过」**。

### 4. 启动真机测试（选具体物理工位 + 实时指纹防篡改）
```bash
# 保持上面的策略服务运行，直接执行：
telehub real
# 或直接指定工位：
telehub real --station station-g1-01
```
- 点开终端输出的链接，在网页选择空闲物理工位并点击占用；
- **安全门禁**：网页申请真机租约时，平台会实时向 B 端探测本容器 `:6000/health` 的当前运行指纹（`service_instance_id` / `code_sha256` / `model_version` / `env_hash` / `policy_mode` / `scene_version`）。若在仿真通过后修改了代码、更换了权重或重启了服务，真机准入会自动拦截，请重新执行 `telehub check` 与 `telehub sim`。

---

## 三、常用辅助命令
```bash
telehub status   # 查看当前代码/模型指纹与策略服务运行状态
telehub stop     # 停止容器内策略推理服务，释放显存
```
