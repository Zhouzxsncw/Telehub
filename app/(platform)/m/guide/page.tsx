import { Suspense } from "react";
import PlatformGuideView from "@/components/guide/PlatformGuideView";

export default function GuidePage() {
  return (
    <Suspense
      fallback={
        <div className="page">
          <div style={{ color: "var(--muted)", fontSize: 13 }}>正在加载平台使用指南…</div>
        </div>
      }
    >
      <PlatformGuideView />
    </Suspense>
  );
}
