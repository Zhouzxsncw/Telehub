"use client";

import type { CSSProperties } from "react";
import WalletWidget from "@/components/wallet/WalletWidget";
import { FEATURES } from "@/lib/features";
import {
  BILLING_MIN_MINUTES,
  COMPUTE_PLANS,
  REAL_ROBOTS,
  RUNTIME_FEE_PER_HOUR,
  RUNTIME_IMAGES,
} from "@/lib/mock";
import { useCredits } from "@/lib/wallet";

export default function RealRental({
  serverId,
  robotId,
  imageTag,
  agreed,
  onServer,
  onRobot,
  onImage,
  onAgree,
  onStart,
}: {
  serverId: string;
  robotId: string;
  imageTag: string;
  agreed: boolean;
  onServer: (id: string) => void;
  onRobot: (id: string) => void;
  onImage: (tag: string) => void;
  onAgree: (v: boolean) => void;
  onStart: () => void;
}) {
  const credits = useCredits();
  const server = COMPUTE_PLANS.find((s) => s.id === serverId) ?? COMPUTE_PLANS[0];
  const robot = REAL_ROBOTS.find((r) => r.id === robotId) ?? REAL_ROBOTS[0];
  const rate = server.pricePerHour + robot.pricePerHour + RUNTIME_FEE_PER_HOUR;
  const minCost = (rate * BILLING_MIN_MINUTES) / 60;
  const enough = !FEATURES.billing || credits >= minCost;
  const ready = Boolean(server && robot && imageTag && agreed && enough);

  const columns =
    1 + (FEATURES.computePlanPicker ? 1 : 0) + (FEATURES.runtimeImagePicker ? 1 : 0);
  let step = 0;

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        租赁真机会话
        <span className="sp">
          {FEATURES.billing ? "确认配置与计费 · 就绪后才展示相机" : "选择工位 · 就绪后才展示相机"}
        </span>
      </div>

      <div className="panel-body">
        <div
          className="rental-grid"
          style={{ "--rental-cols": columns } as CSSProperties}
        >
          {FEATURES.computePlanPicker && (
            <div className="rental-col">
              <p className="section-label">{++step} · 算力（B 端）</p>
              <div className="pick-stack">
                {COMPUTE_PLANS.map((plan) => (
                  <button
                    key={plan.id}
                    type="button"
                    className={`pick-card${plan.id === serverId ? " active" : ""}`}
                    onClick={() => onServer(plan.id)}
                  >
                    <b>{plan.name}</b>
                    <span>
                      {plan.vram}
                      {FEATURES.billing && ` · ${plan.pricePerHour} 积分/h`}
                    </span>
                    <span className={plan.queue ? "pick-warn" : "pick-ok"}>
                      {plan.queue ? `排队 ${plan.queue}` : "空闲"}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="rental-col">
            <p className="section-label">
              {++step} · {FEATURES.computePlanPicker ? "机器人" : "工位（机器人 + 场景 + 全景）"}
            </p>
            <div className="pick-stack">
              {REAL_ROBOTS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`pick-card${item.id === robotId ? " active" : ""}`}
                  onClick={() => onRobot(item.id)}
                >
                  <b>{item.id}</b>
                  <span>
                    {item.model} · {item.scene} · {item.location}
                  </span>
                  <span>
                    {FEATURES.billing && `${item.pricePerHour} 积分/h · `}
                    <em className={item.queue ? "pick-warn" : "pick-ok"}>
                      {item.queue ? `排队 ${item.queue}` : "空闲"}
                    </em>
                  </span>
                </button>
              ))}
            </div>
          </div>

          {FEATURES.runtimeImagePicker && (
            <div className="rental-col">
              <p className="section-label">{++step} · 运行时镜像</p>
              <div className="pick-stack">
                {RUNTIME_IMAGES.map((image) => (
                  <button
                    key={image.tag}
                    type="button"
                    className={`pick-card${image.tag === imageTag ? " active" : ""}`}
                    onClick={() => onImage(image.tag)}
                  >
                    <b className="mono" style={{ fontSize: 10.5 }}>
                      {image.tag}
                    </b>
                    <span>{image.note}</span>
                  </button>
                ))}
              </div>
              <p className="prepare-note">
                镜像由 B 端拉取；基础镜像已含 tongrobot bridge（内网），无需公开。
              </p>
            </div>
          )}

          <aside className="rental-summary">
            {FEATURES.billing ? (
              <>
                <p className="section-label">费用确认</p>
                <div className="kv">
                  {FEATURES.computePlanPicker && (
                    <>
                      <span>算力</span>
                      <b className="mono">{server.pricePerHour} 积分/h</b>
                    </>
                  )}
                  <span>机器人</span>
                  <b className="mono">{robot.pricePerHour} 积分/h</b>
                  <span>运行时 / 存储</span>
                  <b className="mono">{RUNTIME_FEE_PER_HOUR} 积分/h</b>
                  <span>合计</span>
                  <b className="mono accent">{rate} 积分/h</b>
                  <span>最低计费</span>
                  <b>{BILLING_MIN_MINUTES} 分钟</b>
                  <span>预计起步</span>
                  <b className="mono">{minCost.toFixed(2)} 积分</b>
                  <span>积分余额</span>
                  <b className="mono">{credits.toFixed(2)}</b>
                </div>

                {!enough && (
                  <p className="wallet-warn">
                    积分不足：起步需 {minCost.toFixed(2)} 积分。充值比例 1 元 = 1 积分。
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="section-label">租赁确认</p>
                <div className="kv">
                  <span>工位</span>
                  <b className="mono">{robot.id}</b>
                  <span>场景</span>
                  <b>{robot.scene}</b>
                  <span>位置</span>
                  <b>{robot.location}</b>
                  <span>状态</span>
                  <b className={robot.queue ? "pick-warn" : "pick-ok"}>
                    {robot.queue ? `排队 ${robot.queue}` : "空闲"}
                  </b>
                  <span>互斥占用</span>
                  <b>机器人 · 场景 · 全景 · 边缘</b>
                </div>
              </>
            )}

            <label className="agree">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => onAgree(e.target.checked)}
              />
              {FEATURES.billing
                ? "已阅读计费规则与安全条款：软急停为 best-effort，不替代硬件急停。"
                : "已阅读安全条款：软急停为 best-effort，不替代硬件急停；操作前确认现场安全。"}
            </label>

            <p className="prepare-note">
              {FEATURES.billing
                ? "启动后进入排队 / 分配 / 连设备，就绪后开始按积分计费并展示相机与租赁确认。"
                : "启动后进入排队 / 分配 / 连设备，就绪后展示第一人称与全景相机。"}
            </p>

            <div className="wallet-cta">
              {FEATURES.billing && <WalletWidget variant="button" label="充值积分" />}
              <button
                type="button"
                className="btn primary"
                style={{ flex: 1 }}
                onClick={onStart}
                disabled={!ready}
              >
                确认租赁并启动
              </button>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
