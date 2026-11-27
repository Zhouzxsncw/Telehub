"use client";

export type RunMode = "sim" | "real";

export default function ModeSwitch({
  value,
  onChange,
}: {
  value: RunMode;
  onChange: (mode: RunMode) => void;
}) {
  return (
    <div className="seg mode-switch">
      <button
        className={value === "sim" ? "active" : ""}
        onClick={() => onChange("sim")}
        type="button"
      >
        仿真
      </button>
      <button
        className={value === "real" ? "active" : ""}
        onClick={() => onChange("real")}
        type="button"
      >
        真机
      </button>
    </div>
  );
}
