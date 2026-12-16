export type ModuleId =
  | "sandbox"
  | "workspace"
  | "assets"
  | "stations"
  | "logs"
  | "guide"
  | "settings";

export type PlatformModule = {
  id: ModuleId;
  label: string;
  href: string;
};

export const MODULES: PlatformModule[] = [
  { id: "sandbox", label: "本地沙盒", href: "/m/sandbox" },
  { id: "workspace", label: "云端实验室", href: "/m/workspace" },
  { id: "assets", label: "资产与策略", href: "/m/assets" },
  { id: "stations", label: "工位调度", href: "/m/stations" },
  { id: "logs", label: "控制日志", href: "/m/logs" },
];

export const SYSTEM_MODULES: PlatformModule[] = [
  { id: "guide", label: "使用指南", href: "/m/guide" },
  { id: "settings", label: "设置", href: "/m/settings" },
];

export function moduleForPath(pathname: string): PlatformModule | undefined {
  if (pathname === "/m/teleop" || pathname.startsWith("/m/teleop/")) {
    return MODULES.find((m) => m.id === "workspace");
  }
  if (pathname === "/m/devices" || pathname.startsWith("/m/devices/")) {
    return MODULES.find((m) => m.id === "stations");
  }
  return [...MODULES, ...SYSTEM_MODULES]
    .filter((m) => pathname === m.href || pathname.startsWith(m.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0];
}
