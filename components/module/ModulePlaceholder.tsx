export type PlaceholderCard = {
  title: string;
  desc: string;
};

export default function ModulePlaceholder({
  title,
  desc,
  cards,
}: {
  title: string;
  desc: string;
  cards: PlaceholderCard[];
}) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>{title}</h1>
        <p>{desc}</p>
      </div>
      <div className="ph-intro">
        <span>模块骨架已就位 · 复用同一外壳、面板与权限体系</span>
      </div>
      <div className="ph-grid">
        {cards.map((c) => (
          <div className="ph-card" key={c.title}>
            <b>{c.title}</b>
            <div className="skel w70" />
            <div className="skel" />
            <div className="skel w45" />
            <em>{c.desc}</em>
          </div>
        ))}
      </div>
    </div>
  );
}
