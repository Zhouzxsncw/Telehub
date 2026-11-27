export default function Robot({ small = false }: { small?: boolean }) {
  return (
    <div
      className="robot"
      style={small ? { width: 58, height: 102, bottom: "22%" } : undefined}
    >
      <div className="shadow" />
      <div className="glow" />
      <b className="hd" />
      <b className="nk" />
      <span className="eye" />
      <b className="tr" />
      <b className="la" />
      <b className="ra" />
      <b className="ll" />
      <b className="rl" />
    </div>
  );
}
