import { hashSecret, verifySecret } from "../../auth/local/crypto.js";
import { createRecoveryCode, normalizeRecoveryCode } from "../../auth/local/recovery.js";
import { createRepository } from "../repository.js";
import { permsToMap } from "../../utils/permissions.js";
import { normalizeSnapshot } from "./data.js";
import { fail, logActivity, newId, now, setActor } from "./shared.js";

export const ASSIGNABLE_ROLES = ["admin", "cashier", "warehouse", "accountant"];

const SESSION_KEY = "unifra_session";
const MAX_ATTEMPTS = 5;
const LOCK_MS = 60000;

const normalizeLogin = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

function checkAccount({ full_name, email, password }) {
  if (!String(full_name || "").trim()) fail("الاسم مطلوب");
  if (normalizeLogin(email).length < 3) fail("اسم المستخدم أو البريد لازم يكون 3 أحرف على الأقل");
  checkSecret(password);
}

function checkSecret(secret) {
  const value = String(secret || "");
  if (!/^\d{4,}$/.test(value) && value.length < 6) {
    fail("استخدم رمز PIN من 4 أرقام على الأقل أو كلمة مرور من 6 أحرف على الأقل");
  }
}

export function createAuth(db, storage) {
  const listeners = new Set();
  let userId = storage?.getItem(SESSION_KEY) || null;
  setActor(userId);
  let pendingRecovery = null;

  const emit = () => listeners.forEach((listener) => listener());

  const setUser = (id) => {
    userId = id;
    setActor(id);
    if (id) storage?.setItem(SESSION_KEY, id);
    else storage?.removeItem(SESSION_KEY);
    emit();
  };

  const write = (work) => db.transaction("rw", db.tables, work);

  const actor = async () => {
    const profile = userId ? await db.profiles.get(userId) : null;
    if (!profile || !profile.is_active) fail("سجّل الدخول أولًا");
    return profile;
  };

  const manager = async () => {
    const me = await actor();
    if (me.role !== "owner" && me.role !== "admin") fail("إدارة المستخدمين متاحة للمالك أو المدير فقط");
    return me;
  };

  const assertRole = (me, role) => {
    if (role === "owner") {
      if (me.role !== "owner") fail("المالك فقط يقدر ينشئ أو يرقّي حساب مالك");
    } else if (!ASSIGNABLE_ROLES.includes(role)) fail("دور غير معروف");
  };

  const target = async (me, id) => {
    const member = await db.profiles.get(id || "");
    if (!member) fail("المستخدم غير موجود");
    if (member.id === me.id) fail("لا يمكنك تعديل دورك أو حالتك أو صلاحياتك بنفسك");
    if (member.role === "owner" && me.role !== "owner") fail("المالك فقط يقدر يعدّل حساب مالك");
    return member;
  };

  const patchMember = (id, changes) =>
    write(async () => {
      const me = await manager();
      const member = await target(me, id);
      if (changes.role) assertRole(me, changes.role);
      await db.profiles.update(member.id, changes);
      await logActivity(db, "update", "profiles", member.id, member.full_name);
    }).then(emit);

  const addAccount = async (profile, credential) => {
    if (await db.profiles.where("email").equals(profile.email).first()) {
      fail("اسم المستخدم مستخدم بالفعل");
    }
    await db.profiles.add(profile);
    await db.credentials.add({ user_id: profile.id, ...credential, failed: 0, locked_until: 0 });
  };

  const saveCredential = async (id, credential) =>
    db.credentials.put({
      ...(await db.credentials.get(id)),
      user_id: id,
      ...credential,
      failed: 0,
      locked_until: 0,
    });

  const importOrganization = async ({ organization, members, ownerId, password, snapshot, flags = [] }) => {
    if (!String(password || "")) fail("كلمة المرور مطلوبة");
    const credential = await hashSecret(password);
    const code = createRecoveryCode();
    credential.recovery = await hashSecret(normalizeRecoveryCode(code));
    await write(async () => {
      if (await hasOwner()) fail("تم إعداد النظام بالفعل");
      await createRepository(db).importSnapshot(normalizeSnapshot(snapshot));
      await db.settings.put({ key: "initialized" });
      await db.organizations.put(organization);
      for (const member of members) {
        if (await db.profiles.where("email").equals(member.email).first()) fail("اسم المستخدم مستخدم بالفعل");
        await db.profiles.add(member);
      }
      await db.credentials.add({ user_id: ownerId, ...credential, failed: 0, locked_until: 0 });
      const stored = await Promise.all([db.products.count(), db.invoices.count(), db.clients.count()]);
      const expected = [snapshot.products, snapshot.invoices, snapshot.clients].map((rows) => rows.length);
      if (stored.some((count, i) => count < expected[i] * 0.99 - 1))
        fail("لم يكتمل حفظ البيانات المستوردة — لم يتم أي تغيير");
      if (flags.length) await db.feature_flags.bulkPut(flags);
    });
    pendingRecovery = code;
    setUser(ownerId);
  };

  const buildProfile = (orgId, { full_name, email }, role) => ({
    id: newId(),
    org_id: orgId,
    full_name: full_name.trim(),
    email: normalizeLogin(email),
    role,
    is_active: true,
    allowed_pages: null,
    created_at: now(),
  });

  const hasOwner = async () => (await db.profiles.where("role").equals("owner").count()) > 0;

  const setupOwner = async ({ organization, owner }) => {
    if (!String(organization?.name || "").trim()) fail("اسم المنشأة مطلوب");
    checkAccount(owner);
    const credential = await hashSecret(owner.password);
    const code = createRecoveryCode();
    credential.recovery = await hashSecret(normalizeRecoveryCode(code));
    const profile = await write(async () => {
      if (await hasOwner()) fail("تم إعداد النظام بالفعل");
      const current = (await db.organizations.toArray())[0];
      const orgId = current?.id || newId();
      const name = organization.name.trim();
      await db.organizations.put({
        ...current,
        id: orgId,
        name,
        name_ar: name,
        phone: organization.phone?.trim() || null,
        address: organization.address?.trim() || null,
        created_at: current?.created_at || now(),
      });
      const row = buildProfile(orgId, owner, "owner");
      await addAccount(row, credential);
      return row;
    });
    pendingRecovery = code;
    setUser(profile.id);
    return profile;
  };

  const signInWithPassword = async ({ email, password }) => {
    const invalid = { data: { session: null }, error: new Error("بيانات الدخول غير صحيحة") };
    const profile = await db.profiles.where("email").equals(normalizeLogin(email)).first();
    const credential = profile && (await db.credentials.get(profile.id));
    if (!credential || !profile.is_active) return invalid;
    if (credential.locked_until > Date.now()) {
      return { ...invalid, error: new Error("محاولات كثيرة خاطئة — استنى دقيقة وحاول تاني") };
    }
    const ok = await verifySecret(String(password || ""), credential);
    await write(async () => {
      const current = await db.credentials.get(profile.id);
      const failed = ok ? 0 : current.failed + 1;
      await db.credentials.update(profile.id, {
        failed: failed % MAX_ATTEMPTS,
        locked_until: failed >= MAX_ATTEMPTS ? Date.now() + LOCK_MS : 0,
      });
    });
    if (!ok) return invalid;
    setUser(profile.id);
    return { data: { session: { user: { id: profile.id } } }, error: null };
  };

  const checkOwnSecret = async (me, password) => {
    const stored = await db.credentials.get(me.id);
    if (!(await verifySecret(String(password || ""), stored))) fail("كلمة المرور الحالية غير صحيحة");
  };

  const recoverOwner = async ({ email, code, password }) => {
    const invalid = "اسم المستخدم أو كود الاسترجاع غير صحيح";
    const profile = await db.profiles.where("email").equals(normalizeLogin(email)).first();
    const stored = profile && (await db.credentials.get(profile.id));
    if (!stored?.recovery || profile.role !== "owner" || !profile.is_active) fail(invalid);
    if (stored.recovery_locked_until > Date.now()) fail("محاولات كثيرة خاطئة — استنى دقيقة وحاول تاني");
    checkSecret(password);
    if (!(await verifySecret(normalizeRecoveryCode(code), stored.recovery))) {
      const failed = (stored.recovery_failed || 0) + 1;
      await db.credentials.update(profile.id, {
        recovery_failed: failed % MAX_ATTEMPTS,
        recovery_locked_until: failed >= MAX_ATTEMPTS ? Date.now() + LOCK_MS : 0,
      });
      fail(invalid);
    }
    const next = createRecoveryCode();
    const credential = await hashSecret(password);
    const recovery = await hashSecret(normalizeRecoveryCode(next));
    await write(async () => {
      const current = await db.credentials.get(profile.id);
      if (current.recovery?.hash !== stored.recovery.hash) fail(invalid);
      await db.credentials.put({ user_id: profile.id, ...credential, recovery, failed: 0, locked_until: 0 });
      await logActivity(db, "update", "profiles", profile.id, profile.full_name);
    });
    pendingRecovery = next;
    setUser(profile.id);
  };

  const procedures = {
    verify_owner_secret: async ({ p_password }) => {
      const me = await actor();
      if (me.role !== "owner") fail("هذه العملية متاحة للمالك فقط");
      await checkOwnSecret(me, p_password);
    },
    regenerate_recovery_code: async ({ p_password }) => {
      const me = await actor();
      if (me.role !== "owner") fail("هذه العملية متاحة للمالك فقط");
      await checkOwnSecret(me, p_password);
      const code = createRecoveryCode();
      const recovery = await hashSecret(normalizeRecoveryCode(code));
      await db.credentials.update(me.id, { recovery, recovery_failed: 0, recovery_locked_until: 0 });
      pendingRecovery = code;
      emit();
    },
    create_member: async (args) => {
      assertRole(await manager(), args.role);
      checkAccount(args);
      const credential = await hashSecret(args.password);
      const row = await write(async () => {
        const me = await manager();
        assertRole(me, args.role);
        const profile = buildProfile(me.org_id, args, args.role);
        await addAccount(profile, credential);
        await logActivity(db, "create", "profiles", profile.id, profile.full_name);
        return profile;
      });
      emit();
      return row;
    },
    update_member_role: ({ p_profile_id, p_role }) => {
      if (!p_role) fail("دور غير معروف");
      return patchMember(p_profile_id, { role: p_role, allowed_pages: null });
    },
    deactivate_member: ({ p_profile_id }) => patchMember(p_profile_id, { is_active: false }),
    reactivate_member: ({ p_profile_id }) => patchMember(p_profile_id, { is_active: true }),
    update_member_permissions: ({ p_profile_id, p_allowed_pages }) =>
      patchMember(p_profile_id, { allowed_pages: permsToMap(p_allowed_pages) }),
    reset_member_secret: async ({ p_profile_id, p_password }) => {
      await target(await manager(), p_profile_id);
      checkSecret(p_password);
      const credential = await hashSecret(p_password);
      await write(async () => {
        const member = await target(await manager(), p_profile_id);
        await saveCredential(member.id, credential);
        await logActivity(db, "update", "profiles", member.id, member.full_name);
      });
    },
    change_own_secret: async ({ p_current, p_password }) => {
      const me = await actor();
      const stored = await db.credentials.get(me.id);
      if (!(await verifySecret(String(p_current || ""), stored))) fail("كلمة المرور الحالية غير صحيحة");
      checkSecret(p_password);
      const credential = await hashSecret(p_password);
      await saveCredential(me.id, credential);
    },
    update_own_name: ({ p_full_name }) =>
      write(async () => {
        const me = await actor();
        if (!String(p_full_name || "").trim()) fail("الاسم مطلوب");
        await db.profiles.update(me.id, { full_name: p_full_name.trim() });
      }).then(emit),
    update_organization: ({ p_name, p_logo_url }) =>
      write(async () => {
        const me = await manager();
        await db.organizations.update(me.org_id, { name: p_name, name_ar: p_name, logo_url: p_logo_url });
      }).then(emit),
    update_organization_details: (args) =>
      write(async () => {
        const me = await manager();
        await db.organizations.update(me.org_id, {
          address: args.p_address,
          phone: args.p_phone,
          whatsapp_phone: args.p_whatsapp_phone,
          tax_number: args.p_tax_number,
          show_address_on_invoice: args.p_show_address,
          show_phone_on_invoice: args.p_show_phone,
          show_whatsapp_on_invoice: args.p_show_whatsapp,
          show_tax_number_on_invoice: args.p_show_tax_number,
          max_total_payables: args.p_max_total_payables,
        });
      }).then(emit),
    set_feature_flag: ({ p_feature_key, p_enabled }) =>
      write(async () => {
        const me = await actor();
        if (me.role !== "owner") fail("تفعيل الخصائص متاح للمالك فقط");
        if (p_feature_key === "core") fail("الخصائص الأساسية لا يمكن إيقافها");
        await db.feature_flags.put({ id: p_feature_key, feature_key: p_feature_key, enabled: !!p_enabled });
      }).then(emit),
  };

  return {
    hasOwner,
    setupOwner,
    importOrganization,
    actor,
    procedures,
    signInWithPassword,
    recoverOwner,
    pendingRecovery: () => pendingRecovery,
    acknowledgeRecovery: () => {
      pendingRecovery = null;
      emit();
    },
    signOut: async () => {
      pendingRecovery = null;
      setUser(null);
      return { error: null };
    },
    getSession: async () => ({ data: { session: userId ? { user: { id: userId } } : null }, error: null }),
    onAuthStateChange: (listener) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  };
}
