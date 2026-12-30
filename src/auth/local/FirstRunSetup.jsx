import { useState } from "react";
import { RestoreButton } from "../../features/backup/RestoreButton";
import { sb } from "../../services/supabaseClient";
import { AuthLayout, Field } from "./AuthLayout";
import { APP_VERSION } from "../../constants/version";
import { ImportFromCloud } from "./ImportFromCloud";

const EMPTY = { org: "", phone: "", address: "", full_name: "", email: "", password: "", confirm: "" };

export function FirstRunSetup() {
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);

  const field = (key, label, type = "text", autoComplete = "off") => (
    <Field
      id={`setup-${key}`}
      label={label}
      type={type}
      autoComplete={autoComplete}
      value={form[key]}
      onChange={(e) => setForm({ ...form, [key]: e.target.value })}
    />
  );

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    if (form.password !== form.confirm) return setError("تأكيد كلمة المرور غير مطابق");
    setSaving(true);
    try {
      await sb.auth.setupOwner({
        organization: { name: form.org, phone: form.phone, address: form.address },
        owner: form,
      });
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  };

  if (importing) return <ImportFromCloud onBack={() => setImporting(false)} />;

  return (
    <AuthLayout title="إعداد النظام لأول مرة" subtitle="بيانات المنشأة وحساب المالك">
      <form onSubmit={submit}>
        {field("org", "اسم المنشأة *")}
        {field("phone", "التليفون", "tel")}
        {field("address", "العنوان")}
        {field("full_name", "اسم المالك *", "text", "name")}
        {field("email", "اسم المستخدم أو البريد *", "text", "username")}
        {field("password", "كلمة المرور أو PIN *", "password", "new-password")}
        {field("confirm", "تأكيد كلمة المرور *", "password", "new-password")}
        {error && (
          <div className="alert alert-danger login-alert" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary btn-lg btn-block login-submit" disabled={saving}>
          {saving ? "جاري الإعداد..." : "إنشاء الحساب والبدء"}
        </button>
      </form>
      <p style={{ marginTop: 16 }}>عندك نسخة احتياطية من جهاز سابق؟</p>
      <RestoreButton className="btn btn-secondary btn-block" onError={setError} />
      <button type="button" className="btn btn-secondary btn-block" onClick={() => setImporting(true)}>
        استيراد من النظام القديم (Supabase)
      </button>
      <p style={{ marginTop: 12, fontSize: 12, opacity: 0.6 }}>إصدار {APP_VERSION}</p>
    </AuthLayout>
  );
}
