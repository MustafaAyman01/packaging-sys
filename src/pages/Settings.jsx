import { useState, useEffect } from "react";
import { BackupPanel } from "../features/backup/BackupPanel";
import { sb, DEFAULT_FEATURES } from "../services/supabaseClient";
import { ASSIGNABLE_ROLES } from "../db/local/auth";
import { ROLE_LABELS } from "../constants/labels";
import {
  ACCESS_NONE,
  ACCESS_VIEW,
  ACCESS_EDIT,
  ACCESS_LABELS,
  VIEW_ONLY_PAGES,
  permsToMap,
} from "../utils/permissions";
import { t } from "../i18n";

export function Settings({ profile, toast, lang, navItemsAll }) {
  const [tab, setTab] = useState("profile");
  const [, setOrg] = useState(null);
  const [members, setMembers] = useState([]);
  const [permMember, setPermMember] = useState(null);
  const [permCustom, setPermCustom] = useState(false);
  const [permSelected, setPermSelected] = useState({});
  const [loading, setLoading] = useState(true);

  const [orgName, setOrgName] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [logoPreview, setLogoPreview] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [whatsappPhone, setWhatsappPhone] = useState("");
  const [taxNumber, setTaxNumber] = useState("");
  const [showAddress, setShowAddress] = useState(true);
  const [showPhone, setShowPhone] = useState(true);
  const [showWhatsapp, setShowWhatsapp] = useState(true);
  const [showTaxNumber, setShowTaxNumber] = useState(true);
  const [maxTotalPayables, setMaxTotalPayables] = useState("");
  const [newUserName, setNewUserName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState("cashier");
  const [addingUser, setAddingUser] = useState(false);
  const [myName, setMyName] = useState(profile?.full_name || "");
  const canManage = profile && (profile.role === "owner" || profile.role === "admin");
  const isOwner = profile?.role === "owner";
  const roleOptions = isOwner ? ["owner", ...ASSIGNABLE_ROLES] : ASSIGNABLE_ROLES;
  const canEdit = (m) => m.id !== profile.id && (isOwner || m.role !== "owner");
  const [flags, setFlags] = useState(DEFAULT_FEATURES);
  const [resetMember, setResetMember] = useState(null);
  const [resetSecret, setResetSecret] = useState("");
  const [currentSecret, setCurrentSecret] = useState("");
  const [nextSecret, setNextSecret] = useState("");
  const [codeSecret, setCodeSecret] = useState("");
  const regenerateCode = async () => {
    const { error } = await sb.rpc("regenerate_recovery_code", { p_password: codeSecret });
    if (error) toast(`⚠️ ${error.message}`);
  };
  const loadAll = async () => {
    const flagsRes = await sb.from("feature_flags").select("*");
    setFlags({
      ...DEFAULT_FEATURES,
      ...Object.fromEntries((flagsRes.data || []).map((f) => [f.feature_key, f.enabled])),
    });
    const [orgRes, profsRes] = await Promise.all([
      sb.from("organizations").select("*").eq("id", profile.org_id).single(),
      sb.from("profiles").select("*").eq("org_id", profile.org_id).order("created_at"),
    ]);
    setOrg(orgRes.data);
    setOrgName(orgRes.data?.name || "");
    setLogoUrl(orgRes.data?.logo_url || "");
    setLogoPreview(orgRes.data?.logo_url || "");
    setAddress(orgRes.data?.address || "");
    setPhone(orgRes.data?.phone || "");
    setWhatsappPhone(orgRes.data?.whatsapp_phone || "");
    setTaxNumber(orgRes.data?.tax_number || "");
    setShowAddress(orgRes.data?.show_address_on_invoice ?? true);
    setShowPhone(orgRes.data?.show_phone_on_invoice ?? true);
    setShowWhatsapp(orgRes.data?.show_whatsapp_on_invoice ?? true);
    setShowTaxNumber(orgRes.data?.show_tax_number_on_invoice ?? true);
    setMaxTotalPayables(orgRes.data?.max_total_payables ?? "");
    setMembers(profsRes.data || []);
    setLoading(false);
  };
  useEffect(() => {
    if (profile) loadAll();
  }, [profile]);

  const handleLogoFile = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 500 * 1024) {
      toast("الصورة كبيرة جدًا، الحد الأقصى 500 كيلوبايت");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setLogoUrl(reader.result);
      setLogoPreview(reader.result);
    };
    reader.readAsDataURL(file);
  };
  const [saving, setSaving] = useState(false);
  const saveOrg = async () => {
    if (!orgName.trim()) {
      toast("اسم الشركة مطلوب");
      return;
    }
    setSaving(true);
    try {
      const { error } = await sb.rpc("update_organization", {
        p_name: orgName.trim(),
        p_logo_url: logoUrl || null,
      });
      if (error) {
        console.error("update_organization error:", error);
        toast("خطأ: " + error.message);
        setSaving(false);
        return;
      }
      const { error: detailsError } = await sb.rpc("update_organization_details", {
        p_address: address.trim() || null,
        p_phone: phone.trim() || null,
        p_whatsapp_phone: whatsappPhone.trim() || null,
        p_tax_number: taxNumber.trim() || null,
        p_show_address: showAddress,
        p_show_phone: showPhone,
        p_show_whatsapp: showWhatsapp,
        p_show_tax_number: showTaxNumber,
        p_max_total_payables: maxTotalPayables === "" ? null : +maxTotalPayables,
      });
      if (detailsError) {
        console.error("update_organization_details error:", detailsError);
        toast("خطأ في حفظ بيانات التواصل: " + detailsError.message);
        setSaving(false);
        return;
      }
      toast("تم حفظ بيانات الشركة ✓");
      await loadAll();
    } catch (e) {
      console.error("saveOrg exception:", e);
      toast("حدث خطأ غير متوقع: " + (e.message || String(e)));
    }
    setSaving(false);
  };
  const createUser = async () => {
    if (!newUserName.trim() || !newUserEmail.trim() || !newUserPassword.trim()) {
      toast("من فضلك اكمل كل الحقول");
      return;
    }
    setAddingUser(true);
    try {
      const { error } = await sb.rpc("create_member", {
        full_name: newUserName,
        email: newUserEmail,
        password: newUserPassword,
        role: newUserRole,
      });
      if (error) {
        toast("خطأ: " + error.message);
        setAddingUser(false);
        return;
      }
      toast(`تم إضافة ${newUserName} بنجاح ✓`);
      setNewUserName("");
      setNewUserEmail("");
      setNewUserPassword("");
      setNewUserRole("cashier");
      await loadAll();
    } catch (e) {
      toast("خطأ غير متوقع: " + (e.message || String(e)));
    }
    setAddingUser(false);
  };
  const changeRole = async (memberId, role) => {
    const { error } = await sb.rpc("update_member_role", {
      p_profile_id: memberId,
      p_role: role,
    });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    toast("تم تحديث الدور ✓");
    loadAll();
  };
  const deactivate = async (memberId) => {
    if (!confirm("تعطيل هذا المستخدم؟ لن يستطيع تسجيل الدخول مجددًا.")) return;
    const { error } = await sb.rpc("deactivate_member", {
      p_profile_id: memberId,
    });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    toast("تم تعطيل المستخدم");
    loadAll();
  };
  const reactivate = async (memberId) => {
    if (!confirm("إعادة تفعيل هذا المستخدم؟ سيتمكن من تسجيل الدخول مجددًا.")) return;
    const { error } = await sb.rpc("reactivate_member", {
      p_profile_id: memberId,
    });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    toast("تم إعادة تفعيل المستخدم ✓");
    loadAll();
  };
  const openPermissions = (member) => {
    setPermMember(member);
    const hasCustom = !!member.allowed_pages && typeof member.allowed_pages === "object";
    setPermCustom(hasCustom);
    setPermSelected(hasCustom ? permsToMap(member.allowed_pages) : roleDefaultPerms(member.role));
  };
  const roleDefaultPerms = (role) =>
    Object.fromEntries(navItemsAll.filter((n) => n.roles.includes(role)).map((n) => [n.id, ACCESS_EDIT]));
  const setPermLevel = (id, level) => {
    setPermSelected((prev) => {
      const next = { ...prev };
      if (level === ACCESS_NONE) delete next[id];
      else next[id] = level;
      return next;
    });
  };
  const savePermissions = async () => {
    const { error } = await sb.rpc("update_member_permissions", {
      p_profile_id: permMember.id,
      p_allowed_pages: permCustom ? permSelected : null,
    });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    toast("تم حفظ صلاحيات المستخدم ✓");
    setPermMember(null);
    loadAll();
  };
  const saveMyProfile = async () => {
    if (!myName.trim()) {
      toast("الاسم مطلوب");
      return;
    }
    const { error } = await sb.rpc("update_own_name", { p_full_name: myName });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    toast("تم حفظ بياناتك ✓");
  };
  const changeSecret = async () => {
    const { error } = await sb.rpc("change_own_secret", { p_current: currentSecret, p_password: nextSecret });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    setCurrentSecret("");
    setNextSecret("");
    toast("تم تغيير كلمة المرور ✓");
  };
  const saveResetSecret = async () => {
    const { error } = await sb.rpc("reset_member_secret", {
      p_profile_id: resetMember.id,
      p_password: resetSecret,
    });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    setResetMember(null);
    setResetSecret("");
    toast("تم تعيين كلمة المرور الجديدة ✓");
  };
  const toggleFeature = async (key, enabled) => {
    const { error } = await sb.rpc("set_feature_flag", { p_feature_key: key, p_enabled: enabled });
    if (error) {
      toast("خطأ: " + error.message);
      return;
    }
    loadAll();
  };
  if (loading)
    return (
      <div className="card">
        <div className="card-body">...جاري التحميل</div>
      </div>
    );
  return (
    <div>
      <div className="tabs">
        {canManage && (
          <div className={`tab${tab === "org" ? " active" : ""}`} onClick={() => setTab("org")}>
            بيانات الشركة
          </div>
        )}
        {canManage && (
          <div className={`tab${tab === "team" ? " active" : ""}`} onClick={() => setTab("team")}>
            المستخدمون والصلاحيات
          </div>
        )}
        {isOwner && (
          <div className={`tab${tab === "features" ? " active" : ""}`} onClick={() => setTab("features")}>
            خصائص النظام
          </div>
        )}
        {canManage && (
          <div className={`tab${tab === "backup" ? " active" : ""}`} onClick={() => setTab("backup")}>
            النسخ الاحتياطي
          </div>
        )}
        <div className={`tab${tab === "profile" ? " active" : ""}`} onClick={() => setTab("profile")}>
          حسابي
        </div>
      </div>
      {tab === "org" && canManage && (
        <div className="card">
          <div className="card-header">
            <span className="card-title">بيانات الشركة / المصنع</span>
          </div>
          <div className="card-body">
            {!canManage && (
              <div
                className="alert"
                style={{
                  background: "var(--amber-bg)",
                  color: "var(--amber)",
                  marginBottom: 14,
                }}
              >
                هذه البيانات للعرض فقط — التعديل متاح للمالك أو المدير.
              </div>
            )}
            <div className="form-row form-row-2">
              <div className="form-group">
                <label>اسم الشركة / المصنع</label>
                <input value={orgName} onChange={(e) => setOrgName(e.target.value)} disabled={!canManage} />
              </div>
              <div className="form-group">
                <label>الشعار (لوجو)</label>
                {canManage && <input type="file" accept="image/*" onChange={handleLogoFile} />}
                {logoPreview && (
                  <div
                    style={{
                      marginTop: 8,
                    }}
                  >
                    <img
                      src={logoPreview}
                      alt="logo"
                      style={{
                        height: 60,
                        borderRadius: 8,
                        border: "1px solid var(--border)",
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
            <div className="form-row form-row-2">
              <div className="form-group">
                <label>العنوان</label>
                <input value={address} onChange={(e) => setAddress(e.target.value)} disabled={!canManage} />
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 6,
                    fontSize: 12.5,
                    color: "var(--text2)",
                    fontWeight: 400,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={showAddress}
                    onChange={(e) => setShowAddress(e.target.checked)}
                    disabled={!canManage}
                  />
                  يظهر في الفاتورة
                </label>
              </div>
              <div className="form-group">
                <label>تليفون للتواصل</label>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!canManage} />
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 6,
                    fontSize: 12.5,
                    color: "var(--text2)",
                    fontWeight: 400,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={showPhone}
                    onChange={(e) => setShowPhone(e.target.checked)}
                    disabled={!canManage}
                  />
                  يظهر في الفاتورة
                </label>
              </div>
            </div>
            <div className="form-row form-row-2">
              <div className="form-group">
                <label>رقم واتساب</label>
                <input
                  value={whatsappPhone}
                  onChange={(e) => setWhatsappPhone(e.target.value)}
                  disabled={!canManage}
                  placeholder="مثال: 201001234567"
                />
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 6,
                    fontSize: 12.5,
                    color: "var(--text2)",
                    fontWeight: 400,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={showWhatsapp}
                    onChange={(e) => setShowWhatsapp(e.target.checked)}
                    disabled={!canManage}
                  />
                  يظهر في الفاتورة
                </label>
              </div>
              <div className="form-group">
                <label>الرقم الضريبي (اختياري)</label>
                <input
                  value={taxNumber}
                  onChange={(e) => setTaxNumber(e.target.value)}
                  disabled={!canManage}
                />
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    marginTop: 6,
                    fontSize: 12.5,
                    color: "var(--text2)",
                    fontWeight: 400,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={showTaxNumber}
                    onChange={(e) => setShowTaxNumber(e.target.checked)}
                    disabled={!canManage}
                  />
                  يظهر في الفاتورة
                </label>
              </div>
            </div>
            <div className="form-group">
              <label>الحد الأقصى لإجمالي مديونيتك على كل الموردين (اختياري)</label>
              <input
                type="number"
                min="0"
                placeholder="اتركه فاضي لعدم وجود حد"
                value={maxTotalPayables}
                onChange={(e) => setMaxTotalPayables(e.target.value)}
                disabled={!canManage}
              />
              <div
                style={{
                  fontSize: 12,
                  color: "var(--text3)",
                  marginTop: 6,
                }}
              >
                لو مجموع مديونيتك على كل الموردين هيتخطى الرقم ده بعد فاتورة مشتريات جديدة، هيديك تحذير قبل
                الحفظ.
              </div>
            </div>
            {canManage && (
              <div
                style={{
                  textAlign: "left",
                  marginTop: 8,
                }}
              >
                <button className="btn btn-primary" onClick={saveOrg} disabled={saving}>
                  {saving ? "جاري الحفظ..." : "حفظ التعديلات"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {tab === "team" && canManage && (
        <div>
          <div
            className="card"
            style={{
              marginBottom: 20,
            }}
          >
            <div className="card-header">
              <span className="card-title">إضافة مستخدم جديد</span>
            </div>
            <div className="card-body">
              <div className="form-row form-row-2">
                <div className="form-group">
                  <label>الاسم الكامل *</label>
                  <input
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                    placeholder="اسم الموظف"
                  />
                </div>
                <div className="form-group">
                  <label>اسم المستخدم أو البريد *</label>
                  <input
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    placeholder="ahmed أو user@example.com"
                  />
                </div>
              </div>
              <div className="form-row form-row-2">
                <div className="form-group">
                  <label>كلمة المرور أو PIN *</label>
                  <input
                    type="password"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    placeholder="PIN من 4 أرقام أو 6 أحرف"
                  />
                </div>
                <div className="form-group">
                  <label>الدور / الصلاحية</label>
                  <select value={newUserRole} onChange={(e) => setNewUserRole(e.target.value)}>
                    {roleOptions.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div
                style={{
                  textAlign: "left",
                  marginTop: 8,
                }}
              >
                <button className="btn btn-primary" onClick={createUser} disabled={addingUser}>
                  {addingUser
                    ? "\u062C\u0627\u0631\u064A \u0627\u0644\u0625\u0646\u0634\u0627\u0621..."
                    : "\u0625\u0636\u0627\u0641\u0629 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645"}
                </button>
              </div>
            </div>
          </div>
          <div className="card">
            <div className="card-header">
              <span className="card-title">أعضاء الفريق ({members.length})</span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>{t("common", "name", lang)}</th>
                  <th>{t("common", "email", lang)}</th>
                  <th>{t("common", "role", lang)}</th>
                  <th>{t("common", "status", lang)}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td
                      style={{
                        fontWeight: 500,
                      }}
                    >
                      {m.full_name}
                      {m.id === profile.id && " (أنت)"}
                    </td>
                    <td>{m.email}</td>
                    <td>
                      {!canEdit(m) ? (
                        <span className="tag">{ROLE_LABELS[m.role]}</span>
                      ) : (
                        <select
                          data-ro-write="1"
                          value={m.role}
                          onChange={(e) => changeRole(m.id, e.target.value)}
                          style={{
                            width: 120,
                          }}
                        >
                          {roleOptions.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td>
                      <span
                        className="badge"
                        style={{
                          background: m.is_active ? "var(--green-bg)" : "var(--surface3)",
                          color: m.is_active ? "var(--green)" : "var(--text3)",
                        }}
                      >
                        {m.is_active ? "نشط" : "معطل"}
                      </span>
                    </td>
                    <td>
                      <div
                        style={{
                          display: "flex",
                          gap: 6,
                          flexWrap: "wrap",
                        }}
                      >
                        {canEdit(m) && m.role !== "owner" && (
                          <button className="btn btn-secondary btn-sm" onClick={() => openPermissions(m)}>
                            🔐 الصلاحيات
                          </button>
                        )}
                        {canEdit(m) && (
                          <button className="btn btn-secondary btn-sm" onClick={() => setResetMember(m)}>
                            🔑 إعادة تعيين
                          </button>
                        )}
                        {canEdit(m) && m.is_active && (
                          <button className="btn btn-danger btn-sm" onClick={() => deactivate(m.id)}>
                            تعطيل
                          </button>
                        )}
                        {canEdit(m) && !m.is_active && (
                          <button className="btn btn-success btn-sm" onClick={() => reactivate(m.id)}>
                            إعادة تفعيل
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {tab === "profile" && (
        <div className="card">
          <div className="card-header">
            <span className="card-title">بياناتي الشخصية</span>
          </div>
          <div className="card-body">
            <div className="form-row form-row-2">
              <div className="form-group">
                <label>الاسم الكامل</label>
                <input value={myName} onChange={(e) => setMyName(e.target.value)} />
              </div>
              <div className="form-group">
                <label>البريد الإلكتروني</label>
                <input value={profile.email} disabled={true} />
              </div>
            </div>
            <div
              className="form-group"
              style={{
                maxWidth: 200,
              }}
            >
              <label>الدور الحالي</label>
              <input value={ROLE_LABELS[profile.role] || profile.role} disabled={true} />
            </div>
            <div
              style={{
                textAlign: "left",
              }}
            >
              <button className="btn btn-primary" onClick={saveMyProfile}>
                {t("actions", "save", lang)}
              </button>
            </div>
          </div>
        </div>
      )}
      {tab === "profile" && (
        <div className="card" style={{ marginTop: 20 }}>
          <div className="card-header">
            <span className="card-title">تغيير كلمة المرور / PIN</span>
          </div>
          <div className="card-body">
            <div className="form-row form-row-2">
              <div className="form-group">
                <label>الحالية</label>
                <input
                  type="password"
                  value={currentSecret}
                  onChange={(e) => setCurrentSecret(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>الجديدة</label>
                <input type="password" value={nextSecret} onChange={(e) => setNextSecret(e.target.value)} />
              </div>
            </div>
            <button className="btn btn-primary" onClick={changeSecret}>
              حفظ
            </button>
          </div>
        </div>
      )}
      {tab === "backup" && canManage && <BackupPanel isOwner={isOwner} toast={toast} />}
      {tab === "profile" && isOwner && (
        <div className="card" style={{ marginTop: 20 }}>
          <div className="card-header">
            <span className="card-title">كود الاسترجاع</span>
          </div>
          <div className="card-body">
            <p>إنشاء كود جديد يلغي الكود القديم، ويظهر مرة واحدة فقط.</p>
            <div className="form-group" style={{ maxWidth: 280 }}>
              <label htmlFor="code-secret">كلمة المرور الحالية</label>
              <input
                id="code-secret"
                type="password"
                value={codeSecret}
                onChange={(e) => setCodeSecret(e.target.value)}
              />
            </div>
            <button className="btn btn-primary" onClick={regenerateCode} disabled={!codeSecret}>
              إنشاء كود جديد
            </button>
          </div>
        </div>
      )}
      {tab === "features" && isOwner && (
        <div className="card">
          <div className="card-header">
            <span className="card-title">خصائص النظام</span>
          </div>
          <div className="card-body">
            {[
              ["manufacturing", "أوامر التصنيع"],
              ["hr", "الموظفين"],
              ["cash_vouchers", "سندات القبض والصرف"],
              ["csv_import", "استيراد CSV"],
              ["reports_advanced", "التقارير"],
            ].map(([key, label]) => (
              <label key={key} style={{ display: "flex", gap: 8, padding: "6px 0" }}>
                <input
                  type="checkbox"
                  checked={!!flags[key]}
                  onChange={(e) => toggleFeature(key, e.target.checked)}
                />
                {label}
              </label>
            ))}
          </div>
        </div>
      )}
      {resetMember && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">🔑 {resetMember.full_name}</span>
              <button className="close-btn" onClick={() => setResetMember(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>كلمة المرور أو PIN الجديد</label>
                <input type="password" value={resetSecret} onChange={(e) => setResetSecret(e.target.value)} />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-primary" onClick={saveResetSecret}>
                {t("actions", "save", lang)}
              </button>
            </div>
          </div>
        </div>
      )}
      {permMember && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">🔐 صلاحيات {permMember.full_name}</span>
              <button className="close-btn" onClick={() => setPermMember(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 16,
                  fontWeight: 500,
                }}
              >
                <input
                  type="checkbox"
                  checked={permCustom}
                  onChange={(e) => {
                    setPermCustom(e.target.checked);
                    if (!e.target.checked) {
                      setPermSelected(roleDefaultPerms(permMember.role));
                    }
                  }}
                />
                تخصيص صلاحيات مختلفة عن الدور الافتراضي ({ROLE_LABELS[permMember.role]})
              </label>
              {!permCustom && (
                <div
                  className="alert"
                  style={{
                    background: "var(--surface3)",
                    color: "var(--text2)",
                    marginBottom: 16,
                  }}
                >
                  دلوقتي شغال بصلاحيات دوره الافتراضية. فعّل "تخصيص صلاحيات" فوق عشان تحدد لكل شاشة: غير مسموح
                  / مشاهدة فقط / تعديل.
                </div>
              )}
              {permCustom && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: "6px 16px",
                    maxHeight: 360,
                    overflowY: "auto",
                  }}
                >
                  {navItemsAll.map((n) => {
                    const level = permSelected[n.id] || ACCESS_NONE;
                    const levels = VIEW_ONLY_PAGES.includes(n.id)
                      ? [ACCESS_NONE, ACCESS_VIEW]
                      : [ACCESS_NONE, ACCESS_VIEW, ACCESS_EDIT];
                    return (
                      <label
                        key={n.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 13.5,
                          padding: "4px 0",
                        }}
                      >
                        <span>
                          {n.icon} {t("nav", n.id, lang)}
                        </span>
                        <select
                          value={level}
                          onChange={(e) => setPermLevel(n.id, e.target.value)}
                          style={{ width: 140, fontSize: 12.5 }}
                        >
                          {levels.map((l) => (
                            <option key={l} value={l}>
                              {ACCESS_LABELS[l]}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setPermMember(null)}>
                {t("actions", "cancel", lang)}
              </button>
              <button className="btn btn-primary" onClick={savePermissions}>
                {t("actions", "save", lang)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
