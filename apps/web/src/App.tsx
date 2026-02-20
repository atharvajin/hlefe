// apps/web/src/App.tsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import * as monaco from "monaco-editor";

/* ----------------------------- Types ----------------------------- */

type Issue = {
  id: string;
  runId: string;
  type: string; // "static" | "logic"
  severity: "error" | "warning" | "info";
  title: string;
  message: string;
  lineStart: number | null;
  lineEnd: number | null;

  explanation?: string | null;
  consequence?: string | null;
  minimalFixPlan?: string | null;
  confidence?: number | null;
  hintSteps?: any | null;
};

type HintState = {
  revealed: number;
  total: number;
  shownHints: string[];
};

type AuthUser = {
  id?: string | number;
  email: string;
};

type RecurrenceItem = {
  fingerprint?: string;
  pattern?: string;
  title?: string;
  count: number;
};

type RecurrenceResponse = {
  ok: boolean;
  days: number;
  items: RecurrenceItem[];
};

type WeaknessItem = {
  concept: string;
  count: number;
  patterns: string[];
  examples: string[];
  tip: string;
};

type WeaknessResponse = {
  ok: boolean;
  days: number;
  weaknesses: WeaknessItem[];
};

/* --------------------------- UI helpers -------------------------- */

function toMonacoSeverity(sev: string): monaco.MarkerSeverity {
  switch (sev) {
    case "error":
      return monaco.MarkerSeverity.Error;
    case "warning":
      return monaco.MarkerSeverity.Warning;
    default:
      return monaco.MarkerSeverity.Info;
  }
}

function getHintsArray(hintSteps: any): string[] {
  if (!Array.isArray(hintSteps)) return [];
  return hintSteps.map((x) => String(x)).map((s) => s.trim()).filter(Boolean);
}

/* --------------------------- Styling primitives -------------------------- */

const theme = {
  bg: "#0b0f17",
  panel: "#0f172a",
  card: "#0b1220",
  border: "rgba(255,255,255,0.08)",
  text: "#e5e7eb",
  muted: "rgba(229,231,235,0.70)",
  soft: "rgba(255,255,255,0.06)",
  accent: "#a78bfa",
  accent2: "#22c55e",
  danger: "#ef4444",
  warn: "#f59e0b",
};

function chip(bg: string, fg: string) {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    padding: "6px 10px",
    borderRadius: 999,
    background: bg,
    color: fg,
    fontSize: 12,
    fontWeight: 800 as const,
    border: `1px solid ${theme.border}`,
    lineHeight: 1,
    whiteSpace: "nowrap" as const,
  };
}

function button(variant: "primary" | "secondary" | "ghost" | "danger") {
  const base: React.CSSProperties = {
    borderRadius: 12,
    padding: "10px 12px",
    fontSize: 13,
    fontWeight: 900,
    border: `1px solid ${theme.border}`,
    cursor: "pointer",
    userSelect: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    transition:
      "transform 120ms ease, opacity 120ms ease, background 120ms ease",
    background: "transparent",
    color: theme.text,
  };
  if (variant === "primary")
    return {
      ...base,
      background: "rgba(167,139,250,0.18)",
      border: `1px solid rgba(167,139,250,0.35)`,
    };
  if (variant === "danger")
    return {
      ...base,
      background: "rgba(239,68,68,0.16)",
      border: `1px solid rgba(239,68,68,0.35)`,
    };
  if (variant === "secondary") return { ...base, background: theme.soft };
  return { ...base };
}

function disabledStyle(): React.CSSProperties {
  return { opacity: 0.45, cursor: "not-allowed" };
}

function surface(pad = 12): React.CSSProperties {
  return {
    background: theme.panel,
    border: `1px solid ${theme.border}`,
    borderRadius: 18,
    padding: pad,
    boxShadow: "0 24px 80px rgba(0,0,0,0.35)",
    minWidth: 0,
  };
}

function card(pad = 12): React.CSSProperties {
  return {
    background: theme.card,
    border: `1px solid ${theme.border}`,
    borderRadius: 16,
    padding: pad,
    minWidth: 0,
  };
}

/* --------------------------- Toast (NEW) -------------------------- */

type ToastType = "success" | "error" | "info" | "warning";
type Toast = { id: string; type: ToastType; title?: string; message: string };

function toastBg(t: ToastType) {
  if (t === "success") return "rgba(34,197,94,0.16)";
  if (t === "error") return "rgba(239,68,68,0.16)";
  if (t === "warning") return "rgba(245,158,11,0.16)";
  return "rgba(59,130,246,0.16)";
}

function toastBorder(t: ToastType) {
  if (t === "success") return "rgba(34,197,94,0.35)";
  if (t === "error") return "rgba(239,68,68,0.35)";
  if (t === "warning") return "rgba(245,158,11,0.35)";
  return "rgba(59,130,246,0.35)";
}

function toastDot(t: ToastType) {
  if (t === "success") return "#22c55e";
  if (t === "error") return "#ef4444";
  if (t === "warning") return "#f59e0b";
  return "#3b82f6";
}

function uid() {
  return `${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

/* ----------------------------- Auth (JWT storage) ----------------------------- */

const LS_TOKEN = "hlefe_token";
const LS_EMAIL = "hlefe_email";

function saveToken(token: string, email?: string) {
  localStorage.setItem(LS_TOKEN, token);
  if (email) localStorage.setItem(LS_EMAIL, email);
}
function getToken() {
  return localStorage.getItem(LS_TOKEN);
}
function clearToken() {
  localStorage.removeItem(LS_TOKEN);
  localStorage.removeItem(LS_EMAIL);
}

/* ------------------------------ App ------------------------------ */

export default function App() {
  const API = "http://127.0.0.1:8000";

  /* ------------------------- Auth state ------------------------- */

  const [token, setToken] = useState<string | null>(getToken());
  const [user, setUser] = useState<AuthUser | null>(null);

  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authEmail, setAuthEmail] = useState(
    localStorage.getItem(LS_EMAIL) ?? ""
  );
  const [authPassword, setAuthPassword] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string>("");

  /* --------------------- Toast state (NEW) --------------------- */
  const [toasts, setToasts] = useState<Toast[]>([]);

  const pushToast = (t: Omit<Toast, "id">, ttl = 2800) => {
    const id = uid();
    setToasts((prev) => [{ id, ...t }, ...prev].slice(0, 4));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, ttl);
  };

  const removeToast = (id: string) =>
    setToasts((prev) => prev.filter((x) => x.id !== id));

  /* --------------------- Editor + Analyzer state --------------------- */

  const [code, setCode] = useState(
    `arr=[1,2,3]
for i in range(len(arr)):
    print(arr[i+1])
`
  );

  const [issues, setIssues] = useState<Issue[]>([]);
  const [syntaxValid, setSyntaxValid] = useState<boolean | null>(null);
  const [aiSummary, setAiSummary] = useState<string>("");
  const [loadingAnalyze, setLoadingAnalyze] = useState(false);

  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);

  const [hintStateByIssue, setHintStateByIssue] = useState<
    Record<string, HintState>
  >({});

  const prevCodeRef = useRef<string | null>(null);
  const [canRevert, setCanRevert] = useState(false);

  const [expandedIssueId, setExpandedIssueId] = useState<string | null>(null);

  /* --------------------- Output panel (RUN) state --------------------- */

  const [consoleTab, setConsoleTab] = useState<"output" | "errors">("output");
  const [runLoading, setRunLoading] = useState(false);
  const [stdout, setStdout] = useState("");
  const [stderr, setStderr] = useState("");
  const [exitCode, setExitCode] = useState<number | null>(null);

  /* --------------------- Recurrence widget state --------------------- */

  const [recDays, setRecDays] = useState(30);
  const [recurrence, setRecurrence] = useState<RecurrenceItem[]>([]);
  const [recLoading, setRecLoading] = useState(false);
  const [recError, setRecError] = useState("");

  /* --------------------- Weakness widget state (NEW) --------------------- */

  const [weaknessDays, setWeaknessDays] = useState(30);
  const [weaknesses, setWeaknesses] = useState<WeaknessItem[]>([]);
  const [weakLoading, setWeakLoading] = useState(false);
  const [weakError, setWeakError] = useState("");

  /* --------------------- Right panel tab state --------------------- */
  const [rightTab, setRightTab] = useState<"issues" | "insights">("issues");

  const isLoggedIn = Boolean(token ?? getToken());

  /* --------------------- Auth actions --------------------- */

  const doLogout = (closeModal = true) => {
    clearToken();
    setToken(null);
    setUser(null);
    setIssues([]);
    setSyntaxValid(null);
    setAiSummary("");
    setHintStateByIssue({});
    setRecurrence([]);
    setRecError("");
    setWeaknesses([]);
    setWeakError("");
    setExpandedIssueId(null);
    if (closeModal) setAuthOpen(false);
    pushToast(
      { type: "info", title: "Logged out", message: "Session cleared." },
      2200
    );
  };

  /* --------------------- Shared fetch helper --------------------- */
  async function apiFetch(path: string, init: RequestInit = {}) {
    const headers: Record<string, string> = { ...(init.headers as any) };

    const hasBody = init.body !== undefined && init.body !== null;
    if (hasBody && !headers["Content-Type"])
      headers["Content-Type"] = "application/json";

    const t = token ?? getToken();
    if (t) headers.Authorization = `Bearer ${t}`;

    const res = await fetch(`${API}${path}`, { ...init, headers });

    if (res.status === 401) {
      doLogout(false);
      setAuthMode("login");
      setAuthOpen(true);

      let msg = "Session required. Please log in.";
      try {
        const j = await res.json();
        msg = j?.error || msg;
      } catch {}
      throw new Error(msg);
    }

    return res;
  }

  const fetchMe = async () => {
    try {
      const res = await apiFetch("/api/users/me", { method: "GET" });
      const data = await res.json();
      if (data?.ok && data?.user)
        setUser({ id: data.user.id, email: data.user.email });
    } catch {
      // ignore
    }
  };

  const submitAuth = async () => {
    setAuthError("");
    setAuthLoading(true);
    try {
      const endpoint =
        authMode === "login" ? "/api/auth/login" : "/api/auth/register";
      const res = await fetch(`${API}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: authEmail.trim(),
          password: authPassword,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Auth failed");

      const newToken = data.token as string;
      if (!newToken) throw new Error("No token returned from server");

      saveToken(newToken, authEmail.trim());
      setToken(newToken);
      setUser(data.user ?? { email: authEmail.trim(), id: "me" });
      setAuthPassword("");
      setAuthOpen(false);

      pushToast(
        {
          type: "success",
          title: "Welcome!",
          message:
            authMode === "login"
              ? "Logged in successfully."
              : "Account created.",
        },
        2600
      );

      await refreshRecurrence(30, newToken);
      await refreshWeaknesses(30, newToken);
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      setAuthError(msg);
      pushToast(
        { type: "error", title: "Auth failed", message: msg },
        3600
      );
    } finally {
      setAuthLoading(false);
    }
  };

  /* --------------------- Recurrence calls --------------------- */

  const refreshRecurrence = async (days = recDays, tokenOverride?: string) => {
    setRecError("");
    setRecLoading(true);
    try {
      const t = tokenOverride ?? token ?? getToken();
      if (!t) {
        setRecurrence([]);
        setRecLoading(false);
        return;
      }

      const res = await fetch(
        `${API}/api/users/me/recurrence?days=${encodeURIComponent(days)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${t}` },
        }
      );

      if (res.status === 401) {
        doLogout(false);
        setAuthMode("login");
        setAuthOpen(true);
        throw new Error("Session expired. Please log in again.");
      }

      const data: RecurrenceResponse = await res.json();
      if (!data?.ok)
        throw new Error((data as any)?.error || "Failed to load recurrence");

      setRecDays(data.days ?? days);
      setRecurrence(Array.isArray(data.items) ? data.items : []);
      pushToast(
        { type: "success", title: "Updated", message: "Recurrence refreshed." },
        1800
      );
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      setRecError(msg);
      setRecurrence([]);
      pushToast(
        { type: "error", title: "Recurrence error", message: msg },
        3200
      );
    } finally {
      setRecLoading(false);
    }
  };

  /* --------------------- Weakness calls (NEW) --------------------- */

  const refreshWeaknesses = async (
    days = weaknessDays,
    tokenOverride?: string
  ) => {
    setWeakError("");
    setWeakLoading(true);
    try {
      const t = tokenOverride ?? token ?? getToken();
      if (!t) {
        setWeaknesses([]);
        setWeakLoading(false);
        return;
      }

      const res = await fetch(
        `${API}/api/users/me/weaknesses?days=${encodeURIComponent(days)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${t}` },
        }
      );

      if (res.status === 401) {
        doLogout(false);
        setAuthMode("login");
        setAuthOpen(true);
        throw new Error("Session expired. Please log in again.");
      }

      const data: WeaknessResponse = await res.json();
      if (!data?.ok)
        throw new Error((data as any)?.error || "Failed to load weaknesses");

      setWeaknessDays(data.days ?? days);
      setWeaknesses(Array.isArray(data.weaknesses) ? data.weaknesses : []);
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      setWeakError(msg);
      setWeaknesses([]);
    } finally {
      setWeakLoading(false);
    }
  };

  useEffect(() => {
    const t = getToken();
    if (t) {
      setToken(t);
      fetchMe();
      refreshRecurrence(30, t);
      refreshWeaknesses(30, t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ------------------------- Monaco markers ------------------------- */

  const applyMarkers = (newIssues: Issue[]) => {
    const model = modelRef.current;
    if (!model) return;

    const markers: monaco.editor.IMarkerData[] = newIssues
      .filter((i) => i.lineStart != null)
      .map((i) => {
        const line = i.lineStart ?? 1;
        return {
          severity: toMonacoSeverity(i.severity),
          message: `[${i.type}] ${i.title}: ${i.message}`,
          startLineNumber: line,
          endLineNumber: i.lineEnd ?? line,
          startColumn: 1,
          endColumn: 2,
        };
      });

    monaco.editor.setModelMarkers(model, "hlefe", markers);
  };

  /* ------------------------- Analyzer actions ------------------------- */

  const analyze = async () => {
    const t = token ?? getToken();
    if (!t) {
      setAuthMode("login");
      setAuthOpen(true);
      pushToast(
        { type: "info", title: "Login required", message: "Please login to use Analyze." },
        2600
      );
      return;
    }

    setRightTab("issues");
    setLoadingAnalyze(true);
    setIssues([]);
    setSyntaxValid(null);
    setAiSummary("");
    setHintStateByIssue({});
    setExpandedIssueId(null);

    const model = modelRef.current;
    if (model) monaco.editor.setModelMarkers(model, "hlefe", []);

    try {
      const res = await apiFetch("/api/analyze", {
        method: "POST",
        body: JSON.stringify({ language: "python", code }),
      });

      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Analyze failed");

      setSyntaxValid(Boolean(data.syntaxValid));
      setAiSummary(data.aiSummary ?? "");
      setIssues(data.issues ?? []);
      applyMarkers(data.issues ?? []);
      setExpandedIssueId((data.issues?.[0]?.id as string) ?? null);

      pushToast({
        type: "success",
        title: "Analyze complete",
        message: `Found ${(data.issues?.length ?? 0)} issue(s).`,
      });

      await refreshRecurrence(recDays);
      await refreshWeaknesses(weaknessDays);
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      pushToast({ type: "error", title: "Analyze failed", message: msg }, 3600);
    } finally {
      setLoadingAnalyze(false);
    }
  };

  const jumpToIssue = (i: Issue) => {
    const editor = editorRef.current;
    if (!editor || !i.lineStart) return;
    editor.revealLineInCenter(i.lineStart);
    editor.setPosition({ lineNumber: i.lineStart, column: 1 });
    editor.focus();
  };

  const revealHint = async (issueId: string) => {
    try {
      const res = await apiFetch(`/api/issues/${issueId}/reveal-hint`, {
        method: "POST",
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Reveal hint failed");

      setHintStateByIssue((prev) => ({
        ...prev,
        [issueId]: {
          revealed: data.revealed ?? 0,
          total: data.total ?? 0,
          shownHints: data.shownHints ?? [],
        },
      }));

      pushToast(
        {
          type: "info",
          title: "Hint revealed",
          message: `Unlocked hint ${data.revealed ?? 0}/${data.total ?? 0}.`,
        },
        2200
      );
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      pushToast({ type: "error", title: "Hint failed", message: msg }, 3200);
    }
  };

  const applyFix = async (issueId: string) => {
    try {
      const res = await apiFetch(`/api/issues/${issueId}/reveal-fix`, {
        method: "POST",
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Reveal fix failed");

      const correctedCode = data.correctedCode;
      if (typeof correctedCode !== "string" || !correctedCode.trim())
        throw new Error("No correctedCode returned from server");

      prevCodeRef.current = code;
      setCanRevert(true);
      setCode(correctedCode);

      setStdout("");
      setStderr("");
      setExitCode(null);

      pushToast(
        {
          type: "success",
          title: "Fix applied",
          message: "Code updated in editor. You can Revert if needed.",
        },
        2600
      );
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      pushToast({ type: "error", title: "Fix failed", message: msg }, 3400);
    }
  };

  const revertCode = () => {
    if (!prevCodeRef.current) return;
    setCode(prevCodeRef.current);
    prevCodeRef.current = null;
    setCanRevert(false);
    pushToast(
      { type: "info", title: "Reverted", message: "Restored previous code." },
      2200
    );
  };

  /* ------------------------- RUN (Output) action ------------------------- */

  const runCode = async () => {
    setRunLoading(true);
    setStdout("");
    setStderr("");
    setExitCode(null);
    setConsoleTab("output");

    try {
      const res = await fetch(`${API}/api/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: "python", code }),
      });

      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Run failed");

      setStdout(String(data.stdout ?? ""));
      setStderr(String(data.stderr ?? ""));
      setExitCode(typeof data.exitCode === "number" ? data.exitCode : null);

      if (data.stderr) {
        setConsoleTab("errors");
        pushToast(
          {
            type: "warning",
            title: "Run finished",
            message: "Program produced errors (check Errors tab).",
          },
          2600
        );
      } else {
        pushToast(
          {
            type: "success",
            title: "Run finished",
            message: "Program executed successfully.",
          },
          2200
        );
      }
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      setStderr(msg);
      setConsoleTab("errors");
      setExitCode(1);
      pushToast({ type: "error", title: "Run failed", message: msg }, 3400);
    } finally {
      setRunLoading(false);
    }
  };

  /* ------------------------- Derived values ------------------------- */

  const summary = useMemo(() => {
    const errors = issues.filter((i) => i.severity === "error").length;
    const warnings = issues.filter((i) => i.severity === "warning").length;
    const infos = issues.filter((i) => i.severity === "info").length;
    return { errors, warnings, infos, total: issues.length };
  }, [issues]);

  const syntaxBadge = useMemo(() => {
    if (syntaxValid === null) return chip("rgba(255,255,255,0.08)", theme.text);
    return syntaxValid
      ? chip("rgba(34,197,94,0.18)", "#86efac")
      : chip("rgba(239,68,68,0.18)", "#fecaca");
  }, [syntaxValid]);

  const severityChip = (sev: Issue["severity"]) => {
    if (sev === "error") return chip("rgba(239,68,68,0.18)", "#fecaca");
    if (sev === "warning") return chip("rgba(245,158,11,0.18)", "#fde68a");
    return chip("rgba(59,130,246,0.18)", "#bfdbfe");
  };

  /* ------------------------- Auth modal UI ------------------------- */

  const Modal = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
    if (!open) return null;

    return (
      <div
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(0,0,0,0.55)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
          zIndex: 999,
        }}
      >
        <div style={{ width: "min(460px, 100%)", ...surface(0), overflow: "hidden" }}>
          <div
            style={{
              padding: 14,
              borderBottom: `1px solid ${theme.border}`,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              background: "rgba(255,255,255,0.03)",
            }}
          >
            <div style={{ fontWeight: 950, fontSize: 14, color: theme.text }}>
              {authMode === "login" ? "Sign in" : "Create account"}
            </div>
            <button style={button("ghost")} onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>

          <div style={{ padding: 14 }}>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <button
                style={button(authMode === "login" ? "primary" : "secondary")}
                onClick={() => {
                  setAuthMode("login");
                  setAuthError("");
                }}
              >
                Login
              </button>
              <button
                style={button(authMode === "register" ? "primary" : "secondary")}
                onClick={() => {
                  setAuthMode("register");
                  setAuthError("");
                }}
              >
                Sign up
              </button>
            </div>

            <div style={{ display: "grid", gap: 10 }}>
              <input
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="Email"
                style={{
                  borderRadius: 12,
                  padding: "12px 12px",
                  border: `1px solid ${theme.border}`,
                  fontSize: 14,
                  background: "rgba(255,255,255,0.05)",
                  color: theme.text,
                  outline: "none",
                }}
              />
              <input
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="Password"
                type="password"
                style={{
                  borderRadius: 12,
                  padding: "12px 12px",
                  border: `1px solid ${theme.border}`,
                  fontSize: 14,
                  background: "rgba(255,255,255,0.05)",
                  color: theme.text,
                  outline: "none",
                }}
              />

              <button
                style={{ ...button("primary"), ...(authLoading ? disabledStyle() : {}) }}
                disabled={authLoading}
                onClick={submitAuth}
              >
                {authLoading ? "Please wait..." : authMode === "login" ? "Sign in" : "Create account"}
              </button>

              {authError ? (
                <div style={{ fontSize: 12, color: "#fecaca", background: "rgba(239,68,68,0.12)", padding: 10, borderRadius: 12 }}>
                  {authError}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: theme.muted, lineHeight: 1.5 }}>
                  Login enables <b>Hints</b>, <b>Fix</b>, and <b>Recurrence Analytics</b>.
                </div>
              )}
            </div>
          </div>

          <div style={{ padding: 14, borderTop: `1px solid ${theme.border}`, fontSize: 12, color: theme.muted }}>
            You can use <b>Run</b> as guest. <b>Analyze</b>, hints, fixes need login.
          </div>
        </div>
      </div>
    );
  };

  /* ----------------------------- UI ----------------------------- */

  return (
    <>
      <div
        style={{
          height: "100vh",
          background: theme.bg,
          color: theme.text,
          display: "grid",
          gridTemplateColumns: "1fr 460px",
          gap: 14,
          padding: 14,
          minWidth: 0,
        }}
      >
        {/* LEFT PANEL */}
        <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Header */}
          <div style={{ ...surface(14), display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <div style={{ fontSize: 16, fontWeight: 950, letterSpacing: 0.2 }}>HLEFE</div>
                <span style={syntaxBadge}>{syntaxValid === null ? "Not analyzed" : syntaxValid ? "Syntax ✅" : "Syntax ❌"}</span>
                <span style={chip("rgba(255,255,255,0.08)", theme.text)}>Issues: {summary.total}</span>
                <span style={chip("rgba(255,255,255,0.08)", theme.text)}>
                  {summary.errors}E / {summary.warnings}W / {summary.infos}I
                </span>
                {exitCode !== null ? (
                  <span style={exitCode === 0 ? chip("rgba(34,197,94,0.18)", "#86efac") : chip("rgba(239,68,68,0.18)", "#fecaca")}>
                    Exit: {exitCode}
                  </span>
                ) : null}
              </div>
              <div style={{ fontSize: 12, color: theme.muted }}>
                Run executes code. Analyze detects issues, hints and apply fix (login required).
              </div>
            </div>

            {/* Actions */}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              {isLoggedIn ? (
                <>
                  <span style={chip("rgba(255,255,255,0.08)", theme.text)}>{user?.email ?? authEmail}</span>
                  <button style={button("ghost")} onClick={() => doLogout()}>
                    Logout
                  </button>
                </>
              ) : (
                <>
                  <button
                    style={button("secondary")}
                    onClick={() => {
                      setAuthMode("login");
                      setAuthOpen(true);
                    }}
                  >
                    Login
                  </button>
                  <button
                    style={button("primary")}
                    onClick={() => {
                      setAuthMode("register");
                      setAuthOpen(true);
                    }}
                  >
                    Sign up
                  </button>
                </>
              )}

              <button
                style={{ ...button("primary"), ...(loadingAnalyze || !isLoggedIn ? disabledStyle() : {}) }}
                onClick={analyze}
                disabled={loadingAnalyze || !isLoggedIn}
                title={!isLoggedIn ? "Login required to Analyze" : "Analyze code"}
              >
                {loadingAnalyze ? "Analyzing..." : "Analyze"}
              </button>

              <button style={{ ...button("secondary"), ...(runLoading ? disabledStyle() : {}) }} onClick={runCode} disabled={runLoading}>
                {runLoading ? "Running..." : "Run"}
              </button>

              <button style={{ ...button("secondary"), ...(!canRevert ? disabledStyle() : {}) }} onClick={revertCode} disabled={!canRevert}>
                Revert
              </button>
            </div>
          </div>

          {/* Editor */}
          <div style={{ ...surface(0), overflow: "hidden", flex: 1, minHeight: 0 }}>
            <Editor
              height="100%"
              defaultLanguage="python"
              value={code}
              onChange={(v) => setCode(v ?? "")}
              onMount={(editor) => {
                editorRef.current = editor;
                modelRef.current = editor.getModel();
                editor.layout();
              }}
              options={{
                fontSize: 14,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                padding: { top: 14, bottom: 14 },
                roundedSelection: true,
                renderLineHighlight: "all",
                wordWrap: "on",
              }}
            />
          </div>

          {/* Console */}
          <div style={{ ...surface(0), overflow: "hidden" }}>
            <div style={{ padding: 10, borderBottom: `1px solid ${theme.border}`, display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: 8 }}>
                <button style={button(consoleTab === "output" ? "primary" : "secondary")} onClick={() => setConsoleTab("output")}>
                  Output
                </button>
                <button style={button(consoleTab === "errors" ? "primary" : "secondary")} onClick={() => setConsoleTab("errors")}>
                  Errors
                </button>
              </div>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <span style={chip("rgba(255,255,255,0.08)", theme.text)}>Exit: {exitCode ?? "—"}</span>
                <button
                  style={button("ghost")}
                  onClick={() => {
                    setStdout("");
                    setStderr("");
                    setExitCode(null);
                    pushToast({ type: "info", title: "Cleared", message: "Console cleared." }, 1600);
                  }}
                >
                  Clear console
                </button>
              </div>
            </div>

            <div
              style={{
                background: "#070b12",
                color: theme.text,
                padding: 12,
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
                fontSize: 12.5,
                lineHeight: 1.65,
                minHeight: 160,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {consoleTab === "output" ? (
                stdout ? (
                  stdout
                ) : (
                  <span style={{ opacity: 0.7 }}>Run your code to see output here.</span>
                )
              ) : stderr ? (
                stderr
              ) : (
                <span style={{ opacity: 0.7 }}>No errors.</span>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT PANEL */}
        <div style={{ ...surface(12), minWidth: 0, display: "flex", flexDirection: "column", gap: 12, minHeight: 0 }}>
          {/* Right header */}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
            <div style={{ fontWeight: 950, fontSize: 14 }}>Inspector</div>
            <div style={{ display: "flex", gap: 8 }}>
              <button style={button(rightTab === "issues" ? "primary" : "secondary")} onClick={() => setRightTab("issues")}>
                Issues
              </button>
              <button style={button(rightTab === "insights" ? "primary" : "secondary")} onClick={() => setRightTab("insights")}>
                Insights
              </button>
            </div>
          </div>

          {/* ✅ Scroll container lives here, so INSIGHTS can scroll independently */}
          <div style={{ minHeight: 0, flex: 1, overflow: "hidden" }}>
            {rightTab === "issues" ? (
              <div style={{ height: "100%", display: "flex", flexDirection: "column", gap: 10, minHeight: 0 }}>
                <div style={{ ...card(12), background: "rgba(167,139,250,0.08)", border: `1px solid rgba(167,139,250,0.22)` }}>
                  <div style={{ fontSize: 12, fontWeight: 950, color: "#ddd6fe" }}>AI Summary</div>
                  <div style={{ marginTop: 6, fontSize: 13, lineHeight: 1.55, color: theme.text }}>
                    {aiSummary || "Analyze code to get a summary."}
                  </div>
                </div>

                <div style={{ flex: 1, minHeight: 0, overflow: "auto", paddingRight: 6 }}>
                  {issues.length === 0 ? (
                    <div style={card(14)}>
                      <div style={{ fontWeight: 950 }}>No issues</div>
                      <div style={{ marginTop: 6, color: theme.muted, lineHeight: 1.55, fontSize: 13 }}>
                        {isLoggedIn ? "Click Analyze to detect issues." : "Login to use Analyze, hints & fixes."}
                      </div>
                    </div>
                  ) : (
                    issues.map((i) => {
                      const isLogic = i.type === "logic";
                      const hintsFromDb = getHintsArray(i.hintSteps);

                      const state = hintStateByIssue[i.id];
                      const revealed = state?.revealed ?? 0;
                      const total = state?.total ?? hintsFromDb.length;
                      const shownHints = state?.shownHints ?? [];
                      const allHintsRevealed = total > 0 ? revealed >= total : true;

                      const expanded = expandedIssueId === i.id;

                      return (
                        <div key={i.id} style={{ ...card(12), marginBottom: 10 }}>
                          <button
                            onClick={() => setExpandedIssueId(expanded ? null : i.id)}
                            style={{
                              width: "100%",
                              textAlign: "left",
                              background: "transparent",
                              border: "none",
                              padding: 0,
                              color: theme.text,
                              cursor: "pointer",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 950, fontSize: 13, lineHeight: 1.25 }}>{i.title}</div>
                                <div style={{ marginTop: 6, fontSize: 12, color: theme.muted }}>
                                  {i.lineStart ? `Line ${i.lineStart}` : "—"} • {i.type.toUpperCase()}
                                </div>
                              </div>

                              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                                <span style={severityChip(i.severity)}>{i.severity.toUpperCase()}</span>
                                <span style={chip("rgba(255,255,255,0.08)", theme.text)}>{expanded ? "Collapse" : "Expand"}</span>
                              </div>
                            </div>
                          </button>

                          {expanded ? (
                            <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
                              <div style={{ padding: 12, borderRadius: 14, background: "rgba(255,255,255,0.04)", border: `1px solid ${theme.border}` }}>
                                <div style={{ fontSize: 12, fontWeight: 950, color: theme.muted }}>Details</div>
                                <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.6 }}>
                                  {isLogic ? (i.explanation ?? i.message) : i.message}
                                </div>
                                {i.consequence ? (
                                  <div style={{ marginTop: 10, color: theme.muted, fontSize: 13, lineHeight: 1.55 }}>
                                    <b style={{ color: theme.text }}>Consequence:</b> {i.consequence}
                                  </div>
                                ) : null}
                              </div>

                              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                                <button style={button("secondary")} onClick={() => jumpToIssue(i)}>
                                  Jump to line
                                </button>

                                {isLogic && hintsFromDb.length > 0 ? (
                                  <button style={button("secondary")} onClick={() => revealHint(i.id)}>
                                    Reveal hint ({revealed}/{total})
                                  </button>
                                ) : null}

                                {isLogic ? (
                                  <button
                                    style={{ ...button("primary"), ...(!allHintsRevealed ? disabledStyle() : {}) }}
                                    onClick={() => applyFix(i.id)}
                                    disabled={!allHintsRevealed}
                                    title={!allHintsRevealed ? "Reveal all hints first" : "Apply corrected code in editor"}
                                  >
                                    Apply fix
                                  </button>
                                ) : null}
                              </div>

                              {shownHints.length > 0 ? (
                                <div style={{ padding: 12, borderRadius: 14, background: "rgba(34,197,94,0.06)", border: `1px solid rgba(34,197,94,0.18)` }}>
                                  <div style={{ fontSize: 12, fontWeight: 950, color: "#86efac" }}>Hints revealed</div>
                                  <ul style={{ marginTop: 10, paddingLeft: 18, fontSize: 13, lineHeight: 1.65 }}>
                                    {shownHints.map((h, idx) => (
                                      <li key={idx} style={{ marginBottom: 6 }}>
                                        {h}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}

                              {typeof i.confidence === "number" ? (
                                <div style={{ fontSize: 12, color: theme.muted }}>
                                  Confidence: {(i.confidence * 100).toFixed(0)}%
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>

                <div style={{ fontSize: 12, color: theme.muted }}>Tip: Expand an issue to reveal hints + apply fix.</div>
              </div>
            ) : (
              /* ✅ INSIGHTS TAB (NOW SCROLLABLE) */
              <div
                style={{
                  height: "100%",
                  minHeight: 0,
                  overflowY: "auto", // ✅ THIS enables scroll
                  paddingRight: 6,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                {/* Weaknesses */}
                <div style={card(12)}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                    <div style={{ fontWeight: 950, fontSize: 14 }}>Concept weaknesses</div>
                    <span style={chip("rgba(255,255,255,0.08)", theme.text)}>{isLoggedIn ? `Last ${weaknessDays}d` : "Login required"}</span>
                  </div>

                  {!isLoggedIn ? (
                    <div style={{ marginTop: 10, fontSize: 13, color: theme.muted, lineHeight: 1.55 }}>
                      Login to see which concepts you struggle with most (indexing, loops, conditions, etc.).
                    </div>
                  ) : (
                    <>
                      <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <select
                          value={weaknessDays}
                          onChange={(e) => setWeaknessDays(Number(e.target.value))}
                          style={{
                            borderRadius: 12,
                            padding: "10px 10px",
                            border: `1px solid ${theme.border}`,
                            fontWeight: 800,
                            fontSize: 13,
                            background: "rgba(255,255,255,0.05)",
                            color: theme.text,
                            outline: "none",
                          }}
                        >
                          <option value={7}>Last 7 days</option>
                          <option value={30}>Last 30 days</option>
                          <option value={90}>Last 90 days</option>
                        </select>

                        <button
                          style={{ ...button("secondary"), ...(weakLoading ? disabledStyle() : {}) }}
                          disabled={weakLoading}
                          onClick={() => refreshWeaknesses(weaknessDays)}
                        >
                          {weakLoading ? "Loading..." : "Refresh"}
                        </button>
                      </div>

                      {weakError ? (
                        <div style={{ marginTop: 10, fontSize: 12, color: "#fecaca", background: "rgba(239,68,68,0.10)", padding: 10, borderRadius: 12 }}>
                          {weakError}
                        </div>
                      ) : null}

                      <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
                        {weaknesses.length === 0 ? (
                          <div style={{ fontSize: 13, color: theme.muted, lineHeight: 1.55 }}>
                            No weakness data yet. Analyze some code, then refresh.
                          </div>
                        ) : (
                          weaknesses.slice(0, 6).map((w, idx) => (
                            <div
                              key={`${w.concept}_${idx}`}
                              style={{
                                border: `1px solid ${theme.border}`,
                                borderRadius: 14,
                                padding: 12,
                                background: "rgba(255,255,255,0.03)",
                                display: "grid",
                                gap: 8,
                              }}
                            >
                              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                                <div style={{ fontWeight: 950, fontSize: 13 }}>{w.concept}</div>
                                <span style={chip("rgba(245,158,11,0.18)", "#fde68a")}>× {w.count}</span>
                              </div>

                              <div style={{ fontSize: 12, color: theme.muted, lineHeight: 1.55 }}>
                                <b style={{ color: theme.text }}>Tip:</b> {w.tip}
                              </div>

                              {w.patterns?.length ? (
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                  {w.patterns.slice(0, 6).map((p) => (
                                    <span key={p} style={chip("rgba(167,139,250,0.12)", "#ddd6fe")}>
                                      {p}
                                    </span>
                                  ))}
                                </div>
                              ) : null}

                              {w.examples?.length ? (
                                <div style={{ fontSize: 12, color: theme.muted }}>
                                  <b style={{ color: theme.text }}>Examples:</b> {w.examples.join(" • ")}
                                </div>
                              ) : null}
                            </div>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>

                {/* Recurrence */}
                <div style={card(12)}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                    <div style={{ fontWeight: 950, fontSize: 14 }}>Recurring mistakes</div>
                    <span style={chip("rgba(255,255,255,0.08)", theme.text)}>{isLoggedIn ? `Last ${recDays}d` : "Login required"}</span>
                  </div>

                  {!isLoggedIn ? (
                    <div style={{ marginTop: 10, fontSize: 13, color: theme.muted, lineHeight: 1.55 }}>
                      Login to see patterns you repeat (off-by-one, unreachable code, etc.).
                    </div>
                  ) : (
                    <>
                      <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <select
                          value={recDays}
                          onChange={(e) => setRecDays(Number(e.target.value))}
                          style={{
                            borderRadius: 12,
                            padding: "10px 10px",
                            border: `1px solid ${theme.border}`,
                            fontWeight: 800,
                            fontSize: 13,
                            background: "rgba(255,255,255,0.05)",
                            color: theme.text,
                            outline: "none",
                          }}
                        >
                          <option value={7}>Last 7 days</option>
                          <option value={30}>Last 30 days</option>
                          <option value={90}>Last 90 days</option>
                        </select>

                        <button
                          style={{ ...button("secondary"), ...(recLoading ? disabledStyle() : {}) }}
                          disabled={recLoading}
                          onClick={() => refreshRecurrence(recDays)}
                        >
                          {recLoading ? "Loading..." : "Refresh"}
                        </button>
                      </div>

                      {recError ? (
                        <div style={{ marginTop: 10, fontSize: 12, color: "#fecaca", background: "rgba(239,68,68,0.10)", padding: 10, borderRadius: 12 }}>
                          {recError}
                        </div>
                      ) : null}

                      <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
                        {recurrence.length === 0 ? (
                          <div style={{ fontSize: 13, color: theme.muted, lineHeight: 1.55 }}>
                            No recurrence data yet. Analyze a few codes, then refresh.
                          </div>
                        ) : (
                          recurrence.slice(0, 8).map((r, idx) => (
                            <div
                              key={`${r.fingerprint ?? r.pattern ?? r.title ?? idx}`}
                              style={{
                                border: `1px solid ${theme.border}`,
                                borderRadius: 14,
                                padding: 12,
                                display: "flex",
                                justifyContent: "space-between",
                                gap: 10,
                                alignItems: "center",
                                background: "rgba(255,255,255,0.03)",
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 950, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {r.title ?? r.pattern ?? "Pattern"}
                                </div>
                                <div style={{ fontSize: 12, color: theme.muted, marginTop: 4 }}>
                                  {r.pattern ? `Pattern: ${r.pattern}` : r.fingerprint ? `ID: ${String(r.fingerprint).slice(0, 10)}…` : "—"}
                                </div>
                              </div>
                              <span style={chip("rgba(245,158,11,0.18)", "#fde68a")}>× {r.count}</span>
                            </div>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>

                {/* AI Summary (full) */}
                <div style={card(12)}>
                  <div style={{ fontWeight: 950, fontSize: 14 }}>AI Summary</div>
                  <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.65, color: theme.text }}>
                    {aiSummary || "Analyze code to get a summary."}
                  </div>
                </div>

                <div style={{ fontSize: 12, color: theme.muted }}>
                  Tip: Use <b>Issues</b> tab for fixing. Use <b>Insights</b> for analytics.
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Toast stack (NEW) */}
      <div
        style={{
          position: "fixed",
          top: 14,
          right: 14,
          zIndex: 2000,
          display: "grid",
          gap: 10,
          width: "min(360px, calc(100vw - 28px))",
        }}
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            style={{
              background: toastBg(t.type),
              border: `1px solid ${toastBorder(t.type)}`,
              borderRadius: 14,
              padding: 12,
              boxShadow: "0 24px 60px rgba(0,0,0,0.45)",
              backdropFilter: "blur(10px)",
              display: "flex",
              justifyContent: "space-between",
              gap: 10,
              alignItems: "flex-start",
              animation: "hlefe_toast_in 160ms ease-out",
            }}
          >
            <div style={{ display: "flex", gap: 10, minWidth: 0 }}>
              <div
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 999,
                  background: toastDot(t.type),
                  marginTop: 4,
                  flex: "0 0 auto",
                }}
              />
              <div style={{ minWidth: 0 }}>
                {t.title ? (
                  <div style={{ fontWeight: 950, fontSize: 13, lineHeight: 1.2, color: theme.text }}>
                    {t.title}
                  </div>
                ) : null}
                <div style={{ marginTop: t.title ? 6 : 0, fontSize: 12.5, lineHeight: 1.45, color: theme.text, opacity: 0.92 }}>
                  {t.message}
                </div>
              </div>
            </div>
            <button
              onClick={() => removeToast(t.id)}
              style={{
                ...button("ghost"),
                padding: "6px 8px",
                borderRadius: 10,
              }}
              aria-label="Dismiss"
              title="Dismiss"
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      <style>{`
        @keyframes hlefe_toast_in {
          from { transform: translateY(-8px); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
      `}</style>

      <Modal
        open={authOpen}
        onClose={() => {
          setAuthOpen(false);
          setAuthError("");
        }}
      />
    </>
  );
}