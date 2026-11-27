import ModulePlaceholder from "@/components/module/ModulePlaceholder";

export default function SettingsPage() {
  return (
    <ModulePlaceholder
      title="设置"
      desc="用户、令牌与审计"
      cards={[
        { title: "用户与角色", desc: "admin / operator / viewer，按模块授权" },
        { title: "令牌策略", desc: "控制令牌时效、签发范围与轮换" },
        { title: "审计日志", desc: "登录、接管、急停与任务终止的完整记录" },
        { title: "系统信息", desc: "契约版本、网关地址与环境标识" },
      ]}
    />
  );
}
