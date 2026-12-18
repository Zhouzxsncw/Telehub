import Link from "next/link";
import SandboxSwitch from "@/components/sim/SandboxSwitch";

export default function SandboxPage() {
  return (
    <div className="page page-fill">
      <div className="page-head">
        <h1>本地沙盒 (Local Sandbox)</h1>
        <div className="sp">
          <Link className="btn" href="/m/guide?tab=local-service">
            适配契约
          </Link>
          <Link className="btn" href="/dev/gamepad">
            手柄调试
          </Link>
          <Link className="btn" href="/m/assets">
            资产库
          </Link>
        </div>
      </div>

      <SandboxSwitch />
    </div>
  );
}
