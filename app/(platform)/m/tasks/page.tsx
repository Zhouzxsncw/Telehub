import Link from "next/link";
import TaskTable from "@/components/tasks/TaskTable";

export default function TasksPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1>任务</h1>
        <p>运行提交、监控与产物 · 策略在 B 端 GPU 执行</p>
        <div className="sp">
          <Link className="btn" href="/m/tasks/images">
            基础镜像
          </Link>
        </div>
      </div>
      <TaskTable />
    </div>
  );
}
