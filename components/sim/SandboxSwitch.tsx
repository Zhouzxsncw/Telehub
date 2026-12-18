"use client";

import { useEffect, useState } from "react";
import WasmSimulator from "./WasmSimulator";
import LocalGpuView from "./LocalGpuView";
import SandboxLive from "./SandboxLive";
import { useSandbox } from "./useSandbox";
import "./sandbox.css";

export default function SandboxSwitch() {
  const [origin, setOrigin] = useState("");
  const [offline, setOffline] = useState(false);
  const [host, setHost] = useState("http://127.0.0.1");
  const [port, setPort] = useState("15560");
  const [endpoint, setEndpoint] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const live = useSandbox(endpoint);
  useEffect(() => {
    setOrigin(location.origin);
    try {
      const saved = localStorage.getItem("telehub_local_gpu_url");
      if (!saved) return;
      const url = new URL(saved);
      setHost(url.protocol + "//" + url.hostname);
      setPort(url.port || (url.protocol === "https:" ? "443" : "80"));
      setAdvanced(true);
    } catch { /* 使用默认地址 */ }
  }, []);
  function connect() {
    try {
      const url = new URL(host.includes("://") ? host : "http://" + host);
      if (!["http:", "https:"].includes(url.protocol) || url.pathname !== "/" ||
          url.username || url.password || url.search || url.hash || !/^\d+$/.test(port) ||
          Number(port) < 1 || Number(port) > 65535) throw new Error();
      if (location.protocol === "https:" && url.protocol !== "https:" &&
          !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        return live.setError("HTTPS 页面访问远程服务需要 HTTPS / WSS");
      }
      url.port = port;
      setEndpoint(url.origin);
      try { localStorage.setItem("telehub_local_gpu_url", url.origin); } catch {}
    } catch { live.setError("请检查服务地址及端口（1–65535）"); }
  }
  if (offline) return <WasmSimulator onBack={() => setOffline(false)} />;
  return <section className="sb-shell">
    <form className="sb-strip sb-connect" onSubmit={e => {
      e.preventDefault();
      if (endpoint) setEndpoint(""); else connect();
    }}>
      <button type="button" className="btn" aria-label="编辑服务地址" title="编辑服务地址" disabled={!!endpoint} onClick={() => setAdvanced(!advanced)}>
        {advanced ? "收起地址" : host}
      </button>
      {advanced && <input aria-label="服务地址" disabled={!!endpoint} value={host} onChange={e => setHost(e.target.value)} />}
      <label>端口 <input aria-label="服务端口" size={6} inputMode="numeric" value={port}
        disabled={!!endpoint} onChange={e => setPort(e.target.value)} /></label>
      <button type="submit" className="btn primary">{endpoint ? "断开" : "连接"}</button>
      <strong data-online={!!live.manifest}>{live.status}</strong>
      <span className="sb-spacer" />
      <a className="btn" href="/api/sandbox-sdk" download>下载接入示例</a>
      <button className="btn" type="button" onClick={() => { setEndpoint(""); setOffline(true); }}>浏览器离线运行</button>
    </form>
    {live.error && <div className="sb-error" role="alert">{live.error}</div>}
    {endpoint && live.legacy ? <LocalGpuView endpoint={endpoint} /> :
      endpoint && live.manifest ? <SandboxLive key={live.manifest.session} {...live} endpoint={endpoint} manifest={live.manifest} /> :
      <div className="sb-empty">
        <div>
          <small>TELEHUB / LOCAL SANDBOX</small>
          <h2>{endpoint ? live.status : "连接你的仿真服务"}</h2>
          <p>{endpoint ? "目标 " + endpoint + " · 请检查服务、端口及允许的网页来源。" :
            "填写本地服务端口并连接。画面、操作按键和模型状态将自动载入。"}</p>
          <p>首次使用可下载接入示例，解压后在终端运行</p>
          <pre>python -m pip install -r requirements.txt{"\n"}python telehub_server.py --port {port || "15560"}{origin ? " --origin " + origin : ""}</pre>
          <p>已有场景包或 ONNX 策略？选择「浏览器离线运行」即可直接加载。</p>
        </div>
      </div>}
  </section>;
}
