export const sandboxGuide = `# TeleHub 本地沙盒 v1 · 接口契约与 AI 适配提示词

请检查我提供的本地训练或仿真项目，保留模型、按键、场景及控制逻辑。在本地添加 TeleHub 适配器、启动命令和回归测试。参考下载包 telehub_server.py、scene.py、policies.py、wbc.yaml、vla.yaml。无需上传权重，禁止在网页中写死模型、键位或动作。

## 1. 启动与会话

Python 3.11+ 示例
    python -m pip install -r requirements.txt
    python telehub_server.py --port 15560 --origin http://127.0.0.1:3000

--origin 必须与地址栏协议、主机和端口一致。网页连接浏览器所在机的回环地址。远程部署配 HTTPS/WSS 及独立鉴权。仅允许受信网页 Origin，校验 HTTP Bearer 会话令牌，允许 CORS 预检 Authorization、Content-Type 及 GET、POST。不要对公网开放示例。

同一端口，前缀 /sandbox/v1。浏览器连接 WS /ws 并发送
    {"type":"hello","version":1}
服务回复，每次模型、键位、场景变化时重新发送
    {"type":"manifest","version":1,"session":"随机临时令牌","scene":"room","upload":true,"revision":"abc123","gamepad":"browser","views":[{"id":"main","label":"本地相机","format":"jpeg"}],"bindings":[{"device":"keyboard","code":"KeyP","label":"自定义动作","trigger":"down","modifiers":["Shift"]}],"freeCamera":{"lookat":[0,0,0.5],"distance":3,"azimuth":-130,"elevation":-20}}

views、bindings 必填，可为空数组。未提供三维资源时省略 revision。session 仅在当前连接有效。客户端后续指令包含 session、单调递增 seq，禁止重放。每 1.5 秒 ping，服务回 pong。失焦或断开前 release_all，清除所有持续输入。服务超时必须独立清空并暂停。断线新建会话。4002 表示版本不兼容，4009 表示已有控制者。

## 2. 输入与回执

    {"type":"input","session":"…","seq":1,"device":"keyboard","code":"KeyP","key":"P","phase":"down","modifiers":["Shift"],"repeat":false}
    {"type":"input","session":"…","seq":2,"device":"gamepad","axes":[0.2,0],"buttons":[1,0]}
    {"type":"state","model":"pick","running":true,"ack":2,"steps":42,"event":"已切换","inferMs":15.2,"tokens":[40,64],"base":[0,0,0.78],"box":[1.19,1.58,0.76],"walking":false}
    {"type":"error","message":"用户可读的原因"}

键盘用 KeyboardEvent.code，修饰键为 Control、Alt、Shift、Meta。phase 为 down/up，触发时机 trigger 为 down/up/hold，后者由本地按下和松开计时。gamepad=host 表示本机直接采集，browser 为网页发送归一化到标准布局的变化快照（axes/buttons 数组），断开设备发空数组。关键动作类绑定（如抓取/放置/执行/暂停/复位，action 字段为 pick/place/start/stop/reset）会在网页右侧精简展示，移动类绑定不展示；网页除复位外不提供虚拟按钮。

WBC 从原始 deploy.yaml 提取所有键位。未提供时从本地控制逻辑补充，使用 --bindings 传给示例，不得猜测。VLA 自行声明任意启动、停止、切换及多模型指令。保留用户原有推理和动作解码器，推理勿阻塞会话。服务端确认后更新 state，ack 表示最后处理的输入序号。未知绑定必须报错。

## 3. 三种场景来源

- 上传。upload=true 时 POST /scenes，正文为原始 zip 或 tar.gz，最大 50 MiB，包内唯一 scene.xml 或一个 XML。只允许包内相对资源，拒绝链接、目录穿越及解压超限。验证成功返回 2xx 并重发 manifest，失败返回 4xx 文本并保留原场景。
- 本地映射。GET /views/{id} 提供 JPEG 快照或 multipart MJPEG 流，对应 format 为 jpeg 或 mjpeg。JPEG 可选 X-Frame-Id 和 since 查询参数，未更新返回 204。
- 三维同步。revision 为资源指纹。GET /geometry/{revision} 返回 JSON，例
    {"nq":1,"geoms":[{"kind":"box","mesh":-1,"size":[0.2,0.4,0.1],"rgba":[0.2,0.5,0.8,1]}],"meshes":[]}
  支持 plane、box、sphere、ellipsoid、capsule、cylinder、mesh。尺寸遵循 MuJoCo。mesh 为 meshes 下标，每个网格的 positions、triangles 分别为小端 Float32 xyz、Uint32 三角索引的 Base64。服务通过 WS 同步
    {"type":"frame","revision":"abc123","time":0.02,"qpos":[0.1],"transforms":"…"}
  transforms 为小端 Float32 的 Base64，每个 geom 按清单顺序提供世界坐标 xyz 和行优先 3×3 旋转矩阵，共 12 个数。仅本地推进物理，网页自由旋转、平移、缩放和重置视角。示例不传纹理或柔性体。完整渲染效果可用相机映射。

## 4. 交付检查

提供运行环境、服务启动、模型选择、场景包、真实键位表及故障恢复步骤。验收晚启动、重连不重放、焦点释放、组合键和长按、双模型切换与停止、场景失败回退、画面与三维状态同步。明确说明模拟数据与真实推理的范围。`;
