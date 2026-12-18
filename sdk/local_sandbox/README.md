# TeleHub 本地服务接入 v1

使用 Python 3.11+。仅运行可信仿真场景与本地策略。安装依赖后执行以下命令，网页端选择相同端口。--origin 填浏览器地址栏的协议、主机及端口，不带路径，默认仅允许 localhost 和 127.0.0.1 的 3000 端口。

    python -m pip install -r requirements.txt
    python telehub_server.py --port 15560 --origin http://127.0.0.1:3000

点击画面后按 P 运行，A/D 按住转向，X 暂停，Shift+R 复位。使用本地相机需要可用 OpenGL，在 Linux 无显示环境可设置 MUJOCO_GL=egl。默认 demo.xml 是单轴演示，--scene 可指定 MJCF、zip 或 tar.gz。默认上传替换整个场景。以仓库 G1 zip 启动 WBC 或双模型后，上传单 XML 的纯环境包会自动保留 G1。此类环境使用弧度、文件相对路径和原点出生位，不含 include、actuator、meshdir 或 assetdir。仅在受信任环境中解析文件，示例没有为不可信 MJCF 提供进程隔离。

## 策略示例

以下命令从仓库根目录执行，下载版请调整文件路径。权重和 G1 资源由用户提供。

    python -m pip install onnxruntime
    python sdk/local_sandbox/telehub_server.py --wbc public/policies/g1_velocity --bindings sdk/local_sandbox/wbc.yaml --scene public/g1-scene/g1-7520214420313a48.zip
    python sdk/local_sandbox/telehub_server.py --vla 3pkg_dev_live --scene public/g1-scene/g1-7520214420313a48.zip

WBC 示例按 G1 SDK 29 轴顺序读取 deploy.yaml 和 policy.onnx。默认使用 deploy.yaml 的 bindings，也接受 keymap 字典。仓库内置策略未提供按键，故通过 --bindings 补充。参考 deploy.yaml 的 code、label、modifiers、trigger、device 和 action。自定义动作在 Sandbox.apply 分发，持续输入可从 held 读取，策略计算放在 policies.py。非标准配置请在 load_bindings 中转换，保持原始按键、触发和时序语义。

双模型示例需要已配置好 CUDA、Torch、GR00T 的 3pkg 环境，加载 code/main.py 和 models 下的本地权重。1/2 选 Pick/Place，P 开始，X 停止。示例输入为 G1 head_camera 和关节状态，预览首帧手指动作及 motion token 维度。全身动作需用户在自身 SONIC 运行时解码。若已有旧 HTTP 编排服务，可直接连接其端口。

详细协议见网页「适配契约 → 本地服务」。
