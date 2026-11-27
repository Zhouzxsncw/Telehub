import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await getSession();
  if (session) redirect("/m/teleop");

  const { error } = await searchParams;

  return (
    <div className="login">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark">T</span>
          <div>
            <b>TeleHub</b>
            <small>云具身平台</small>
          </div>
        </div>

        <h1>登录控制台</h1>
        <p className="sub">遥操、任务提交与评测，统一入口。</p>

        {error && <p className="login-error">账号或密码不正确，请重试。</p>}

        <form className="login-form" action="/api/login" method="post">
          <label>
            账号
            <input
              name="username"
              autoComplete="username"
              placeholder="admin"
              defaultValue=""
              required
            />
          </label>
          <label>
            密码
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder="••••••"
              required
            />
          </label>
          <label>
            角色（演示）
            <select name="role" defaultValue="operator" className="input">
              <option value="operator">operator（可遥操）</option>
              <option value="admin">admin（管理员）</option>
              <option value="viewer">viewer（仅旁观只读）</option>
            </select>
          </label>
          <button type="submit">登录</button>
        </form>

        <div className="login-hint">
          演示账号 <code>admin</code> / <code>telehub</code>。生产环境将替换为
          Auth.js 凭据登录与角色校验。
        </div>
      </div>
    </div>
  );
}
