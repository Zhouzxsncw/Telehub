import Link from "next/link";
import WasmSimulator from "@/components/sim/WasmSimulator";

export default function SandboxPage() {
  return (
    <div className="page page-fill">
      <div className="page-head">
        <h1>本地沙盒 (WASM)</h1>
        <p>浏览器离线 MuJoCo + ONNX 沙盒，免排队、零算力消耗</p>
        <div className="sp">
          <Link className="btn" href="/m/guide?tab=local-policy">
            适配契约
          </Link>
          <Link className="btn" href="/dev/gamepad">
            手柄调试
          </Link>
          <Link className="btn" href="/m/assets">
            资产库
          </Link>
          <span className="chip ok">
            <span className="dot" />
            纯本地离线运行
          </span>
        </div>
      </div>

      <WasmSimulator />
    </div>
  );
}
