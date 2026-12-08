import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await getSession();
  if (session) redirect("/m/workspace");

  const { error } = await searchParams;

  return (
    <div className="login">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark">T</span>
          <div>
            <b>TeleHub v2.0</b>
            <small>云具身开发与 VLA 真机评测平台</small>
          </div>
        </div>

        <h1>登录控制台</h1>
        <p className="sub">统一多用户身份认证 · 云仿真并发池与真机工位排他调度</p>

        {error === "1" && <p className="login-error">账号或密码不正确，请重试。</p>}
        {error === "backend" && (
          <p className="login-error">
            无法连接 Platform A 鉴权服务（:8000）；请确认后端已启动，或使用默认管理员账号离线体验本地沙盒。
          </p>
        )}

        <form className="login-form" action="/api/login" method="post">
          <label>
            账号
            <input
              name="username"
              autoComplete="username"
              placeholder="admin / dev1 / op1"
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
          <button type="submit">登录</button>
        </form>

        <div className="login-hint">
          预置多用户测试账号（密码均为 <code>telehub</code>）：
          <br />
          <code>admin</code>（管理员） · <code>dev1</code>（开发者） · <code>op1</code>（遥操员） ·{" "}
          <code>viewer1</code>（只读）
        </div>
      </div>
    </div>
  );
}
