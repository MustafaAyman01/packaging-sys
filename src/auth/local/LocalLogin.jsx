import { useEffect, useState } from "react";
import { ROLE_LABELS } from "../../constants/labels";
import { db } from "../../db";
import { sb } from "../../services/supabaseClient";
import { AuthLayout, Field } from "./AuthLayout";
import { RecoverAccount } from "./RecoveryScreens";

export function LocalLogin() {
  const [users, setUsers] = useState([]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [recovering, setRecovering] = useState(false);

  useEffect(() => {
    db.profiles.toArray().then((rows) => setUsers(rows.filter((u) => u.is_active)));
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    setLoading(true);
    const result = await sb.auth.signInWithPassword({ email, password });
    if (result.error) {
      setError(result.error.message);
      setLoading(false);
    }
  };

  if (recovering) return <RecoverAccount onBack={() => setRecovering(false)} />;

  return (
    <AuthLayout title="تسجيل الدخول" subtitle="اختر المستخدم أو اكتب اسمه">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {users.map((u) => (
          <button
            key={u.id}
            type="button"
            className={`btn btn-sm ${email === u.email ? "btn-primary" : "btn-secondary"}`}
            onClick={() => {
              setEmail(u.email);
              setPassword("");
              setError("");
            }}
          >
            {u.full_name} · {ROLE_LABELS[u.role] || u.role}
          </button>
        ))}
      </div>
      <form onSubmit={submit}>
        <Field
          id="login-user"
          label="اسم المستخدم أو البريد"
          className="login-input-ltr"
          autoComplete="username"
          autoCapitalize="none"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          id="login-secret"
          label="كلمة المرور أو PIN"
          className="login-input-ltr"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <div className="alert alert-danger login-alert" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary btn-lg btn-block login-submit" disabled={loading}>
          {loading ? "جاري التحقق..." : "دخول"}
        </button>
        <button type="button" className="btn btn-secondary btn-block" onClick={() => setRecovering(true)}>
          المالك نسي كلمة المرور؟
        </button>
      </form>
    </AuthLayout>
  );
}
