import { BRAND_NAME, LOGO_SRC } from "../../constants/brand";

export function AuthLayout({ title, subtitle, children }) {
  return (
    <div className="login-page">
      <div className="login-shell">
        <div className="login-brand">
          <div className="login-logo-wrap">
            <img className="login-logo" src={LOGO_SRC} alt={BRAND_NAME} draggable="false" />
          </div>
          <div className="login-brand-text">
            <div className="login-brand-name">{BRAND_NAME}</div>
            <div className="login-brand-tagline">نظام إدارة موارد المصانع</div>
          </div>
        </div>
        <div className="login-panel">
          <h1 className="login-title">{title}</h1>
          <p className="login-subtitle">{subtitle}</p>
          {children}
        </div>
      </div>
    </div>
  );
}

export function Field({ id, label, ...input }) {
  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...input} />
    </div>
  );
}
