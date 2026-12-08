import { redirect } from "next/navigation";

export default async function LegacyTeleopRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const route = typeof params.route === "string" ? params.route : undefined;
  const station = typeof params.station === "string" ? params.station : undefined;
  const asset =
    typeof params.asset === "string"
      ? params.asset
      : typeof params.bundle === "string"
        ? params.bundle
        : typeof params.scene === "string"
          ? params.scene
          : undefined;

  if (route === "practice") {
    const qs = asset ? `?asset=${encodeURIComponent(asset)}` : "";
    redirect(`/m/sandbox${qs}`);
  }

  const next = new URLSearchParams();
  if (route === "sim" || route === "real") next.set("route", route);
  if (station) next.set("station", station);
  const query = next.toString();
  redirect(`/m/workspace${query ? `?${query}` : ""}`);
}
