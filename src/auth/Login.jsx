import { useState } from "react";
import { sb } from "../services/supabaseClient";
import { LOGO_SRC, BRAND_NAME } from "../constants/brand";

export function Login({ onLogin }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false); // عرض فقط: إظهار/إخفاء كلمة المرور
  const [logoFailed, setLogoFailed] = useState(false);

  const handleSignIn = async () => {
    setError("");
    setLoading(true);
    const { data, error } = await sb.auth.signInWithPassword({
      email,
      password,
    });
    setLoading(false);
    if (error) {
      setError("بيانات الدخول غير صحيحة");
      return;
    }
    onLogin(data.session);
  };
  return (
    <div className="login-page">
      <div className="login-shell">
        <div className="login-brand">
          <div className="login-logo-wrap">
            {logoFailed ? (
              <span className="login-wordmark">{BRAND_NAME}</span>
            ) : (
              <img
                className="login-logo"
                src={LOGO_SRC}
                alt={BRAND_NAME}
                draggable="false"
                onError={() => setLogoFailed(true)}
              />
            )}
          </div>
          <div className="login-brand-text">
            <div className="login-brand-name">{BRAND_NAME}</div>
            <div className="login-brand-tagline">نظام إدارة موارد المصانع</div>
          </div>
        </div>

        <div className="login-panel">
          <h1 className="login-title">تسجيل الدخول</h1>
          <p className="login-subtitle">ادخل بياناتك للمتابعة إلى مساحة العمل</p>

          <div className="form-group">
            <label htmlFor="login-email">البريد الإلكتروني</label>
            <input
              id="login-email"
              className="login-input-ltr"
              type="email"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSignIn()}
            />
          </div>
          <div className="form-group">
            <label htmlFor="login-password">كلمة المرور</label>
            <div className="login-password-wrap">
              <input
                id="login-password"
                className="login-input-ltr"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSignIn()}
              />
              <button
                type="button"
                className="login-eye"
                aria-label={showPassword ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? "🙈" : "👁️"}
              </button>
            </div>
          </div>
          {error && (
            <div className="alert alert-danger login-alert" role="alert">
              {error}
            </div>
          )}
          <button
            className="btn btn-primary btn-lg btn-block login-submit"
            disabled={loading}
            onClick={handleSignIn}
          >
            {loading ? "جاري التحميل..." : "تسجيل الدخول"}
          </button>
          <div className="login-footer">
            © {new Date().getFullYear()} Unifra ERP System — جميع الحقوق محفوظة
          </div>
        </div>
      </div>
    </div>
  );
}
