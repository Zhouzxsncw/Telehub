"""
TeleHub v2.0 平台锁定资产目录（标准机器人型号 + B 端预置基础镜像）
用户无需上传 Docker 镜像，仅在网页下拉勾选对应基础镜像与机器人型号。
"""

ROBOT_MODELS = [
    {
        "id": "g1_dex3",
        "name": "Unitree G1 + Dex3-1 (43 DoF)",
        "dof": 43,
        "body_dof": 29,
        "hand_dof": 14,
        "control_hz": 50,
        "supports_vla": True,
        "description": "平台主推真机与云仿真标准机型：29 轴全身 + 左右 Dex3-1 各 7 轴灵巧手，支持 SONIC + VLA 64+7+7 热切换。",
    },
    {
        "id": "g1_29dof",
        "name": "Unitree G1 29-DoF (固定手指)",
        "dof": 29,
        "body_dof": 29,
        "hand_dof": 0,
        "control_hz": 50,
        "supports_vla": False,
        "description": "G1 29 轴纯运动控制构型，适合全身 WBC 行走与速度跟踪策略验证。",
    },
    {
        "id": "go2",
        "name": "Unitree Go2 (12 DoF 四足)",
        "dof": 12,
        "body_dof": 12,
        "hand_dof": 0,
        "control_hz": 50,
        "supports_vla": False,
        "description": "四足运动仿真与本地 WASM 沙盒支持。",
    },
    {
        "id": "h1",
        "name": "Unitree H1 (19 DoF 人形)",
        "dof": 19,
        "body_dof": 19,
        "hand_dof": 0,
        "control_hz": 50,
        "supports_vla": False,
        "description": "H1 人形运动仿真与本地 WASM 沙盒支持。",
    },
]

BASE_IMAGES = [
    {
        "id": "tongrobot/base:py310-torch2.4-cu121",
        "label": "PyTorch 2.4 + CUDA 12.1 (VLA 推荐)",
        "tier": "heavy",
        "python": "3.10",
        "packages": ["torch==2.4.1", "safetensors", "transformers", "numpy", "opencv-python-headless"],
        "description": "适合 .pt / .safetensors 大模型 VLA（GR00T / OpenVLA / Diffusion Policy）。",
    },
    {
        "id": "tongrobot/base:onnx-trt",
        "label": "ONNX Runtime GPU + TensorRT (轻量高频)",
        "tier": "light",
        "python": "3.10",
        "packages": ["onnxruntime-gpu", "tensorrt", "numpy"],
        "description": "适合 .onnx 轻量 VLA 或自定义 50Hz 全身 WBC 策略，显存占用低、支持多并发。",
    },
    {
        "id": "tongrobot/base:groot-sonic-v1.1",
        "label": "GR00T-WholeBodyControl + SONIC v1.1",
        "tier": "heavy",
        "python": "3.10",
        "packages": ["gear-sonic", "torch==2.4.1", "safetensors", "mujoco"],
        "description": "与平台 SONIC 控制层同源的预装镜像，适合基于 GR00T-WBC 的二次开发策略。",
    },
]

ROBOT_MODEL_IDS = {r["id"] for r in ROBOT_MODELS}
BASE_IMAGE_IDS = {img["id"] for img in BASE_IMAGES}
