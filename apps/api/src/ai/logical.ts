import { z } from "zod";
import { GoogleGenerativeAI } from "@google/generative-ai";

/* ---------------- SCHEMA ---------------- */

const LogicIssueSchema = z.object({
  issues: z.array(
    z.object({
      title: z.string(),
      severity: z.enum(["error", "warning", "info"]).default("warning"),
      lineStart: z.number().int().positive().nullable().default(null),
      lineEnd: z.number().int().positive().nullable().default(null),
      explanation: z.string(),
      consequence: z.string(),
      hintSteps: z.array(z.string()).min(2).max(3),
      minimalFixPlan: z.string(),
      confidence: z.number().min(0).max(1),
    })
  ),
  summary: z.string(),
});

export type AiLogicResult = z.infer<typeof LogicIssueSchema>;

/* ---------------- HELPERS ---------------- */

function normalizeHints(hints: string[]): string[] {
  const clean = hints.map(h => h.trim()).filter(Boolean);
  if (clean.length >= 2) return clean.slice(0, 3);
  return [
    clean[0] ?? "Trace the code with a small example step-by-step.",
    "Check boundary/edge cases (first/last index, empty input).",
  ];
}

function sanitizeFixPlan(plan: string, code: string): string {
  if (!plan) return plan;

  // Prevent incorrect suggestions already present in code
  if (plan.includes("range(len") && code.includes("range(len")) {
    return [
      "Choose one depending on intent:",
      "• Use arr[i] if you want to access the current element.",
      "• OR keep arr[i+1] but loop only until len(arr)-1.",
    ].join("\n");
  }
  return plan;
}

/* ---------------- GEMINI ---------------- */

export async function detectLogicalIssuesAI(args: {
  language: "python";
  code: string;
  staticIssues: Array<{
    title: string;
    message: string;
    lineStart: number | null;
    severity: string;
  }>;
}): Promise<AiLogicResult> {
  if (!process.env.GEMINI_API_KEY) {
    return { issues: [], summary: "Gemini API key not configured." };
  }

  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({
    model: process.env.GEMINI_MODEL ?? "gemini-2.5-flash-lite",
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 600,
      responseMimeType: "application/json",
    },
  });

  const prompt = `
You are a senior code reviewer specialized ONLY in LOGICAL errors.

Return STRICT JSON matching this schema:
{
  "issues": [{
    "title": string,
    "severity": "error" | "warning" | "info",
    "lineStart": number | null,
    "lineEnd": number | null,
    "explanation": string,
    "consequence": string,
    "hintSteps": string[] (2-3 items),
    "minimalFixPlan": string,
    "confidence": number (0..1)
  }],
  "summary": string
}

Rules:
- Focus only on logical errors (off-by-one, bounds, infinite loops, wrong conditions).
- Do NOT discuss formatting or style.
- Do NOT output corrected code.
- Ensure hintSteps has 2–3 items.
- Verify minimalFixPlan matches the ACTUAL code.

Language: ${args.language}

Static analysis hints:
${JSON.stringify(args.staticIssues)}

Code:
\`\`\`
${args.code}
\`\`\`
`;

  try {
    const result = await model.generateContent(prompt);
    const text = result.response.text();

    const parsed = LogicIssueSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      return {
        issues: [],
        summary: "Gemini returned invalid schema; using static results only.",
      };
    }

    return {
      summary: parsed.data.summary,
      issues: parsed.data.issues.map((i) => ({
        ...i,
        hintSteps: normalizeHints(i.hintSteps),
        minimalFixPlan: sanitizeFixPlan(i.minimalFixPlan, args.code),
        confidence: Math.max(0, Math.min(1, i.confidence)),
      })),
    };
  } catch (e: any) {
    return {
      issues: [],
      summary: `Gemini AI failed: ${e?.message ?? String(e)}`,
    };
  }
}
