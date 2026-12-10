import ModulePlaceholder from "@/components/module/ModulePlaceholder";

export default function SettingsPage() {
  return (
    <ModulePlaceholder
      title="设置"
      cards={[
        { title: "用户与角色" },
        { title: "令牌策略" },
        { title: "审计日志" },
        { title: "系统信息" },
      ]}
    />
  );
}