import { useState } from "react";
import { sb } from "../../services/supabaseClient";
import { AuthLayout, Field } from "./AuthLayout";

export function RecoveryCodeScreen({ code }) {
  const [saved, setSaved] = useState(false);
  return (
    <AuthLayout
      title="كود استرجاع المالك"
      subtitle="يظهر مرة واحدة فقط — اكتبه على ورقة واحفظه بعيدًا عن الجهاز"
    >
      <p dir="ltr" style={{ fontSize: 20, fontWeight: 700, textAlign: "center", userSelect: "all" }}>
        {code}
      </p>
      <label style={{ display: "flex", gap: 8, margin: "16px 0" }}>
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        حفظت الكود في مكان آمن
      </label>
      <button
        className="btn btn-primary btn-lg btn-block"
        disabled={!saved}
        onClick={() => sb.auth.acknowledgeRecovery()}
      >
        متابعة
      </button>
    </AuthLayout>
  );
}

export function RecoverAccount({ onBack }) {
  const [form, setForm] = useState({ email: "", code: "", password: "", confirm: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const field = (key, label, type = "text") => (
    <Field
      id={`recover-${key}`}
      label={label}
      type={type}
      className="login-input-ltr"
      autoComplete="off"
      value={form[key]}
      onChange={(e) => setForm({ ...form, [key]: e.target.value })}
    />
  );

  const submit = async (event) => {
    event.preventDefault();
    if (form.password !== form.confirm) return setError("تأكيد كلمة المرور غير مطابق");
    setError("");
    setBusy(true);
    try {
      await sb.auth.recoverOwner(form);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="استرجاع حساب المالك" subtitle="استخدم كود الاسترجاع لتعيين كلمة مرور جديدة">
      <form onSubmit={submit}>
        {field("email", "اسم المستخدم أو البريد")}
        {field("code", "كود الاسترجاع")}
        {field("password", "كلمة المرور أو PIN الجديد", "password")}
        {field("confirm", "تأكيد كلمة المرور", "password")}
        {error && (
          <div className="alert alert-danger login-alert" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary btn-lg btn-block login-submit" disabled={busy}>
          {busy ? "جاري التحقق..." : "تعيين كلمة المرور"}
        </button>
        <button type="button" className="btn btn-secondary btn-block" onClick={onBack}>
          رجوع
        </button>
      </form>
    </AuthLayout>
  );
}
