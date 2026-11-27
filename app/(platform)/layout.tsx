import { redirect } from "next/navigation";
import Rail from "@/components/shell/Rail";
import StatusBar from "@/components/shell/StatusBar";
import TopBar from "@/components/shell/TopBar";
import { getSession } from "@/lib/session";

export default async function PlatformLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  return (
    <div className="app">
      <TopBar user={session} />
      <div className="app-body">
        <Rail />
        <main className="main">{children}</main>
      </div>
      <StatusBar />
    </div>
  );
}
