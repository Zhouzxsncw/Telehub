import { useEffect, useRef, useState } from "react";

export type GamepadState = {
  connected: boolean;
  id: string;
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
};

const EMPTY: GamepadState = {
  connected: false,
  id: "",
  axes: [0, 0, 0, 0],
  buttons: [],
};

export function useGamepad(pollMs = 120): GamepadState {
  const [state, setState] = useState<GamepadState>(EMPTY);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const read = () => {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = Array.from(pads).find((p): p is Gamepad => !!p && p.connected);
      if (!pad) {
        setState((prev) => (prev.connected ? EMPTY : prev));
        return;
      }
      setState({
        connected: true,
        id: pad.id,
        axes: Array.from(pad.axes),
        buttons: Array.from(pad.buttons).map((b) => ({ pressed: b.pressed, value: b.value })),
      });
    };

    read();
    timer = setInterval(read, pollMs);
    const onConnect = () => read();
    window.addEventListener("gamepadconnected", onConnect);
    window.addEventListener("gamepaddisconnected", onConnect);
    return () => {
      if (timer) clearInterval(timer);
      window.removeEventListener("gamepadconnected", onConnect);
      window.removeEventListener("gamepaddisconnected", onConnect);
    };
  }, [pollMs]);

  return state;
}
