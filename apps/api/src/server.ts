import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import { prisma } from "./db.js";
import { spawn } from "node:child_process";
import path from "node:path";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { detectLogicalIssuesAI } from "./ai/logical.js";
import { GoogleGenerativeAI } from "@google/generative-ai";

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

/* ---------------------------- Config ---------------------------- */
const JWT_SECRET = process.env.JWT_SECRET || "";
if (!JWT_SECRET) app.log.warn("JWT_SECRET is missing. Auth endpoints will fail.");

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-2.5-flash-lite";

/* ---------------------------- Schemas ---------------------------- */
const AnalyzeSchema = z.object({
  language: z.literal("python"),
  code: z.string().min(1),
});

const RunSchema = z.object({
  language: z.literal("python"),
  code: z.string().min(1),
});

const RegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).max(72),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

type AuthUser = { userId: string; email: string };

/* ---------------------------- Auth helpers ---------------------------- */
function signToken(payload: AuthUser) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" });
}

function verifyToken(token: string): AuthUser {
  return jwt.verify(token, JWT_SECRET) as AuthUser;
}

async function requireAuth(req: any, reply: any) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return reply.code(401).send({ ok: false, error: "Missing Authorization Bearer token" });
  }
  const token = auth.slice("Bearer ".length);
  try {
    const decoded = verifyToken(token);
    req.user = decoded;
  } catch {
    return reply.code(401).send({ ok: false, error: "Invalid/expired token" });
  }
}

/* ---------------------------- Python analyzer runner ---------------------------- */
function runPythonAnalyzer(code: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(process.cwd(), "analyzers", "python_analyzer.py");
    const py = spawn("python", [scriptPath], { stdio: ["pipe", "pipe", "pipe"] });

    let out = "";
    let err = "";

    py.stdout.on("data", (d) => (out += d.toString()));
    py.stderr.on("data", (d) => (err += d.toString()));

    py.on("close", (codeExit) => {
      if (codeExit !== 0) return reject(new Error(`Analyzer failed: ${err || out}`));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`Analyzer returned non-JSON: ${out}`));
      }
    });

    py.stdin.write(JSON.stringify({ code }));
    py.stdin.end();
  });
}

/* ---------------------------- Python runtime (RUN) ---------------------------- */
function runPythonCode(code: string, timeoutMs = 2500): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    // -u => unbuffered (output shows immediately)
    const py = spawn("python", ["-u", "-c", code], { stdio: ["ignore", "pipe", "pipe"] });

    let stdout = "";
    let stderr = "";
    let finished = false;

    const timer = setTimeout(() => {
      if (finished) return;
      try {
        py.kill("SIGKILL");
      } catch {}
      finished = true;
      resolve({ stdout, stderr: (stderr || "") + "\n[Timed out]", exitCode: 124 });
    }, timeoutMs);

    py.stdout.on("data", (d) => (stdout += d.toString()));
    py.stderr.on("data", (d) => (stderr += d.toString()));

    py.on("close", (exitCode) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: exitCode ?? 0 });
    });
  });
}

function isUnsafePython(code: string): boolean {
  // Minimal safety guardrails
  const banned = [
    "import os",
    "import subprocess",
    "subprocess.",
    "os.",
    "open(",
    "__import__",
    "eval(",
    "exec(",
    "socket",
    "shutil",
    "pathlib",
  ];
  const lower = code.toLowerCase();
  return banned.some((b) => lower.includes(b));
}

/* ---------------------------- Helpers ---------------------------- */
function getHintArray(hintSteps: unknown): string[] {
  if (!Array.isArray(hintSteps)) return [];
  return hintSteps
    .map((h) => String(h))
    .map((h) => h.trim())
    .filter(Boolean);
}

function classifyPattern(title: string, message: string): string {
  const t = `${title} ${message}`.toLowerCase();
  if (t.includes("off-by-one") || (t.includes("index") && t.includes("out of range"))) return "OFF_BY_ONE";
  if (t.includes("unreachable")) return "UNREACHABLE_CODE";
  if (t.includes("infinite") || (t.includes("never") && t.includes("terminat"))) return "INFINITE_LOOP";
  if (t.includes("always true") || t.includes("always false")) return "TAUTOLOGY_CONDITION";
  if (t.includes("null") || (t.includes("none") && t.includes("access"))) return "NULL_DEREFERENCE";
  return "OTHER_LOGIC";
}

function normalizeTitle(s: string) {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

function makeFingerprint(args: { language: string; type: string; title: string; pattern: string; lineStart: number | null; }): string {
  const lineBucket = args.lineStart ? Math.floor(args.lineStart / 3) * 3 : 0;
  return `${args.language}|${args.type}|${args.pattern}|${normalizeTitle(args.title)}|L${lineBucket}`;
}

/* -------------------- Concept Weakness Detection (NEW) -------------------- */

function mapToConcept(pattern: string | null | undefined, title: string | null | undefined) {
  const p = String(pattern ?? "").toUpperCase();
  const t = String(title ?? "").toLowerCase();

  // Pattern-first mapping
  if (p === "OFF_BY_ONE") {
    return {
      concept: "Indexing & boundaries",
      tip: "Check loop ranges and index access (i, i+1, len-1).",
    };
  }
  if (p === "INFINITE_LOOP") {
    return {
      concept: "Loop termination & progress",
      tip: "Ensure loop variables change and there is a reachable break/exit condition.",
    };
  }
  if (p === "UNREACHABLE_CODE") {
    return {
      concept: "Control flow & reachability",
      tip: "Re-check return/break placement and condition branches.",
    };
  }
  if (p === "TAUTOLOGY_CONDITION") {
    return {
      concept: "Boolean logic & conditions",
      tip: "Simplify conditions; verify comparisons and operator precedence.",
    };
  }
  if (p === "NULL_DEREFERENCE") {
    return {
      concept: "Null/None safety",
      tip: "Guard access with checks and handle empty/None cases first.",
    };
  }

  // Title-keyword fallback mapping
  if (t.includes("index") || t.includes("out of range") || t.includes("bounds")) {
    return { concept: "Indexing & boundaries", tip: "Validate indices and array lengths before access." };
  }
  if (t.includes("loop") || t.includes("terminate") || t.includes("infinite")) {
    return { concept: "Loop termination & progress", tip: "Ensure each iteration moves toward stopping." };
  }
  if (t.includes("condition") || t.includes("always true") || t.includes("always false")) {
    return { concept: "Boolean logic & conditions", tip: "Test conditions with edge cases; reduce complex expressions." };
  }
  if (t.includes("none") || t.includes("null")) {
    return { concept: "Null/None safety", tip: "Handle None early and validate inputs." };
  }
  if (t.includes("type") || t.includes("cast") || t.includes("convert")) {
    return { concept: "Types & data conversion", tip: "Confirm types before operations and cast carefully." };
  }

  return { concept: "General logic", tip: "Re-check edge cases and validate assumptions with small tests." };
}

/* ---------------------------- Auth Routes ---------------------------- */
app.post("/api/auth/register", async (req, reply) => {
  const parsed = RegisterSchema.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send({ ok: false, error: "Invalid body" });

  const { email, password } = parsed.data;
  const exists = await prisma.user.findUnique({ where: { email } });
  if (exists) return reply.code(409).send({ ok: false, error: "Email already registered" });

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({ data: { email, passwordHash } });

  const token = signToken({ userId: String(user.id), email: user.email });
  return reply.send({ ok: true, token, user: { id: user.id, email: user.email } });
});

app.post("/api/auth/login", async (req, reply) => {
  const parsed = LoginSchema.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send({ ok: false, error: "Invalid body" });

  const { email, password } = parsed.data;
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return reply.code(401).send({ ok: false, error: "Invalid credentials" });

  const ok = await bcrypt.compare(password, (user as any).passwordHash);
  if (!ok) return reply.code(401).send({ ok: false, error: "Invalid credentials" });

  const token = signToken({ userId: String(user.id), email: user.email });
  return reply.send({ ok: true, token, user: { id: user.id, email: user.email } });
});

app.get("/api/users/me", { preHandler: requireAuth }, async (req: any) => {
  const u = await prisma.user.findUnique({ where: { id: req.user.userId } });
  if (!u) return { ok: false, error: "User not found" };
  return { ok: true, user: { id: u.id, email: u.email, createdAt: (u as any).createdAt } };
});

/* ---------------------------- RUN Route (Output panel) ---------------------------- */
app.post("/api/run", async (req, reply) => {
  const parsed = RunSchema.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send({ ok: false, error: "Invalid body" });

  const { code } = parsed.data;
  if (isUnsafePython(code)) {
    return reply.code(400).send({
      ok: false,
      error: "Unsafe operations are blocked in the runtime (os/subprocess/files/network).",
    });
  }

  try {
    const result = await runPythonCode(code, 2500);
    return reply.send({ ok: true, ...result });
  } catch (e: any) {
    return reply.code(500).send({ ok: false, error: e?.message ?? String(e) });
  }
});

/* ---------------------------- Analyze Route (Protected) ---------------------------- */
app.post("/api/analyze", { preHandler: requireAuth }, async (req: any, reply) => {
  const parsed = AnalyzeSchema.safeParse(req.body);
  if (!parsed.success) {
    return reply.code(400).send({
      ok: false,
      error: "Invalid request body",
      details: parsed.error.flatten(),
      received: req.body ?? null,
    });
  }

  const { language, code } = parsed.data;
  const userId = req.user.userId as string;

  // 1) Save submission
  const submission = await prisma.submission.create({
    data: { language, code, userId },
  });

  // 2) Run analyzer
  let analyzerResult: any;
  try {
    analyzerResult = await runPythonAnalyzer(code);
  } catch (e: any) {
    await prisma.analysisRun.create({
      data: {
        submissionId: submission.id,
        status: "failed",
        syntaxValid: false,
        rawResult: { error: e?.message ?? String(e) },
      },
    });
    return reply.code(500).send({ ok: false, error: e?.message ?? String(e) });
  }

  const syntaxValid = Boolean(analyzerResult?.syntax?.valid);
  const staticIssues = Array.isArray(analyzerResult?.issues) ? analyzerResult.issues : [];

  // 3) AI logical detection
  let aiLogic = { issues: [] as any[], summary: "" };
  if (syntaxValid) {
    try {
      const staticIssuesForAI = staticIssues.map((i: any) => ({
        title: i.title ?? "Issue",
        message: i.message ?? "",
        lineStart: i.lineStart ?? null,
        severity: i.severity ?? "info",
      }));
      aiLogic = await detectLogicalIssuesAI({ language: "python", code, staticIssues: staticIssuesForAI });
    } catch (e: any) {
      aiLogic = { issues: [], summary: `AI step failed: ${e?.message ?? String(e)}` };
    }
  } else {
    aiLogic = { issues: [], summary: "Skipped AI step because syntax is invalid." };
  }

  const aiIssuesForDb = (aiLogic.issues ?? []).map((x: any) => ({
    type: "logic",
    severity: x.severity ?? "warning",
    title: x.title ?? "Logical issue",
    message: x.explanation ?? "Logical issue detected.",
    lineStart: x.lineStart ?? null,
    lineEnd: x.lineEnd ?? null,
    explanation: x.explanation ?? null,
    consequence: x.consequence ?? null,
    minimalFixPlan: x.minimalFixPlan ?? null,
    confidence: typeof x.confidence === "number" ? x.confidence : null,
    hintSteps: Array.isArray(x.hintSteps) ? x.hintSteps : null,
    correctedCode: null,
  }));

  // 4) Save analysis run + issues
  const run = await prisma.analysisRun.create({
    data: {
      submissionId: submission.id,
      status: "success",
      syntaxValid,
      rawResult: { ...analyzerResult, ai: aiLogic },
      issues: {
        create: [
          ...staticIssues.map((i: any) => ({
            type: i.type ?? "static",
            severity: i.severity ?? "info",
            title: i.title ?? "Issue",
            message: i.message ?? "",
            lineStart: i.lineStart ?? null,
            lineEnd: i.lineEnd ?? null,
            explanation: null,
            consequence: null,
            minimalFixPlan: null,
            confidence: null,
            hintSteps: null,
            correctedCode: null,
          })),
          ...aiIssuesForDb,
        ],
      },
    },
    include: { issues: true },
  });

  // 5) Store recurrence events
  const occurrences = run.issues.map((iss) => {
    const pattern = classifyPattern(iss.title, iss.message);
    const fingerprint = makeFingerprint({
      language,
      type: iss.type,
      title: iss.title,
      pattern,
      lineStart: iss.lineStart,
    });
    return {
      userId,
      runId: run.id,
      issueId: iss.id,
      fingerprint,
      pattern,
      severity: iss.severity,
      type: iss.type,
      title: iss.title,
    };
  });

  if (occurrences.length) {
    await prisma.issueOccurrence.createMany({ data: occurrences });
  }

  return reply.send({
    ok: true,
    runId: run.id,
    syntaxValid: run.syntaxValid,
    issues: run.issues,
    aiSummary: aiLogic.summary,
  });
});

/* ----------------------- Runs (Protected) ----------------------- */
app.get("/api/runs/:runId", { preHandler: requireAuth }, async (req: any, reply) => {
  const runId = (req.params as any).runId as string;
  const run = await prisma.analysisRun.findUnique({
    where: { id: runId },
    include: { issues: true, submission: true },
  });

  if (!run) return reply.code(404).send({ ok: false, error: "Not found" });
  if ((run as any).submission.userId !== req.user.userId) {
    return reply.code(403).send({ ok: false, error: "Forbidden" });
  }
  return reply.send({ ok: true, run });
});

/* ----------------------- Hints + Fix (Protected) ----------------------- */
app.post("/api/issues/:issueId/reveal-hint", { preHandler: requireAuth }, async (req: any, reply) => {
  const issueId = (req.params as any).issueId as string;
  const issue = await prisma.issue.findUnique({
    where: { id: issueId },
    include: { run: { include: { submission: true } } },
  });

  if (!issue) return reply.code(404).send({ ok: false, error: "Issue not found" });
  if ((issue as any).run.submission.userId !== req.user.userId) {
    return reply.code(403).send({ ok: false, error: "Forbidden" });
  }
  if (issue.type !== "logic") {
    return reply.code(400).send({ ok: false, error: "Hints are only for logic issues" });
  }

  const hints = getHintArray((issue as any).hintSteps);
  if (hints.length === 0) {
    return reply.code(400).send({ ok: false, error: "No hints available for this issue" });
  }

  const runId = issue.runId;
  const existing = await prisma.issueProgress.findUnique({
    where: { issueId_runId: { issueId, runId } },
  });

  const revealed = existing?.revealed ?? 0;
  if (revealed >= hints.length) {
    return reply.send({
      ok: true,
      done: true,
      revealed,
      total: hints.length,
      nextHint: null,
      shownHints: hints,
    });
  }

  const nextHint = hints[revealed];
  const updated = await prisma.issueProgress.upsert({
    where: { issueId_runId: { issueId, runId } },
    create: { issueId, runId, revealed: revealed + 1 },
    update: { revealed: revealed + 1 },
  });

  return reply.send({
    ok: true,
    done: updated.revealed >= hints.length,
    revealed: updated.revealed,
    total: hints.length,
    nextHint,
    shownHints: hints.slice(0, updated.revealed),
  });
});

app.post("/api/issues/:issueId/reveal-fix", { preHandler: requireAuth }, async (req: any, reply) => {
  const issueId = (req.params as any).issueId as string;
  const issue = await prisma.issue.findUnique({
    where: { id: issueId },
    include: { run: { include: { submission: true } } },
  });

  if (!issue) return reply.code(404).send({ ok: false, error: "Issue not found" });
  if ((issue as any).run.submission.userId !== req.user.userId) {
    return reply.code(403).send({ ok: false, error: "Forbidden" });
  }
  if (issue.type !== "logic") {
    return reply.code(400).send({ ok: false, error: "Fix is only for logic issues" });
  }

  const hints = getHintArray((issue as any).hintSteps);
  const totalHints = hints.length;
  const progress = await prisma.issueProgress.findUnique({
    where: { issueId_runId: { issueId, runId: issue.runId } },
  });

  const revealed = progress?.revealed ?? 0;
  if (totalHints > 0 && revealed < totalHints) {
    return reply.code(403).send({
      ok: false,
      error: "Reveal all hints before applying the fix",
      revealed,
      total: totalHints,
    });
  }

  const existingCorrected = (issue as any).correctedCode as string | null;
  if (existingCorrected && existingCorrected.trim()) {
    return reply.send({ ok: true, correctedCode: existingCorrected });
  }

  const originalCode = (issue as any).run.submission.code as string;
  let correctedCode: string;
  try {
    correctedCode = await generateCorrectedCodeAI({
      language: "python",
      originalCode,
      issueTitle: issue.title,
      issueExplanation: (issue as any).explanation ?? issue.message,
      issueLineStart: issue.lineStart,
    });
  } catch (e: any) {
    return reply.code(500).send({ ok: false, error: `Failed to generate corrected code: ${e?.message ?? String(e)}` });
  }

  await prisma.issue.update({
    where: { id: issueId },
    data: { correctedCode },
  });

  return reply.send({ ok: true, correctedCode });
});

/* ----------------------- Recurrence endpoints (Protected) ----------------------- */
app.get("/api/users/me/recurrence", { preHandler: requireAuth }, async (req: any) => {
  const days = Number((req.query as any)?.days ?? 30);
  const safeDays = Math.max(1, Math.min(365, days));
  const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

  const rows = await prisma.issueOccurrence.groupBy({
    by: ["fingerprint", "pattern", "title"],
    where: { userId: req.user.userId, createdAt: { gte: since } },
    _count: { id: true },
    orderBy: { _count: { id: "desc" } },
    take: 10,
  });

  return {
    ok: true,
    days: safeDays,
    items: rows.map((r) => ({
      fingerprint: r.fingerprint,
      pattern: r.pattern,
      title: r.title,
      count: r._count.id,
    })),
  };
});

app.get("/api/users/me/stats", { preHandler: requireAuth }, async (req: any) => {
  const userId = req.user.userId as string;
  const totalRuns = await prisma.analysisRun.count({
    where: { submission: { userId } },
  });
  const totalIssues = await prisma.issueOccurrence.count({
    where: { userId },
  });
  const topPatterns = await prisma.issueOccurrence.groupBy({
    by: ["pattern"],
    where: { userId },
    _count: { id: true },
    orderBy: { _count: { id: "desc" } },
    take: 6,
  });

  return {
    ok: true,
    totalRuns,
    totalIssues,
    topPatterns: topPatterns.map((p) => ({ pattern: p.pattern, count: p._count.id })),
  };
});

/* ------------------- Concept Weakness endpoint (Protected) (NEW) ------------------- */
app.get("/api/users/me/weaknesses", { preHandler: requireAuth }, async (req: any) => {
  const days = Number((req.query as any)?.days ?? 30);
  const safeDays = Math.max(1, Math.min(365, days));
  const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

  // Pull grouped issue occurrences (small + fast)
  const rows = await prisma.issueOccurrence.groupBy({
    by: ["pattern", "title"],
    where: { userId: req.user.userId, createdAt: { gte: since } },
    _count: { id: true },
    orderBy: { _count: { id: "desc" } },
    take: 200,
  });

  // Aggregate into concept buckets
  const buckets = new Map<
    string,
    {
      concept: string;
      count: number;
      patterns: Set<string>;
      examples: Set<string>;
      tip: string;
    }
  >();

  for (const r of rows) {
    const mapped = mapToConcept(r.pattern, r.title);
    const key = mapped.concept;

    if (!buckets.has(key)) {
      buckets.set(key, {
        concept: mapped.concept,
        count: 0,
        patterns: new Set<string>(),
        examples: new Set<string>(),
        tip: mapped.tip,
      });
    }

    const b = buckets.get(key)!;
    b.count += r._count.id ?? 0;
    if (r.pattern) b.patterns.add(r.pattern);
    if (r.title) b.examples.add(r.title);
    // keep latest tip (fine)
    b.tip = mapped.tip;
  }

  const weaknessList = Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 10)
    .map((w) => ({
      concept: w.concept,
      count: w.count,
      patterns: Array.from(w.patterns).slice(0, 6),
      examples: Array.from(w.examples).slice(0, 3),
      tip: w.tip,
    }));

  return {
    ok: true,
    days: safeDays,
    weaknesses: weaknessList,
  };
});

/* ---------------------------- Health ---------------------------- */
app.get("/health", async () => ({ ok: true }));

/* ---------------------------- Shutdown ---------------------------- */
process.on("SIGINT", async () => {
  await prisma.$disconnect();
  process.exit(0);
});
process.on("SIGTERM", async () => {
  await prisma.$disconnect();
  process.exit(0);
});

app.listen({ port: 8000, host: "0.0.0.0" });

/**
 * Generates corrected code (minimal change) using Gemini.
 * Returns ONLY corrected full code (no markdown).
 */
async function generateCorrectedCodeAI(args: { language: "python"; originalCode: string; issueTitle: string; issueExplanation?: string | null; issueLineStart?: number | null; }): Promise<string> {
  if (!GEMINI_API_KEY) throw new Error("GEMINI_API_KEY not set");

  const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({
    model: GEMINI_MODEL,
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 900,
      responseMimeType: "text/plain",
    },
  });

  const prompt = `You will receive Python code and a specific logical bug description.
Task:
- Return ONLY the corrected FULL Python code.
- Make the SMALLEST POSSIBLE change to fix the bug.
- Preserve formatting and structure as much as possible.
- Do NOT add explanations.
- Do NOT wrap in markdown code fences.
- Do NOT add extra text.

Bug:
Title: ${args.issueTitle}
Line: ${args.issueLineStart ?? "unknown"}
Explanation: ${args.issueExplanation ?? ""}

Original code:
${args.originalCode}`.trim();

  const result = await model.generateContent(prompt);
  const corrected = result.response.text().trim();
  if (!corrected) throw new Error("AI returned empty corrected code");
  return corrected;
}