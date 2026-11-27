import { BASE_IMAGES } from "@/lib/mock";
import Link from "next/link";

export default function ImagesPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1>基础镜像</h1>
        <p>由平台维护，用户只读 · 用户的代码与模型在构建时叠加</p>
        <div className="sp">
          <Link className="btn" href="/m/tasks">
            返回任务
          </Link>
        </div>
      </div>

      <div className="table">
        <div
          className="tr head"
          style={{ gridTemplateColumns: "1.2fr 1fr 1fr 70px 80px" }}
        >
          <span>镜像</span>
          <span>内容</span>
          <span>依赖</span>
          <span>大小</span>
          <span>状态</span>
        </div>
        {BASE_IMAGES.map((img) => (
          <div
            key={img.tag}
            className="tr"
            style={{ gridTemplateColumns: "1.2fr 1fr 1fr 70px 80px" }}
          >
            <span className="name mono" style={{ fontSize: 11 }}>
              {img.tag}
            </span>
            <span className="dim">{img.content}</span>
            <span className="dim">{img.deps}</span>
            <span className="dim mono">{img.size}</span>
            <span>
              <span className={`pill ${img.channel === "stable" ? "done" : "queued"}`}>
                <span className="dot" />
                {img.channel === "stable" ? "稳定版" : "预发布"}
              </span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
