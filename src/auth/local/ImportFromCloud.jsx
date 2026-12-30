import { useState } from "react";
import { connectCloud, readCloud } from "../../db/local/cloudImport";
import { sb } from "../../services/supabaseClient";
import { AuthLayout, Field } from "./AuthLayout";

export function ImportFromCloud({ onBack }) {
  const [form, setForm] = useState({
    url: import.meta.env.VITE_SUPABASE_URL || "",
    key: import.meta.env.VITE_SUPABASE_ANON_KEY || "",
    email: "",
    password: "",
  });
  const [found, setFound] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const field = (key, label, type = "text") => (
    <Field
      id={`import-${key}`}
      label={label}
      type={type}
      className="login-input-ltr"
      autoComplete="off"
      value={form[key]}
      onChange={(e) => setForm({ ...form, [key]: e.target.value })}
    />
  );

  const run = async (work) => {
    setError("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e.message || "حدث خطأ غير متوقع");
    }
    setBusy(false);
  };

  const connect = (event) => {
    event.preventDefault();
    return run(async () => {
      if (!navigator.onLine) throw new Error("الاستيراد يحتاج اتصالًا بالإنترنت لمرة واحدة");
      const client = await connectCloud(form.url, form.key);
      setFound(await readCloud(client, form));
    });
  };

  const confirm = () => run(() => sb.auth.importOrganization({ ...found, password: form.password }));

  if (found) {
    const { counts, organization } = found;
    return (
      <AuthLayout title={organization.name} subtitle="تم العثور على بيانات المنشأة القديمة">
        <ul>
          <li>{counts.products} منتج</li>
          <li>
            {counts.clients} عميل و{counts.suppliers} مورد
          </li>
          <li>{counts.invoices} فاتورة</li>
          <li>{counts.members} مستخدم</li>
        </ul>
        <p>
          ستدخل بنفس اسم المستخدم وكلمة المرور القديمة، وتقدر تغيّرها بعد الدخول من الإعدادات ← الملف الشخصي.
          باقي المستخدمين لازم تعيّن لهم كلمة مرور جديدة من الإعدادات.
        </p>
        {error && (
          <div className="alert alert-danger login-alert" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary btn-lg btn-block" disabled={busy} onClick={confirm}>
          {busy ? "جاري الاستيراد..." : "استيراد والمتابعة"}
        </button>
        <button type="button" className="btn btn-secondary btn-block" onClick={() => setFound(null)}>
          رجوع
        </button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="استيراد من النظام القديم" subtitle="سجّل دخول حساب المالك القديم لنقل بياناتك">
      <form onSubmit={connect}>
        {field("url", "رابط Supabase")}
        {field("key", "مفتاح anon")}
        {field("email", "اسم المستخدم أو البريد القديم")}
        {field("password", "كلمة المرور القديمة", "password")}
        {error && (
          <div className="alert alert-danger login-alert" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary btn-lg btn-block login-submit" disabled={busy}>
          {busy ? "جاري الاتصال..." : "تحقق"}
        </button>
        <button type="button" className="btn btn-secondary btn-block" onClick={onBack}>
          رجوع
        </button>
      </form>
    </AuthLayout>
  );
}
