"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { BASE_IMAGES } from "@/lib/mock";

type Source = "build" | "registry";

export default function SubmitForm() {
  const router = useRouter();
  const [source, setSource] = useState<Source>("build");

  return (
    <form
      className="submit-grid"
      onSubmit={(e) => {
        e.preventDefault();
        router.push("/m/tasks/run_2f81");
      }}
    >
      <section className="panel">
        <div className="panel-head">
          提交任务
          <span className="sp">telehub.yaml schema v1</span>
        </div>

        <div className="panel-body">
          <p className="section-label">基础信息</p>
          <div className="form-fields">
            <div className="field">
              <label htmlFor="task-name">任务名</label>
              <input
                id="task-name"
                name="name"
                className="input"
                defaultValue="g1-pick-v3"
              />
            </div>
            <div className="field">
              <label htmlFor="task-mode">模式</label>
              <select id="task-mode" name="mode" className="input" defaultValue="sim">
                <option value="sim">仿真评测</option>
                <option value="real">真机评测</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="task-device">场景 / 设备</label>
              <select
                id="task-device"
                name="device"
                className="input"
                defaultValue="g1_pick_v3"
              >
                <option value="g1_pick_v3">g1_pick_v3 · sim-01</option>
                <option value="g1_nav_retail">g1_nav_retail · sim-02</option>
                <option value="real_g1_02">真机场地 · real-g1-02</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="task-episodes">Episodes</label>
              <input
                id="task-episodes"
                name="episodes"
                type="number"
                min={1}
                className="input"
                defaultValue={50}
              />
            </div>
          </div>

          <p className="section-label">镜像</p>
          <div className="src-cards" data-src>
            <button
              type="button"
              data-src-val="build"
              className={`src-card${source === "build" ? " active" : ""}`}
              onClick={() => setSource("build")}
            >
              <b>从基础镜像构建</b>
              <em>平台用 base 镜像 + 上传的代码/模型构建，带层缓存</em>
            </button>
            <button
              type="button"
              data-src-val="registry"
              className={`src-card${source === "registry" ? " active" : ""}`}
              onClick={() => setSource("registry")}
            >
              <b>使用现成镜像</b>
              <em>填入镜像仓库地址，平台拉取运行（需符合运行清单）</em>
            </button>
          </div>

          {source === "build" ? (
            <div className="form-fields">
              <div className="field full">
                <label htmlFor="task-base">基础镜像</label>
                <select
                  id="task-base"
                  className="input"
                  defaultValue={BASE_IMAGES[0].tag}
                >
                  {BASE_IMAGES.map((img) => (
                    <option key={img.tag} value={img.tag}>
                      {img.tag}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field full">
                <div className="drop ok">
                  <b>code-g1-pick.zip · 2.4 MB</b>
                  已上传 · sha256 3f9c…a1
                </div>
              </div>
              <div className="field full">
                <div className="drop">
                  <b>拖入模型权重</b>
                  支持 .pt / .onnx / .safetensors，直传对象存储
                </div>
              </div>
            </div>
          ) : (
            <div className="form-fields">
              <div className="field full">
                <label htmlFor="task-image">镜像地址</label>
                <input
                  id="task-image"
                  className="input mono"
                  defaultValue="registry.local/embodied/g1-pick:0.3"
                />
              </div>
              <div className="field full">
                <label htmlFor="task-secret">拉取凭据</label>
                <select id="task-secret" className="input" defaultValue="team-default">
                  <option value="team-default">team-default</option>
                  <option value="none">无需凭据</option>
                </select>
              </div>
            </div>
          )}

          <p className="section-label">
            运行清单 telehub.yaml
            <span style={{ textTransform: "none", letterSpacing: 0, color: "#a9b4ad" }}>
              {" "}
              — 提交前校验
            </span>
          </p>
          <pre className="yaml">
            <span className="c"># /workspace/telehub.yaml</span>
            {"\n"}
            <span className="k">schema</span>: 1{"\n"}
            <span className="k">name</span>: g1-pick{"\n"}
            <span className="k">entrypoint</span>: [&quot;python&quot;, &quot;-m&quot;, &quot;policy.serve&quot;]{`\n`}
            <span className="k">modes</span>: [sim_eval, real_eval, teleop]{"\n"}
            <span className="k">resources</span>: {"{ gpu: 1, cpu: 4, mem: 16Gi }"}
            {"\n"}
            <span className="k">sim</span>: {"{ scenario: g1_pick_v3, episodes: 50 }"}
            {"\n"}
            <span className="k">robot</span>: {"{ model: g1, bridge: tongrobot, cameras: [head, scene] }"}
          </pre>
        </div>

        <div className="form-actions">
          <button type="button" className="btn ghost">
            保存草稿
          </button>
          <button type="submit" className="btn primary">
            提交任务
          </button>
        </div>
      </section>

      <aside style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <section className="panel">
          <div className="panel-head">提交前检查</div>
          <div className="panel-body" style={{ padding: "4px 12px" }}>
            <div className="check">
              <i className="ok">✓</i>
              <div>
                运行清单 schema 通过
                <small>entrypoint / resources / robot 字段完整</small>
              </div>
            </div>
            <div className="check">
              <i className="ok">✓</i>
              <div>
                基础镜像版本可用
                <small>telehub/base:2026.11-cu124</small>
              </div>
            </div>
            <div className="check">
              <i className="ok">✓</i>
              <div>
                设备可租用
                <small>sim-01 空闲 · 预计排队 0</small>
              </div>
            </div>
            <div className="check">
              <i className="warn">!</i>
              <div>
                模型文件未上传
                <small>将使用代码包内的默认权重</small>
              </div>
            </div>
            <div className="check">
              <i className="ok">✓</i>
              <div>
                配额充足
                <small>GPU 1 / 4 已用</small>
              </div>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">运行时注入</div>
          <div className="panel-body">
            <div className="kv">
              <span>控制面</span>
              <b className="mono" style={{ fontSize: 10 }}>
                {"ws /runs/{id}/control"}
              </b>
              <span>媒体面</span>
              <b className="mono" style={{ fontSize: 10 }}>
                {"whep /runs/{id}/media"}
              </b>
              <span>日志</span>
              <b className="mono" style={{ fontSize: 10 }}>
                {"sse /runs/{id}/logs"}
              </b>
              <span>Bridge</span>
              <b className="mono" style={{ fontSize: 10 }}>
                tongrobot（内网）
              </b>
            </div>
          </div>
        </section>
      </aside>
    </form>
  );
}
