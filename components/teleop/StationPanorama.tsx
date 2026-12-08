"use client";

import { useEffect, useRef, useState } from "react";
import { getWsBase } from "@/lib/api/client";
import { playJpegWs } from "@/lib/media/jpegWs";
import { playWhep } from "@/lib/media/whep";

type Status = "connecting" | "live" | "error";
type Props = {
  stationId: string;
  whepUrl?: string | null;
  onStatus?: (state: Status, error?: string) => void;
};

export default function StationPanorama({ stationId, whepUrl, onStatus }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<Status>("connecting");
  useEffect(() => {
    let closed = false;
    let stop: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout>;
    const report = (state: Status) => {
      if (closed) return;
      setStatus(state);
      onStatus?.(state, state === "error" ? "L515 全景相机不可用" : undefined);
      if (state === "error") {
        clearTimeout(retry);
        retry = setTimeout(connect, 5000);
      }
    };
    function connect() {
      stop?.();
      if (whepUrl && video.current) {
        void playWhep({ url: whepUrl, label: "L515", video: video.current, onStatus: report })
          .then(handle => { if (closed) handle.close(); else stop = handle.close; })
          .catch(() => report("error"));
      } else if (canvas.current) {
        stop = playJpegWs({
          url: `${getWsBase()}/ws/stations/${encodeURIComponent(stationId)}/panorama`,
          canvas: canvas.current, onStatus: report, legacyFallback: false,
        }).close;
      }
    }
    connect();
    return () => { closed = true; clearTimeout(retry); stop?.(); };
  }, [stationId, whepUrl, onStatus]);

  return <>
    {whepUrl ? <video className="media-video" ref={video} muted autoPlay playsInline />
      : <canvas className="media-video" ref={canvas} />}
    <div className="cam-label">工位全景 · L515{status === "live" ? "" :
      status === "error" ? " · 相机离线，正在重连" : " · 连接中"}</div>
  </>;
}
