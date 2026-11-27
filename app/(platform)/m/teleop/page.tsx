import TeleopWorkspace from "@/components/teleop/TeleopWorkspace";
import { getSession } from "@/lib/session";

export default async function TeleopPage() {
  const session = await getSession();
  return <TeleopWorkspace role={session?.role ?? "operator"} />;
}
