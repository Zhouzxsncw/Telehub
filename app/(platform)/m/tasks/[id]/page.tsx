import type { CSSProperties } from "react";
import { Fragment } from "react";
import Link from "next/link";
import Robot from "@/components/teleop/Robot";
import RunActions from "@/components/tasks/RunActions";
import RunTabs from "@/components/tasks/RunTabs";
import { RUNS } from "@/lib/mock";

type StepState = "done" | "now" | "pending" | "fail";

export default async function RunDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const run = RUNS.find((r) => r.id === id) ?? RUNS[0];

  const buildLabel = run.image.startsWith("registry") ? "拉取镜像" : "构建";
  const stepLabels = [
    "上传",
    buildLabel,
    "排队",
    run.mode === "真机评测" ? "真机执行" : "推理中",
    "收集产物",
  ];

  let states: StepState[] = ["pending", "pending", "pending", "pending", "pending"];
  if (run.status === "running") states = ["done", "done", "done", "now", "pending"];
  else if (run.status === "queued") states = ["done", "done", "now", "pending", "pending"];
  else if (run.status === "done") states = ["done", "done", "done", "done", "done"];
  else states = ["done", "fail", "pending", "pending", "pending"];

  const remain =
    run.status === "running"
      ? "已运行 12m18s · 剩余约 6m"
      : run.status === "queued"
        ? run.note
        : run.status === "failed"
          ? run.note
          : `总耗时 ${run.duration}`;

  return (
    <div className="page">
      <div className="detail-head">
        <Link className="back" href="/m/tasks">
          ← 返回
        </Link>
        <div className="detail-title">
          {run.name}
          <small className="mono">
            {run.id} · {run.device} · {run.mode}
          </small>
        </div>
        <div className="detail-actions">
          <RunActions status={run.status} />
        </div>
      </div>

      <div className="stepper">
        {stepLabels.map((label, i) => (
          <Fragment key={label}>
            {i > 0 && <div className="step-line" />}
            <div className={`step ${states[i]}`}>
              <span className="n">
                {states[i] === "done" ? "✓" : states[i] === "fail" ? "!" : i + 1}
              </span>
              {label}
            </div>
          </Fragment>
        ))}
        <span className="remain">{remain}</span>
      </div>

      <div className="detail-grid">
        <div className="detail-main">
          <section className="panel">
            <div className="panel-head">
              第三视角 · scene_cam
              <span className="sp">全景 · 由 B 端推理回传</span>
            </div>
            <div className="panel-body flush">
              <div className="viewport fill">
                <div className="scene" />
                <div className="floor" />
                <div className="horizon" />
                <div className="crate a" />
                <div className="crate b" />
                <Robot />
                <div className="vignette" />
                <div className="cam-label">
                  <span className="dot" />
                  scene_cam · 全景
                </div>
                <div className="cam-badges">
                  <span>RGB</span>
                  <span>1920×1080</span>
                  <span>30fps</span>
                </div>
                <div className="policy-chip">
                  <span
                    className="dot"
                    style={{ color: "var(--accent)", boxShadow: "0 0 6px var(--accent)" }}
                  />
                  policy g1-pick@a3f2 · 42Hz · chunk 16
                </div>
                <div className="pip">
                  <div className="scene" />
                  <div className="floor" />
                  <Robot />
                  <div className="vignette" />
                  <div className="cam-label">
                    <span className="dot" />
                    head_cam
                  </div>
                </div>
              </div>
            </div>
          </section>

          <RunTabs done={run.episodesDone} total={run.episodesTotal} />
        </div>

        <aside className="detail-side">
          <section className="panel">
            <div className="panel-head">评测指标</div>
            <div className="panel-body">
              <div className="ring-row">
                <div
                  className="ring"
                  style={{ "--p": run.success ?? 0 } as CSSProperties}
                >
                  <i>{run.success ?? 0}%</i>
                </div>
                <div className="ring-note">
                  <b>成功率</b>
                  {run.episodesDone} / {run.episodesTotal} episodes
                  <br />
                  较上次 +7pt
                </div>
              </div>
              <div className="kv" style={{ marginTop: 10 }}>
                <span>平均奖励</span>
                <b className="mono">10.42</b>
                <span>平均时长</span>
                <b className="mono">38.6s</b>
                <span>超时</span>
                <b className="mono">2</b>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">运行信息</div>
            <div className="panel-body">
              <div className="kv">
                <span>镜像</span>
                <b className="mono" style={{ fontSize: 10.5 }}>
                  g1-pick:{run.id.replace("run_", "")}
                </b>
                <span>来源</span>
                <b>{run.image}</b>
                <span>设备</span>
                <b className="mono">{run.device}</b>
                <span>推理位置</span>
                <b className="accent">B 端 GPU</b>
              </div>

              <div className="res">
                <div className="lbl">
                  GPU 利用率<b className="mono">78%</b>
                </div>
                <div className="track">
                  <i style={{ width: "78%" }} />
                </div>
              </div>
              <div className="res">
                <div className="lbl">
                  显存 12.4 / 24 GB<b className="mono">52%</b>
                </div>
                <div className="track">
                  <i style={{ width: "52%" }} />
                </div>
              </div>
              <div className="res">
                <div className="lbl">
                  控制延迟 p50 / p95<b className="mono">31 / 58 ms</b>
                </div>
                <div className="track">
                  <i style={{ width: "58%" }} />
                </div>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">操作</div>
            <div className="panel-body" style={{ display: "grid", gap: 8 }}>
              <Link className="btn block" href="/m/teleop">
                在遥操中打开设备
              </Link>
              <Link className="btn block" href="/m/tasks/images">
                查看基础镜像
              </Link>
              <button
                className="btn block"
                disabled
                title="接入管理面后可用"
              >
                下载完整报告
              </button>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
