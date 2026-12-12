import { useState } from "react";
import { LOGO_SRC, BRAND_NAME } from "../constants/brand";

// شاشة تحميل بهوية Unifra: لوجو في المنتصف بنبض هادي + مؤشر تحميل رفيع + نص عربي (RTL).
// مكوّن عرض فقط — لا يعتمد على أي بيانات أو منطق دخول/جلب.
export function SplashScreen({ message = "جاري تجهيز مساحة العمل..." }) {
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <div className="splash" role="status" aria-live="polite" dir="rtl">
      <div className="splash-inner">
        <div className="splash-logo-wrap">
          {logoFailed ? (
            <span className="splash-wordmark">{BRAND_NAME}</span>
          ) : (
            <img
              className="splash-logo"
              src={LOGO_SRC}
              alt={BRAND_NAME}
              draggable="false"
              onError={() => setLogoFailed(true)}
            />
          )}
        </div>
        <div className="splash-text">{message}</div>
        <div className="splash-bar" aria-hidden="true">
          <div className="splash-bar-fill" />
        </div>
      </div>
    </div>
  );
}
