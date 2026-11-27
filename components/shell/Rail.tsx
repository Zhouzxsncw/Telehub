"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  MODULES,
  SYSTEM_MODULES,
  moduleForPath,
  type PlatformModule,
} from "@/lib/modules";
import { ModuleIcon } from "./icons";

function Items({
  items,
  active,
}: {
  items: PlatformModule[];
  active?: string;
}) {
  return (
    <>
      {items.map((m) => (
        <Link
          key={m.id}
          href={m.href}
          className={`rail-item${active === m.id ? " active" : ""}`}
          title={m.label}
        >
          <ModuleIcon id={m.id} />
          <span>{m.label}</span>
        </Link>
      ))}
    </>
  );
}

export default function Rail() {
  const pathname = usePathname();
  const active = moduleForPath(pathname)?.id;

  return (
    <aside className="rail">
      <Items items={MODULES} active={active} />
      <div className="rail-spacer" />
      <Items items={SYSTEM_MODULES} active={active} />
    </aside>
  );
}
