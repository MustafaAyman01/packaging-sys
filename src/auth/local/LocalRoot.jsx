import { useCallback, useEffect, useState } from "react";
import { App } from "../../app/App";
import { SplashScreen } from "../../components/SplashScreen";
import { db } from "../../db";
import { DEFAULT_FEATURES, sb } from "../../services/supabaseClient";
import { FirstRunSetup } from "./FirstRunSetup";
import { LocalLogin } from "./LocalLogin";
import { RecoveryCodeScreen } from "./RecoveryScreens";

async function readState() {
  if (!(await sb.auth.hasOwner())) return { status: "setup" };
  const { data } = await sb.auth.getSession();
  const profile = data.session && (await db.profiles.get(data.session.user.id));
  if (!profile?.is_active) return { status: "login" };
  const code = sb.auth.pendingRecovery();
  if (code) return { status: "recovery", code };
  const flags = await db.feature_flags.toArray();
  return {
    status: "ready",
    session: data.session,
    profile,
    features: { ...DEFAULT_FEATURES, ...Object.fromEntries(flags.map((f) => [f.feature_key, f.enabled])) },
  };
}

export function LocalRoot() {
  const [state, setState] = useState({ status: "loading" });

  const refresh = useCallback(
    () => readState().then(setState, (error) => setState({ status: "error", error })),
    []
  );

  useEffect(() => {
    const { data } = sb.auth.onAuthStateChange(refresh);
    refresh();
    return () => data.subscription.unsubscribe();
  }, [refresh]);

  if (state.status === "loading") return <SplashScreen />;
  if (state.status === "error") {
    return <div className="alert alert-danger">تعذّر فتح قاعدة البيانات المحلية: {state.error.message}</div>;
  }
  if (state.status === "setup") return <FirstRunSetup />;
  if (state.status === "recovery") return <RecoveryCodeScreen code={state.code} />;
  if (state.status === "login") return <LocalLogin />;
  return (
    <App key={state.profile.id} features={state.features} session={state.session} profile={state.profile} />
  );
}
