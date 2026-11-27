import { FEATURES } from "./features";

export type ModuleId =
  | "teleop"
  | "collect"
  | "eval"
  | "assets"
  | "tasks"
  | "devices"
  | "settings";

export type PlatformModule = {
  id: ModuleId;
  label: string;
  href: string;
};

export const MODULES: PlatformModule[] = [
  { id: "teleop", label: "遥操", href: "/m/teleop" },
  ...(FEATURES.dataPages
    ? [
        { id: "collect" as const, label: "数采", href: "/m/collect" },
        { id: "eval" as const, label: "评测", href: "/m/eval" },
      ]
    : []),
  { id: "assets", label: "资产", href: "/m/assets" },
  { id: "tasks", label: "任务", href: "/m/tasks" },
  { id: "devices", label: "工位", href: "/m/devices" },
];

export const SYSTEM_MODULES: PlatformModule[] = [
  { id: "settings", label: "设置", href: "/m/settings" },
];

export function moduleForPath(pathname: string): PlatformModule | undefined {
  return [...MODULES, ...SYSTEM_MODULES]
    .filter((m) => pathname === m.href || pathname.startsWith(m.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0];
}
