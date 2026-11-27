"use client";

import { useState } from "react";
import { useInput } from "@/lib/input/useInput";
import { resetEstop, triggerEstop } from "@/lib/teleop/estop";
import { teleop, useTeleop } from "@/lib/teleop/store";

export default function Preflight({
  onPass,
  onCancel,
}: {
  onPass: () => void;
  onCancel: () => void;
}) {
  const store = useTeleop();
  const { snapshot } = useInput();
  const [estopTested, setEstopTested] = useState(false);
  const [testingEstop, setTestingEstop] = useState(false);
  const [sceneSafe, setSceneSafe] = useState(false);
  const [allowKeyboard, setAllowKeyboard] = useState(false);

  const isReal = store.hello?.backend === "real";
  const padOk = !!snapshot.pad?.connected || allowKeyboard;
  const rtt = store.links.browser_a.rttMs;
  const rttOk = rtt === null ? store.links.browser_a.health === "ok" : rtt < 150;
  const mediaOk = !isReal || (store.media.ego.status === "live" && store.media.panorama.status === "live");
  const fsm = store.state?.loco.fsm;
  const fsmOk = !fsm || fsm === "damp" || fsm === "stand";
  const hwOk = !store.state?.robot?.hardwareEstop;

  const allOk = padOk && rttOk && mediaOk && fsmOk && hwOk && estopTested && (!isReal || sceneSafe);

  const runEstopTest = async () => {
    setTestingEstop(true);
    try {
      await triggerEstop("ui");
      const ok = await resetEstop();
      if (ok) setEstopTested(true);
    } finally {
      setTestingEstop(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <span className="grip">
          <i />
          <i />
          <i />
          <i />
        </span>
        操作前预检 (Preflight)
        <span className="sp">全部通过后才允许使能控制</span>
      </div>
      <div className="panel-body">
        <div className="preflight-list">
          <div className={`pf-item${padOk ? " ok" : ""}`}>
            <span>{padOk ? "✓" : "○"}</span>
            <div>
              <b>输入设备</b>
              <p>
                {snapshot.pad?.connected
                  ? `已识别手柄：${snapshot.pad.id}`
                  : allowKeyboard
                    ? "已确认使用键盘模式（空格使能，WASD/QE 行走）"
                    : "未检测到手柄（按任意手柄按键唤醒，或切换键盘模式）"}
              </p>
            </div>
            {!snapshot.pad?.connected && !allowKeyboard && (
              <button type="button" className="btn" onClick={() => setAllowKeyboard(true)}>
                使用键盘
              </button>
            )}
          </div>

          <div className={`pf-item${rttOk ? " ok" : ""}`}>
            <span>{rttOk ? "✓" : "○"}</span>
            <div>
              <b>浏览器 ↔ A 链路</b>
              <p>RTT {rtt != null ? `${rtt} ms` : "已连接"}（要求 &lt; 150 ms）</p>
            </div>
          </div>

          {isReal && (
            <div className={`pf-item${mediaOk ? " ok" : ""}`}>
              <span>{mediaOk ? "✓" : "○"}</span>
              <div>
                <b>双路视频（第一人称 + 全景）</b>
                <p>
                  ego: {store.media.ego.status} · panorama: {store.media.panorama.status}
                </p>
              </div>
            </div>
          )}

          <div className={`pf-item${fsmOk && hwOk ? " ok" : ""}`}>
            <span>{fsmOk && hwOk ? "✓" : "○"}</span>
            <div>
              <b>机器人状态与硬件急停</b>
              <p>
                FSM: {fsm ?? "等待中"}（需为 damp/stand） · 硬件急停：{hwOk ? "正常" : "已触发"}
              </p>
            </div>
          </div>

          <div className={`pf-item${estopTested ? " ok" : ""}`}>
            <span>{estopTested ? "✓" : "○"}</span>
            <div>
              <b>急停全链路自测</b>
              <p>
                {estopTested
                  ? "已收到全链路急停回执并成功复位"
                  : "点击右侧按钮执行一次急停→回执→复位验证"}
              </p>
            </div>
            {!estopTested && (
              <button
                type="button"
                className="btn"
                disabled={testingEstop}
                onClick={() => void runEstopTest()}
              >
                {testingEstop ? "测试中…" : "执行自测"}
              </button>
            )}
          </div>

          {isReal && (
            <label className="agree" style={{ marginTop: 6 }}>
              <input
                type="checkbox"
                checked={sceneSafe}
                onChange={(e) => setSceneSafe(e.target.checked)}
              />
              已通过全景画面确认现场无人且机器人周围空间安全。
            </label>
          )}
        </div>

        <div className="form-actions" style={{ marginTop: 14 }}>
          <button type="button" className="btn" onClick={onCancel}>
            退出会话
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!allOk}
            onClick={() => {
              teleop.set({ preflightPassed: true });
              onPass();
            }}
          >
            通过预检，进入遥操
          </button>
        </div>
      </div>
    </section>
  );
}
