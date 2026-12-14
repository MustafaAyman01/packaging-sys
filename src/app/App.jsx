import { SplashScreen } from "../components/SplashScreen";
import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Toast } from "../components/Toast";
import { Dashboard } from "../pages/Dashboard";
import { Products } from "../pages/Products";
import { Stock } from "../pages/Stock";
import { ManufacturingOrders } from "../pages/ManufacturingOrders";
import { Invoices } from "../pages/Invoices";
import { Clients } from "../pages/Clients";
import { Suppliers } from "../pages/Suppliers";
import { Payments } from "../pages/Payments";
import { CashVouchers } from "../pages/CashVouchers";
import { CashRegister } from "../pages/CashRegister";
import { POS } from "../pages/POS";
import { Expenses } from "../pages/Expenses";
import { HR } from "../pages/HR";
import { CsvImport } from "../pages/CsvImport";
import { Reports } from "../pages/Reports";
import { Settings } from "../pages/Settings";
import { ActivityLog } from "../pages/ActivityLog";
import { sb, SUPABASE_ENABLED } from "../services/supabaseClient";
import { loadData, saveData } from "../services/storage";
import { EMPTY_DATA_TEMPLATE } from "../constants/emptyDataTemplate";
import { INITIAL_DATA } from "../constants/initialData";
import {
  fetchCloudData,
  fetchIncremental,
  mergeRowsById,
  fetchStockLevels,
  logActivityRows,
  pushInitialData,
  syncTableChange,
  SYNC_TABLES,
} from "../services/sync";
import { generateId, today } from "../utils/format";
import { ErpQuickJump } from "../components/ErpQuickJump";
import { ReadOnlyGuard } from "../components/ReadOnlyGuard";
import { getPageAccess, ACCESS_NONE, ACCESS_VIEW, VIEW_ONLY_PAGES } from "../utils/permissions";
import { applyStockDeltaLocal } from "../utils/stock";
import { t, LANG_STORAGE_KEY } from "../i18n";

export function App({ features, session, profile, trialEndsAt }) {
  const [data, setData] = useState(SUPABASE_ENABLED ? EMPTY_DATA_TEMPLATE : loadData);
  const [page, setPage] = useState("dashboard");
  const [toastMsg, setToastMsg] = useState(null);
  const [lastSaved, setLastSaved] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  useEffect(() => {
    document.body.classList.toggle("sidebar-locked", sidebarOpen);
    return () => document.body.classList.remove("sidebar-locked");
  }, [sidebarOpen]);
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem("theme");
      return saved === "dark" || saved === "pro" ? saved : "light";
    } catch {
      return "light";
    }
  });
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("theme", theme);
    } catch {}
  }, [theme]);
  const toggleTheme = () => setTheme((t) => (t === "dark" ? "light" : "dark"));
  // ثيم Pro خيار إضافي: الضغطة الأولى بتفعّله، والتانية بترجّع للفاتح (نفس آلية الحفظ في localStorage)
  const toggleProTheme = () => setTheme((t) => (t === "pro" ? "light" : "pro"));
  // ERP Pro: تخطيط (Layout) مستقل عن الثيم اللوني — بيشتغل فوق light/dark/pro ومحفوظ بمفتاح منفصل،
  // وإيقافه بيرجّع التخطيط الأصلي بالكامل بضغطة واحدة (CSS + عناصر عرض بس، بدون أي تأثير على البيانات).
  const [layout, setLayout] = useState(() => {
    try {
      return localStorage.getItem("layout") === "erp" ? "erp" : "default";
    } catch {
      return "default";
    }
  });
  useEffect(() => {
    document.documentElement.setAttribute("data-layout", layout);
    try {
      localStorage.setItem("layout", layout);
    } catch {}
  }, [layout]);
  const toggleLayout = () => setLayout((l) => (l === "erp" ? "default" : "erp"));
  const isErp = layout === "erp";
  const [org, setOrg] = useState(null);
  const [lang, setLang] = useState(() => localStorage.getItem(LANG_STORAGE_KEY) || "ar");
  const toggleLang = () => {
    const next = lang === "ar" ? "en" : "ar";
    setLang(next);
    localStorage.setItem(LANG_STORAGE_KEY, next);
  };
  const [cloudReady, setCloudReady] = useState(!SUPABASE_ENABLED);
  const [cloudError, setCloudError] = useState(null);
  useEffect(() => {
    if (SUPABASE_ENABLED && profile) {
      sb.from("organizations")
        .select(
          "id,name,name_ar,logo_url,address,phone,whatsapp_phone,tax_number,show_address_on_invoice,show_phone_on_invoice,show_whatsapp_on_invoice,show_tax_number_on_invoice,max_total_payables"
        )
        .eq("id", profile.org_id)
        .single()
        .then(({ data }) => {
          if (data) setOrg(data);
        });
    }
  }, [profile]);

  // ── Initial cloud load — Supabase is the single source of truth.        ──
  // ── A brand-new org simply starts empty; we never seed it from whatever ──
  // ── happens to be sitting in this browser's localStorage (that data    ──
  // ── could belong to a completely different user/org on a shared device).──
  const [cloudRetryKey, setCloudRetryKey] = useState(0);
  const explainCloudError = (e) => {
    const msg = (e?.message || String(e || "")).toLowerCase();
    if (msg.includes("fetch") || msg.includes("network") || msg.includes("failed to fetch")) {
      return "تعذّر الاتصال بالسحابة — يبدو أن الإنترنت ضعيف أو منقطع حاليًا.";
    }
    if (msg.includes("jwt") || msg.includes("permission") || msg.includes("rls") || msg.includes("denied")) {
      return "ليس لديك صلاحية للوصول إلى هذه البيانات — تواصل مع مزوّد النظام.";
    }
    return "حدث خطأ غير متوقع أثناء تحميل البيانات من السحابة.";
  };
  useEffect(() => {
    if (!SUPABASE_ENABLED || !profile) return;
    let cancelled = false;
    const timeout = setTimeout(() => {
      if (cancelled) return;
      cancelled = true;
      setCloudError(
        "الاتصال بالسحابة بياخد وقت أطول من المعتاد — على الأغلب الإنترنت ضعيف أو غير مستقر حاليًا."
      );
      setCloudReady(true);
    }, 8000);
    (async () => {
      try {
        const cloud = await fetchCloudData(profile.org_id);
        if (cancelled) return;
        cancelled = true;
        clearTimeout(timeout);
        setData((d) => ({
          ...d,
          ...cloud,
        }));
        setCloudError(null);
        setCloudReady(true);
      } catch (e) {
        if (cancelled) return;
        cancelled = true;
        clearTimeout(timeout);
        console.error("Cloud init error:", e);
        setCloudError(explainCloudError(e));
        setCloudReady(true);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [profile, cloudRetryKey]);
  const retryCloudLoad = () => {
    setCloudError(null);
    setCloudReady(false);
    setCloudRetryKey((k) => k + 1);
  };
  // تحديث هادئ للبيانات من غير ما نعرض شاشة تحميل كاملة — مخصوص للعمليات اللي
  // بتتم عن طريق RPC مباشرة (زي بيع POS) وبتحتاج الشاشات التانية (لوحة التحكم،
  // التقارير، الفواتير) تعرف بيها فورًا من غير ما الكاشير يعمل Reload يدوي.
  // بدون spec: إعادة تحميل كاملة (للحالات النادرة). مع spec: تحديث تدريجي للصفوف المتأثرة بس
  // (انظر fetchIncremental في sync.js) — ده اللي بنستخدمه بعد كل بيع/مرتجع/دفعة/جرد لتوفير الـ Egress.
  const refreshCloudDataSilently = async (spec) => {
    if (!SUPABASE_ENABLED || !profile) return;
    try {
      if (!spec) {
        const cloud = await fetchCloudData(profile.org_id);
        setData((d) => ({ ...d, ...cloud }));
        return;
      }
      const { merge, replace } = await fetchIncremental(profile.org_id, spec);
      setData((d) => {
        const next = { ...d, ...replace };
        Object.keys(merge).forEach((k) => {
          next[k] = mergeRowsById(next[k] || [], merge[k]);
        });
        return next;
      });
    } catch (e) {
      console.error("Silent refresh error:", e);
    }
  };

  // Auto-save a local cache copy ONLY when Supabase is disabled (pure offline mode).
  // When Supabase is enabled, the cloud is the source of truth — we don't
  // mirror it into the shared browser localStorage at all, to avoid any
  // chance of one account's data leaking into another session on the same device.
  useEffect(() => {
    if (!SUPABASE_ENABLED) {
      saveData(data);
      setLastSaved(new Date().toLocaleTimeString("en-EG"));
    }
  }, [data]);
  const toast = (msg) => {
    setToastMsg(msg);
  };
  const readOnlyRef = useRef(false);
  const update = useCallback(
    (key, items) => {
      if (readOnlyRef.current) {
        const message = "وضع المشاهدة فقط — مش مسموح بالتعديل في الشاشة دي";
        setToastMsg("👁️ " + message);
        return Promise.resolve([{ table: key, op: "blocked", message }]);
      }
      let oldItemsCaptured = [];
      setData((d) => {
        oldItemsCaptured = d[key] || [];
        return {
          ...d,
          [key]: items,
        };
      });
      if (SUPABASE_ENABLED && profile && cloudReady) {
        return syncTableChange(profile.org_id, key, oldItemsCaptured, items, profile.id)
          .then((errors) => {
            if (errors && errors.length) {
              const first = errors[0];
              setToastMsg(`⚠️ خطأ مزامنة (${first.table}/${first.op}): ${first.message}`);
            }
            return errors || [];
          })
          .catch((e) => {
            console.error("sync error", key, e);
            setToastMsg("⚠️ خطأ في مزامنة البيانات مع السحابة: " + (e.message || e));
            return [
              {
                table: key,
                op: "sync",
                message: e.message || String(e),
              },
            ];
          });
      }
      return Promise.resolve([]);
    },
    [profile, cloudReady]
  );
  const getStockQty = (pid) => {
    const sl = data.stock_levels.find((s) => s.product_id === pid);
    return sl ? sl.quantity : 0;
  };
  // ---------- المخزون: كل تعديل بيتنفذ كـ delta ذرّي على السيرفر ----------
  // الطريقة القديمة (updateStockLegacy) كانت بتحسب الرصيد الجديد من نسخة المتصفح وتكتبه كرقم مطلق،
  // فكانت ممكن تمسح أي تعديل حصل في نفس اللحظة من تاب تاني أو من بيع POS. دلوقتي السيرفر هو اللي
  // بيجمع الـ delta (apply_stock_delta) والواجهة بتتحدّث فورًا بشكل متفائل وبعدها بتتزامن مع الرصيد الحقيقي.
  const stockPendingRef = useRef(0);
  const resyncStockLevels = async () => {
    try {
      const rows = await fetchStockLevels(profile.org_id);
      setData((d) => ({ ...d, stock_levels: rows }));
    } catch (e) {
      console.error("stock resync error", e);
    }
  };
  const updateStock = (pid, delta) => {
    if (readOnlyRef.current) {
      setToastMsg("👁️ وضع المشاهدة فقط — مش مسموح بتعديل المخزون");
      return;
    }
    // وضع Offline أو قبل تحميل بيانات السحابة: نفس السلوك القديم
    if (!SUPABASE_ENABLED || !profile || !cloudReady) return updateStockLegacy(pid, delta);
    setData((d) => ({ ...d, stock_levels: applyStockDeltaLocal(d.stock_levels, pid, delta, generateId) }));
    stockPendingRef.current += 1;
    const finish = () => {
      stockPendingRef.current -= 1;
      if (stockPendingRef.current === 0) resyncStockLevels();
    };
    sb.rpc("apply_stock_delta", { p_product_id: pid, p_delta: delta }).then(
      ({ data: res, error }) => {
        if (error) {
          toast(`⚠️ خطأ مزامنة المخزون: ${error.message}`);
        } else if (res) {
          logActivityRows(profile.org_id, profile.id, [
            {
              action: "update",
              table_name: "stock_levels",
              record_id: res.id,
              details: {
                label: "تحديث رصيد المخزون",
                old: { product_id: pid, quantity: res.previous },
                new: { product_id: pid, quantity: res.quantity },
              },
            },
          ]);
        }
        finish();
      },
      (e) => {
        toast(`⚠️ خطأ مزامنة المخزون: ${e.message}`);
        finish();
      }
    );
  };
  const updateStockLegacy = (pid, delta) =>
    setData((d) => {
      const levels = d.stock_levels.map((sl) =>
        sl.product_id === pid
          ? {
              ...sl,
              quantity: Math.max(0, sl.quantity + delta),
            }
          : sl
      );
      if (!levels.find((sl) => sl.product_id === pid) && delta > 0)
        levels.push({
          id: generateId(),
          product_id: pid,
          quantity: delta,
        });
      if (SUPABASE_ENABLED && profile && cloudReady) {
        syncTableChange(profile.org_id, "stock_levels", d.stock_levels, levels, profile.id)
          .then((errors) => {
            if (errors && errors.length) setToastMsg(`⚠️ خطأ مزامنة المخزون: ${errors[0].message}`);
          })
          .catch((e) => console.error("sync stock_levels error", e));
      }
      return {
        ...d,
        stock_levels: levels,
      };
    });
  const wipeCloudOrgData = async () => {
    // Delete in dependency-safe order: children before parents
    const order = [
      "payments",
      "invoices",
      // invoices cascade-deletes invoice_items
      "manufacturing_orders",
      "stock_movements",
      "stock_levels",
      "salary_payments",
      "attendance",
      "penalties",
      "advances",
      "products",
      "employees",
      "clients",
      "suppliers",
      "cash_vouchers",
      "expenses",
      "categories",
      "units",
    ];
    const errors = [];
    for (const key of order) {
      const cfg = SYNC_TABLES[key];
      const { error } = await sb.from(cfg.table).delete().eq("org_id", profile.org_id);
      if (error) {
        console.error("wipe error on", cfg.table, error);
        errors.push({
          table: cfg.table,
          message: error.message,
        });
      }
    }
    return errors;
  };
  const resetData = () => {
    if (SUPABASE_ENABLED) {
      toast("إعادة الضبط للبيانات التجريبية غير متاحة عند ربط النظام بالسحابة");
      return;
    }
    if (confirm("هتمسح كل البيانات وترجع للبيانات التجريبية؟")) {
      setData(INITIAL_DATA);
      toast("تم إعادة ضبط البيانات");
    }
  };
  const EMPTY_DATA = EMPTY_DATA_TEMPLATE;
  const wipeAllData = async () => {
    if (
      confirm(
        "⚠️ هيتم مسح كل البيانات نهائيًا (منتجات، عملاء، فواتير، موظفين... كل شيء) بدون رجوع.\nاتأكدت إنك عملت نسخة احتياطية؟ هل تريد المتابعة؟"
      )
    ) {
      if (confirm("تأكيد أخير: هذا الإجراء لا يمكن التراجع عنه. هل أنت متأكد تمامًا؟")) {
        if (SUPABASE_ENABLED && profile) {
          try {
            const errors = await wipeCloudOrgData();
            if (errors.length) {
              toast(
                `⚠️ تم المسح جزئيًا، فشل في: ${errors.map((e) => e.table + " (" + e.message + ")").join("، ")}`
              );
              return;
            }
          } catch (e) {
            toast("حدث خطأ أثناء المسح من السحابة: " + (e.message || e));
            return;
          }
        }
        setData(EMPTY_DATA);
        toast("تم تصفير البيانات بالكامل");
      }
    }
  };
  const exportData = () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `factory-backup-${today()}.json`;
    a.click();
    toast("تم تصدير البيانات ✓");
  };
  const importData = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (ev) => {
        try {
          const d = JSON.parse(ev.target.result);
          if (SUPABASE_ENABLED && profile) {
            if (!confirm("سيتم استبدال كل البيانات الحالية في السحابة ببيانات الملف المستورد. متابعة؟"))
              return;
            toast("جاري الاستيراد...");
            const wipeErrors = await wipeCloudOrgData();
            if (wipeErrors.length) {
              toast(`⚠️ تعذر مسح بعض البيانات القديمة: ${wipeErrors.map((e) => e.table).join("، ")}`);
            }
            const merged = {
              ...EMPTY_DATA,
              ...d,
            };
            await pushInitialData(profile.org_id, merged);
            const cloud = await fetchCloudData(profile.org_id);
            setData((c) => ({
              ...c,
              ...cloud,
            }));
          } else {
            setData(d);
          }
          toast("تم استيراد البيانات ✓");
        } catch (err) {
          console.error(err);
          alert("الملف غير صالح: " + (err.message || err));
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };
  const navItemsAll = [
    {
      id: "dashboard",
      icon: "📊",
      group: "main",
      feature: "core",
      roles: ["owner", "admin"],
    },
    {
      id: "pos",
      icon: "🛒",
      group: "sales",
      feature: "core",
      roles: ["owner", "admin", "accountant", "sales"],
    },
    {
      id: "invoices",
      icon: "📄",
      group: "sales",
      feature: "core",
      roles: ["owner", "admin", "accountant", "sales"],
    },
    {
      id: "clients",
      icon: "👥",
      group: "sales",
      feature: "core",
      roles: ["owner", "admin", "accountant", "sales"],
    },
    {
      id: "products",
      icon: "👕",
      group: "inventory",
      feature: "core",
      roles: ["owner", "admin", "accountant", "sales", "warehouse"],
    },
    {
      id: "stock",
      icon: "🔄",
      group: "inventory",
      feature: "core",
      roles: ["owner", "admin", "warehouse"],
    },
    {
      id: "manufacturing_orders",
      icon: "🏗️",
      group: "inventory",
      feature: "manufacturing",
      roles: ["owner", "admin", "warehouse"],
    },
    {
      id: "suppliers",
      icon: "🏭",
      group: "purchasing",
      feature: "core",
      roles: ["owner", "admin", "accountant", "warehouse"],
    },
    {
      id: "payments",
      icon: "💰",
      group: "accounts",
      feature: "core",
      roles: ["owner", "admin", "accountant"],
    },
    {
      id: "cash_vouchers",
      icon: "🧾",
      group: "accounts",
      feature: "cash_vouchers",
      roles: ["owner", "admin", "accountant"],
    },
    {
      id: "cash_register",
      icon: "🗄️",
      group: "accounts",
      feature: "core",
      roles: ["owner", "admin", "accountant"],
    },
    {
      id: "expenses",
      icon: "💸",
      group: "accounts",
      feature: "core",
      roles: ["owner", "admin", "accountant"],
    },
    {
      id: "hr",
      icon: "🪪",
      group: "hr",
      feature: "hr",
      roles: ["owner", "admin", "accountant"],
    },
    {
      id: "csv_import",
      icon: "📥",
      group: "data",
      feature: "csv_import",
      roles: ["owner", "admin"],
    },
    {
      id: "reports",
      icon: "📈",
      group: "reports",
      feature: "reports_advanced",
      roles: ["owner", "admin", "accountant"],
    },
    {
      id: "activity_log",
      icon: "📋",
      group: "settings",
      feature: "core",
      roles: ["owner", "admin"],
    },
    {
      id: "settings",
      icon: "⚙️",
      group: "settings",
      feature: "core",
      roles: ["owner", "admin", "accountant", "sales", "warehouse", "staff"],
    },
  ];
  const myRole = profile?.role || "owner"; // when Supabase disabled, profile is null -> full access
  // لو المستخدم ليه صلاحيات مخصصة (allowed_pages) متسجلة، بتحل محل صلاحيات
  // الدور الافتراضية بالكامل — وإلا بنرجع لصلاحيات الدور العادية زي ما كانت
  const navItems = navItemsAll.filter((n) => {
    if (features[n.feature] === false) return false;
    return getPageAccess(profile, n, myRole) !== ACCESS_NONE;
  });
  // مستوى صلاحية الشاشة الحالية: لو "مشاهدة فقط" (ومش شاشة عرض بطبيعتها) بنمنع الكتابة
  const currentNav = navItems.find((n) => n.id === page);
  const readOnly =
    !!currentNav && getPageAccess(profile, currentNav, myRole) === ACCESS_VIEW && !VIEW_ONLY_PAGES.includes(page);
  readOnlyRef.current = readOnly;
  const groups = [...new Set(navItems.map((n) => n.group))];
  const pageTitles = Object.fromEntries(navItems.map((n) => [n.id, t("nav", n.id, lang)]));
  // لو الصفحة الحالية مش موجودة في صلاحيات المستخدم (زي "dashboard" الافتراضية
  // لو اتشالت من صلاحياته)، نوجهه لأول صفحة متاحة ليه بدل ما يفضل شايف محتواها
  useEffect(() => {
    if (navItems.length === 0) return;
    if (!navItems.some((n) => n.id === page)) {
      setPage(navItems[0].id);
    }
  }, [navItems.map((n) => n.id).join(","), page]);
  // أرقام الشارات في القائمة الجانبية: بتتحسب مرة لما البيانات تتغير بس (مش مع كل رندر)،
  // وبدل find لكل منتج داخل filter (O(منتجات × أرصدة)) بنبني Map مرة واحدة — نفس النتيجة بالظبط
  // (أول سجل رصيد للمنتج، وصفر لو مفيش).
  const lowStockCount = useMemo(() => {
    const qtyByProduct = new Map();
    for (const sl of data.stock_levels) {
      if (!qtyByProduct.has(sl.product_id)) qtyByProduct.set(sl.product_id, sl.quantity);
    }
    return data.products.filter((p) => {
      const qty = qtyByProduct.has(p.id) ? qtyByProduct.get(p.id) : 0;
      return qty < p.min_stock_level && p.is_active;
    }).length;
  }, [data.products, data.stock_levels]);
  const pendingCount = useMemo(
    () => data.invoices.filter((i) => ["draft", "confirmed", "partial"].includes(i.status)).length,
    [data.invoices]
  );
  // تاريخ اليوم في الشريط العلوي: تنسيق Intl مكلف نسبياً، فبنحسبه مرة لكل يوم مش مع كل رندر
  const dayKey = new Date().toDateString();
  const todayLabel = useMemo(
    () =>
      new Date().toLocaleDateString("ar-EG", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        numberingSystem: "latn",
      }),
    [dayKey]
  );
  useEffect(() => {
    if (navItems.length && !navItems.find((n) => n.id === page)) setPage("dashboard");
  }, [features, myRole]);
  const pages = {
    dashboard: <Dashboard data={data} setPage={setPage} getStockQty={getStockQty} lang={lang} features={features} />,
    products: (
      <Products data={data} update={update} updateStock={updateStock} getStockQty={getStockQty} toast={toast} lang={lang} />
    ),
    stock: (
      <Stock
        refreshData={refreshCloudDataSilently}
        data={data}
        update={update}
        getStockQty={getStockQty}
        updateStock={updateStock}
        toast={toast}
        org={org}
        lang={lang}
        viewOnly={readOnly}
      />
    ),
    manufacturing_orders: (
      <ManufacturingOrders
        data={data}
        update={update}
        updateStock={updateStock}
        toast={toast}
        lang={lang}
        setPage={setPage}
        refreshData={refreshCloudDataSilently}
      />
    ),
    invoices: (
      <Invoices
        data={data}
        update={update}
        updateStock={updateStock}
        toast={toast}
        org={org}
        lang={lang}
        refreshData={refreshCloudDataSilently}
      />
    ),
    clients: <Clients data={data} update={update} toast={toast} org={org} lang={lang} />,
    suppliers: <Suppliers data={data} update={update} toast={toast} org={org} lang={lang} />,
    payments: (
      <Payments
        data={data}
        update={update}
        toast={toast}
        lang={lang}
        refreshData={refreshCloudDataSilently}
        myRole={myRole}
      />
    ),
    cash_vouchers: <CashVouchers data={data} update={update} toast={toast} lang={lang} />,
    cash_register: <CashRegister toast={toast} viewOnly={readOnly} />,
    pos: (
      <POS
        org={org}
        profile={profile}
        data={data}
        update={update}
        toast={toast}
        myRole={myRole}
        refreshData={refreshCloudDataSilently}
        setPage={setPage}
        viewOnly={readOnly}
      />
    ),
    expenses: <Expenses data={data} update={update} toast={toast} lang={lang} />,
    hr: <HR data={data} update={update} toast={toast} org={org} lang={lang} />,
    csv_import: <CsvImport data={data} update={update} toast={toast} lang={lang} />,
    reports: <Reports data={data} getStockQty={getStockQty} org={org} lang={lang} />,
    settings: SUPABASE_ENABLED ? (
      <Settings profile={profile} toast={toast} lang={lang} navItemsAll={navItemsAll} />
    ) : (
      <div className="card">
        <div className="card-body">الإعدادات متاحة فقط عند تفعيل Supabase.</div>
      </div>
    ),
    activity_log: SUPABASE_ENABLED ? (
      <ActivityLog profile={profile} toast={toast} lang={lang} />
    ) : (
      <div className="card">
        <div className="card-body">سجل الأنشطة متاح فقط عند تفعيل Supabase.</div>
      </div>
    ),
  };
  if (!cloudReady) {
    return <SplashScreen />;
  }
  return (
    <React.Fragment>
      {cloudError && (
        <div
          style={{
            position: "fixed",
            top: 0,
            insetInlineStart: 0,
            insetInlineEnd: 0,
            background: "var(--amber-bg)",
            color: "#7a4f00",
            textAlign: "center",
            padding: "9px 14px",
            fontSize: 13,
            zIndex: 200,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <span>⚠️ {cloudError} يتم العمل حاليًّا بالبيانات المخزّنة محليًا.</span>
          <button
            className="btn btn-secondary btn-sm"
            style={{
              background: "#fff",
            }}
            onClick={retryCloudLoad}
          >
            🔄 إعادة المحاولة
          </button>
        </div>
      )}
      <div className="app">
        <div
          className={`sidebar-overlay${sidebarOpen ? " open" : ""}`}
          onClick={() => setSidebarOpen(false)}
        />
        <aside className={`sidebar${sidebarOpen ? " open" : ""}`}>
          <div className="sidebar-logo">
            <div className="logo-icon">
              {org?.logo_url ? (
                <img
                  src={org.logo_url}
                  alt="logo"
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                    borderRadius: "50%",
                  }}
                />
              ) : (
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
                  <path d="M4 4h16M4 20h16" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
                  <path
                    d="M4 4c4 2.3 8 4.2 8 8s-4 5.7-8 8M20 4c-4 2.3-8 4.2-8 8s4 5.7 8 8"
                    stroke="#fff"
                    strokeWidth="1.4"
                    fill="none"
                    opacity="0.9"
                  />
                  <path d="M5.5 8h13M5.5 16h13" stroke="#fff" strokeWidth="1" opacity="0.45" />
                </svg>
              )}
            </div>
            <div>
              <div className="logo-title">{org?.name_ar || org?.name || "مصنع الملابس"}</div>
              <div className="logo-sub">نظام إدارة مصنع الملابس</div>
            </div>
            <button
              className="sidebar-close-btn"
              onClick={() => setSidebarOpen(false)}
              aria-label="إغلاق القائمة"
            >
              ✕
            </button>
          </div>
          {isErp && navItems.some((n) => n.id === "pos" || n.id === "invoices") && (
            <div className="erp-quick">
              {navItems.some((n) => n.id === "pos") && (
                <button
                  className="erp-quick-btn erp-quick-primary"
                  onClick={() => {
                    setPage("pos");
                    setSidebarOpen(false);
                  }}
                >
                  🛒 بيع سريع
                </button>
              )}
              {navItems.some((n) => n.id === "invoices") && (
                <button
                  className="erp-quick-btn"
                  onClick={() => {
                    setPage("invoices");
                    setSidebarOpen(false);
                  }}
                >
                  📄 الفواتير
                </button>
              )}
            </div>
          )}
          {groups.map((g) => (
            <div className="nav-group" key={g}>
              <div className="nav-group-label">{t("group", g, lang)}</div>
              {navItems
                .filter((n) => n.group === g)
                .map((n) => (
                  <div
                    key={n.id}
                    className={`nav-item${page === n.id ? " active" : ""}`}
                    onClick={() => {
                      setPage(n.id);
                      setSidebarOpen(false);
                    }}
                  >
                    <span className="nav-icon">{n.icon}</span>
                    <span
                      style={{
                        flex: 1,
                      }}
                    >
                      {t("nav", n.id, lang)}
                    </span>
                    {n.id === "invoices" && pendingCount > 0 && (
                      <span
                        style={{
                          background: "var(--amber)",
                          color: "#fff",
                          fontSize: 10,
                          padding: "2px 7px",
                          borderRadius: 10,
                          fontWeight: 700,
                        }}
                      >
                        {pendingCount}
                      </span>
                    )}
                    {n.id === "stock" && lowStockCount > 0 && (
                      <span
                        style={{
                          background: "var(--red)",
                          color: "#fff",
                          fontSize: 10,
                          padding: "2px 7px",
                          borderRadius: 10,
                          fontWeight: 700,
                        }}
                      >
                        {lowStockCount}
                      </span>
                    )}
                  </div>
                ))}
            </div>
          ))}
          {(myRole === "owner" || myRole === "admin") && (
            <div
              style={{
                marginTop: "auto",
                padding: "12px 8px",
                borderTop: "1px solid rgba(255,255,255,.08)",
              }}
            >
              <div
                style={{
                  fontSize: 10,
                  color: "var(--text3)",
                  padding: "0 8px 6px",
                  textTransform: "uppercase",
                  letterSpacing: ".08em",
                }}
              >
                البيانات
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <button
                  onClick={exportData}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "none",
                    border: "none",
                    color: "rgba(255,255,255,.65)",
                    cursor: "pointer",
                    fontSize: 13,
                    fontFamily: "inherit",
                    transition: "all .15s",
                  }}
                  onMouseOver={(e) => (e.currentTarget.style.background = "rgba(255,255,255,.1)")}
                  onMouseOut={(e) => (e.currentTarget.style.background = "none")}
                >
                  💾 تصدير نسخة احتياطية
                </button>
                <button
                  onClick={importData}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "none",
                    border: "none",
                    color: "rgba(255,255,255,.65)",
                    cursor: "pointer",
                    fontSize: 13,
                    fontFamily: "inherit",
                    transition: "all .15s",
                  }}
                  onMouseOver={(e) => (e.currentTarget.style.background = "rgba(255,255,255,.1)")}
                  onMouseOut={(e) => (e.currentTarget.style.background = "none")}
                >
                  📂 استيراد بيانات
                </button>
                {!SUPABASE_ENABLED && (
                  <button
                    onClick={resetData}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "8px 12px",
                      borderRadius: 8,
                      background: "none",
                      border: "none",
                      color: "#ff8a8a",
                      cursor: "pointer",
                      fontSize: 13,
                      fontFamily: "inherit",
                      transition: "all .15s",
                    }}
                    onMouseOver={(e) => (e.currentTarget.style.background = "rgba(255,255,255,.1)")}
                    onMouseOut={(e) => (e.currentTarget.style.background = "none")}
                  >
                    🔄 إعادة ضبط (بيانات تجريبية)
                  </button>
                )}
                {myRole === "owner" && (
                  <button
                    onClick={wipeAllData}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "8px 12px",
                      borderRadius: 8,
                      background: "none",
                      border: "none",
                      color: "#ff4d4d",
                      cursor: "pointer",
                      fontSize: 13,
                      fontFamily: "inherit",
                      transition: "all .15s",
                      fontWeight: 700,
                    }}
                    onMouseOver={(e) => (e.currentTarget.style.background = "rgba(255,255,255,.1)")}
                    onMouseOut={(e) => (e.currentTarget.style.background = "none")}
                  >
                    🗑️ تصفير كامل (فاضي)
                  </button>
                )}
              </div>
            </div>
          )}
        </aside>
        <main className="main">
          <div className="topbar">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
              }}
            >
              <button className="menu-toggle" onClick={() => setSidebarOpen(true)}>
                ☰
              </button>
              {isErp ? (
                <>
                  <div className="topbar-title erp-topbar-title">{pageTitles[page] || page}</div>
                  <ErpQuickJump navItems={navItems} lang={lang} onGo={setPage} />
                </>
              ) : (
                <div className="topbar-title">{pageTitles[page] || page}</div>
              )}
            </div>
            <div className="topbar-actions">
              <button
                className="theme-toggle"
                onClick={toggleLang}
                title="Switch language / تبديل اللغة"
                aria-label="Switch language"
                style={{
                  fontFamily: "IBM Plex Mono, monospace",
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {lang === "ar" ? "EN" : "AR"}
              </button>
              <button
                className="theme-toggle"
                onClick={toggleTheme}
                title={theme === "dark" ? "الوضع الفاتح" : "الوضع الغامق"}
                aria-label="تبديل الثيم"
              >
                {theme === "dark" ? "☀️" : "🌙"}
              </button>
              <button
                className="theme-toggle theme-toggle-pro"
                onClick={toggleProTheme}
                title={theme === "pro" ? "الرجوع للثيم الفاتح" : "تفعيل ثيم Pro"}
                aria-label="ثيم Pro"
                aria-pressed={theme === "pro"}
              >
                Pro
              </button>
              <button
                className={`theme-toggle erp-toggle${isErp ? " active" : ""}`}
                onClick={toggleLayout}
                title={isErp ? "الرجوع للتخطيط الأصلي" : "تفعيل تخطيط ERP Pro"}
                aria-label="تخطيط ERP Pro"
                aria-pressed={isErp}
              >
                ERP Pro
              </button>
              {profile && (
                <span
                  style={{
                    fontSize: 12,
                    color: "var(--text2)",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: "var(--green)",
                    }}
                  />
                  {profile.full_name} (
                  {{
                    owner: "مالك",
                    admin: "مدير",
                    accountant: "محاسب",
                    sales: "مبيعات",
                    warehouse: "مخزن",
                    staff: "موظف",
                  }[profile.role] || profile.role}
                  )
                </span>
              )}
              {trialEndsAt &&
                (() => {
                  const trialDate = new Date(trialEndsAt);
                  const trialMidnight = new Date(trialDate.getFullYear(), trialDate.getMonth(), trialDate.getDate());
                  const now = new Date();
                  const nowMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                  const daysLeft = Math.round((trialMidnight - nowMidnight) / 86400000);
                  if (daysLeft > 7) return null;
                  return (
                    <span
                      className="badge"
                      style={{
                        background: daysLeft <= 2 ? "var(--red-bg)" : "var(--amber-bg)",
                        color: daysLeft <= 2 ? "var(--red)" : "var(--amber)",
                      }}
                    >
                      ⏰ باقي {Math.max(daysLeft, 0)} يوم على انتهاء الفترة التجريبية
                    </span>
                  );
                })()}
              {session && SUPABASE_ENABLED && (
                <button className="btn btn-secondary btn-sm" onClick={() => sb.auth.signOut()}>
                  تسجيل الخروج
                </button>
              )}
              {lastSaved && <span className="save-badge">💾 محفوظ {lastSaved}</span>}
              <span
                style={{
                  fontSize: 12,
                  color: "var(--text3)",
                }}
              >
                {todayLabel}
              </span>
            </div>
          </div>
          <div className="content">
            {isErp && currentNav && (
              <div className="erp-page-head">
                <div className="erp-crumbs">
                  <span>{t("group", currentNav.group, lang)}</span>
                  <span aria-hidden="true">›</span>
                  <span>{pageTitles[page]}</span>
                </div>
                <h1 className="erp-page-title">
                  <span className="erp-page-icon" aria-hidden="true">
                    {currentNav.icon}
                  </span>
                  {pageTitles[page]}
                </h1>
              </div>
            )}
            {navItems.some((n) => n.id === page) ? (
              <ReadOnlyGuard active={readOnly}>{pages[page]}</ReadOnlyGuard>
            ) : null}
          </div>
        </main>
      </div>
      {toastMsg && <Toast msg={toastMsg} onHide={() => setToastMsg(null)} />}
    </React.Fragment>
  );
}
