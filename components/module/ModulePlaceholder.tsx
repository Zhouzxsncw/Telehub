export type PlaceholderCard = {
  title: string;
};

export default function ModulePlaceholder({
  title,
  cards,
}: {
  title: string;
  cards: PlaceholderCard[];
}) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <div className="ph-grid">
        {cards.map((c) => (
          <div className="ph-card" key={c.title}>
            <b>{c.title}</b>
            <div className="skel w70" />
            <div className="skel" />
            <div className="skel w45" />
          </div>
        ))}
      </div>
    </div>
  );
}