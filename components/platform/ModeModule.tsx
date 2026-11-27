"use client";

import { useState } from "react";
import ModeSwitch, { type RunMode } from "./ModeSwitch";

export type ModeCard = { title: string; desc: string };
export type ModeConfig = { note: string; cards: ModeCard[] };

export default function ModeModule({
  title,
  intro,
  sim,
  real,
}: {
  title: string;
  intro: string;
  sim: ModeConfig;
  real: ModeConfig;
}) {
  const [mode, setMode] = useState<RunMode>("sim");
  const cfg = mode === "sim" ? sim : real;

  return (
    <div className="page">
      <div className="page-head">
        <h1>{title}</h1>
        <p>{intro}</p>
        <div className="sp">
          <ModeSwitch value={mode} onChange={setMode} />
        </div>
      </div>
      <div className="ph-intro">
        <span>{cfg.note}</span>
      </div>
      <div className="ph-grid">
        {cfg.cards.map((card) => (
          <div className="ph-card" key={card.title}>
            <b>{card.title}</b>
            <div className="skel w70" />
            <div className="skel" />
            <div className="skel w45" />
            <em>{card.desc}</em>
          </div>
        ))}
      </div>
    </div>
  );
}
