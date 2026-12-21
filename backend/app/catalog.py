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

DEFAULT_BASE_IMAGE_ID = "mvp/g1-dev-base:1.0"

BASE_IMAGES = [
    {
        "id": "mvp/g1-dev-base:1.0",
        "label": "G1 开发者基础镜像",
        "tier": "light",
        "role": "route2_base",
        "selectable": True,
        "size": "3.74 GB",
        "compute": "CPU-only",
        "python": "3.11",
        "packages": [
            "MuJoCo",
            "TongRobot SDK",
            "pyzmq",
            "unitree_sdk2py",
            "PyYAML",
            "websockets",
        ],
        "summary": "云端开发容器基座（无真机链路）",
        "description": "内置 MuJoCo 与 TongRobot 桥/SDK，依赖可在容器内自行 pip install。",
        "excludes": ["CUDA", "TensorRT", "torch", "onnxruntime", "opencv"],
        "notes": ["需要 GPU / TensorRT 时请在容器内自行安装对应运行时。"],
    },
    {
        "id": "mvp/b-edge:sonic-v1.2-slim-bundle-20261211",
        "label": "B 端遥操镜像",
        "tier": "heavy",
        "role": "route1_teleop",
        "selectable": False,
        "size": "19.1 GB",
        "compute": "GPU",
        "container_name": "b-edge-real",
        "compose_file": "docker-compose.bundle.yml",
        "python": "3.11",
        "packages": [
            "SONIC WBC",
            "MuJoCo Sim",
            "TongRobot Bridge",
            "Orin Real Link",
            "TensorRT",
        ],
        "summary": "路线 1 托管常驻镜像（b-edge-real）",
        "description": "官方 SONIC 仿真与真机遥操专用；平台托管运行，禁止写入用户代码。",
        "notes": ["host 网络 · docker-compose.bundle.yml · 含 TensorRT（版本以镜像内为准）"],
    },
]

ROBOT_MODEL_IDS = {r["id"] for r in ROBOT_MODELS}
BASE_IMAGE_IDS = {img["id"] for img in BASE_IMAGES}
SELECTABLE_BASE_IMAGE_IDS = {img["id"] for img in BASE_IMAGES if img.get("selectable", True)}
