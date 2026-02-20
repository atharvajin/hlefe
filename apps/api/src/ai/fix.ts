import { GoogleGenerativeAI } from "@google/generative-ai";

export async function generateCorrectedCodeAI(args: {
  language: "python";
  originalCode: string;
  issueTitle: string;
  issueExplanation?: string | null;
  issueLineStart?: number | null;
}): Promise<string> {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY not set");

  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({
    model: process.env.GEMINI_MODEL ?? "gemini-2.5-flash-lite",
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 800,
      responseMimeType: "text/plain",
    },
  });

  const prompt = `
You will receive Python code and a specific logical bug description.

Task:
- Return ONLY the corrected full Python code.
- Make the smallest possible change to fix the bug.
- Keep formatting and structure as similar as possible.
- Do NOT add explanations, no markdown fences, no extra text.

Bug:
Title: ${args.issueTitle}
Line: ${args.issueLineStart ?? "unknown"}
Explanation: ${args.issueExplanation ?? ""}

Original code:
${args.originalCode}
`.trim();

  const result = await model.generateContent(prompt);
  const corrected = result.response.text().trim();

  // Basic safety: if model returns empty or same, still return it (UI can handle),
  // but we try to avoid blank.
  if (!corrected) throw new Error("AI returned empty corrected code");
  return corrected;
}
