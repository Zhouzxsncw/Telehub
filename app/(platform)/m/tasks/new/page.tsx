import Link from "next/link";
import SubmitForm from "@/components/tasks/SubmitForm";

export default function NewTaskPage() {
  return (
    <div className="page page-fill">
      <div className="page-head">
        <h1>提交任务</h1>
        <p>从基础镜像构建，或引用已有镜像 · 策略在 B 端 GPU 运行</p>
        <div className="sp">
          <Link className="btn" href="/m/tasks">
            返回列表
          </Link>
        </div>
      </div>
      <SubmitForm />
    </div>
  );
}
