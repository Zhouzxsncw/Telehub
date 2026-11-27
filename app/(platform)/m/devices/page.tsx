import Link from "next/link";
import { DEVICES } from "@/lib/mock";

export default function DevicesPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1>设备</h1>
        <p>仿真实例与真机 · 租约由 B 端管理面维护</p>
        <div className="sp">
          <Link className="btn" href="/m/tasks">
            查看任务占用
          </Link>
        </div>
      </div>

      <div className="table">
        <div
          className="tr head"
          style={{ gridTemplateColumns: "110px 1fr 70px 90px 1fr" }}
        >
          <span>设备</span>
          <span>型号</span>
          <span>类型</span>
          <span>状态</span>
          <span>占用</span>
        </div>
        {DEVICES.map((d) => (
          <div
            key={d.id}
            className="tr"
            style={{ gridTemplateColumns: "110px 1fr 70px 90px 1fr" }}
          >
            <span className="name mono">{d.id}</span>
            <span className="dim">{d.model}</span>
            <span className="dim">{d.kind}</span>
            <span>
              <span
                className={`pill ${d.state === "空闲" ? "done" : d.state === "占用" ? "running" : "queued"}`}
              >
                <span className="dot" />
                {d.state}
              </span>
            </span>
            <span className="dim mono" style={{ fontSize: 10.5 }}>
              {d.holder}
            </span>
          </div>
        ))}
      </div>

      <p
        style={{
          marginTop: 12,
          fontSize: 10.5,
          color: "var(--muted)",
        }}
      >
        租约申请、释放与真机安全联锁在管理面接入后启用；当前页面用于核对设备与占用关系。
      </p>
    </div>
  );
}
