import Link from "next/link";
import WasmSimulator from "@/components/sim/WasmSimulator";

export default function SandboxPage() {
  return (
    <div className="page page-fill">
      <div className="page-head">
        <h1>本地沙盒 (WASM)</h1>
        <p>纯浏览器本地物理仿真与 ONNX WBC 策略运行，零服务器消耗、不排队、断网可用</p>
        <div className="sp">
          <Link className="btn" href="/dev/gamepad">
            手柄调试
          </Link>
          <Link className="btn" href="/m/assets">
            资产与策略库
          </Link>
          <span className="chip ok">
            <span className="dot" />
            纯本地 WASM · 零算力占用
          </span>
        </div>
      </div>

      <WasmSimulator />
    </div>
  );
}
