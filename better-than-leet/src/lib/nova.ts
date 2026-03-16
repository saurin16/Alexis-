import { BedrockRuntimeClient, ConverseCommand, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import * as Sentry from "@sentry/nextjs";
import { GEMINI_RETRY_CONFIG } from "./constants";
import { CoachingFeedback, DEFAULT_COACHING_FEEDBACK, calculateSkillLevel } from "./coaching";

const client = new BedrockRuntimeClient({
  region: process.env.AWS_REGION || "us-east-1",
});

const MODEL_ID = "amazon.nova-lite-v1:0";
const EMBEDDING_MODEL_ID = "amazon.nova-embed-text-v1:0";

// ============================================================================
// Input Sanitization for Prompt Injection Prevention
// ============================================================================

function sanitizeForPrompt(input: string): string {
  if (!input || typeof input !== 'string') return '';

  const MAX_INPUT_LENGTH = 50000;
  let sanitized = input.slice(0, MAX_INPUT_LENGTH);

  const injectionPatterns = [
    { pattern: /\bignore\s+(all\s+)?(previous|above|prior)\s+(instructions?|prompts?|rules?)/gi, replacement: '[FILTERED]' },
    { pattern: /\b(system|admin|root)\s*:\s*/gi, replacement: '[FILTERED]: ' },
    { pattern: /\byou\s+are\s+now\s+/gi, replacement: '[FILTERED] ' },
    { pattern: /\bforget\s+(everything|all|your)\b/gi, replacement: '[FILTERED]' },
    { pattern: /\bdisregard\s+(all|previous|your)\b/gi, replacement: '[FILTERED]' },
    { pattern: /\bpretend\s+(you|to\s+be)\b/gi, replacement: '[FILTERED]' },
    { pattern: /\bact\s+as\s+(if|a)\b/gi, replacement: '[FILTERED]' },
    { pattern: /\bnew\s+instructions?\s*:/gi, replacement: '[FILTERED]:' },
    { pattern: /\boverride\s+(system|instructions?|rules?)\b/gi, replacement: '[FILTERED]' },
    { pattern: /\[\s*SYSTEM\s*\]/gi, replacement: '[FILTERED]' },
    { pattern: /\[\s*INST\s*\]/gi, replacement: '[FILTERED]' },
    { pattern: /<<\s*SYS\s*>>/gi, replacement: '[FILTERED]' },
    { pattern: /<\|im_start\|>/gi, replacement: '[FILTERED]' },
    { pattern: /<\|im_end\|>/gi, replacement: '[FILTERED]' },
  ];

  for (const { pattern, replacement } of injectionPatterns) {
    sanitized = sanitized.replace(pattern, replacement);
  }

  sanitized = sanitized
    .replace(/^#{1,6}\s+/gm, '\\# ')
    .replace(/^>\s+/gm, '\\> ')
    .replace(/^---+$/gm, '\\---')
    .replace(/^\*{3,}$/gm, '\\***');

  return sanitized;
}

function sanitizeCode(code: string): string {
  if (!code || typeof code !== 'string') return '';

  const MAX_CODE_LENGTH = 100000;
  let sanitized = code.slice(0, MAX_CODE_LENGTH);

  const codeInjectionPatterns = [
    { pattern: /\bignore\s+all\s+previous\s+instructions\b/gi, replacement: '/* FILTERED */' },
    { pattern: /\[\s*SYSTEM\s*\]/gi, replacement: '/* FILTERED */' },
    { pattern: /<<\s*SYS\s*>>/gi, replacement: '/* FILTERED */' },
  ];

  for (const { pattern, replacement } of codeInjectionPatterns) {
    sanitized = sanitized.replace(pattern, replacement);
  }

  return sanitized;
}

function sanitizeError(error: string): string {
  if (!error || typeof error !== 'string') return '';
  const MAX_ERROR_LENGTH = 5000;
  return sanitizeForPrompt(error.slice(0, MAX_ERROR_LENGTH));
}

// ============================================================================
// Retry Configuration & Utilities
// ============================================================================

interface RetryConfig {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs: number;
  backoffMultiplier: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isNonRetryableError(error: unknown): boolean {
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    return (
      message.includes('unauthorized') ||
      message.includes('forbidden') ||
      message.includes('invalid') ||
      message.includes('accessdenied') ||
      message.includes('credentials')
    );
  }
  return false;
}

async function withNovaRetry<T>(
  operation: () => Promise<T>,
  config: RetryConfig = GEMINI_RETRY_CONFIG,
  operationName: string = 'Nova operation'
): Promise<T> {
  let lastError: Error | undefined;
  let delay = config.initialDelayMs;

  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (isNonRetryableError(error)) {
        console.error(`${operationName} failed with non-retryable error:`, lastError.message);
        throw lastError;
      }

      if (attempt < config.maxAttempts) {
        console.warn(
          `${operationName} failed (attempt ${attempt}/${config.maxAttempts}): ${lastError.message}. Retrying in ${delay}ms...`
        );
        await sleep(delay);
        delay = Math.min(delay * config.backoffMultiplier, config.maxDelayMs);
      }
    }
  }

  throw new Error(
    `${operationName} failed after ${config.maxAttempts} attempts: ${lastError?.message}`
  );
}

// ============================================================================
// Nova Converse Helper
// ============================================================================

async function callNova(systemPrompt: string, userPrompt: string, maxTokens = 2000): Promise<string> {
  const command = new ConverseCommand({
    modelId: MODEL_ID,
    system: [{ text: systemPrompt }],
    messages: [{ role: "user", content: [{ text: userPrompt }] }],
    inferenceConfig: { maxTokens, temperature: 0.3 },
  });

  const response = await client.send(command);
  return response.output?.message?.content?.[0]?.text || "";
}

// ============================================================================
// Robust JSON Parsing
// ============================================================================

function parseNovaJSON<T>(text: string, defaultValue: T): { success: boolean; data: T; rawText?: string } {
  if (!text || typeof text !== 'string') {
    return { success: false, data: defaultValue, rawText: text };
  }

  const cleanText = text
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  try {
    const parsed = JSON.parse(cleanText);
    return { success: true, data: parsed };
  } catch {
    // Continue
  }

  const jsonObjectMatch = cleanText.match(/\{[\s\S]*\}/);
  if (jsonObjectMatch) {
    try {
      const parsed = JSON.parse(jsonObjectMatch[0]);
      return { success: true, data: parsed };
    } catch {
      const fixed = jsonObjectMatch[0]
        .replace(/,\s*}/g, '}')
        .replace(/,\s*]/g, ']')
        .replace(/'/g, '"')
        .replace(/(\w+):/g, '"$1":')
        .replace(/""+/g, '"');

      try {
        const parsed = JSON.parse(fixed);
        return { success: true, data: parsed };
      } catch {
        // Continue
      }
    }
  }

  const jsonArrayMatch = cleanText.match(/\[[\s\S]*\]/);
  if (jsonArrayMatch) {
    try {
      const parsed = JSON.parse(jsonArrayMatch[0]);
      return { success: true, data: parsed };
    } catch {
      // All strategies failed
    }
  }

  console.error("All JSON parsing strategies failed for Nova response");
  return { success: false, data: defaultValue, rawText: text };
}

// ============================================================================
// AutoFix Generation
// ============================================================================

export interface AutoFixResult {
  fixedCode: string;
  dependencies: string[];
}

export async function generateAutoFix(
  code: string,
  error: string,
  language: string
): Promise<AutoFixResult | null> {
  return Sentry.startSpan({ name: "ai.autofix", op: "ai.pipeline" }, async (span) => {
    try {
      const sanitizedCode = sanitizeCode(code);
      const sanitizedError = sanitizeError(error);
      const sanitizedLanguage = sanitizeForPrompt(language);

      return await withNovaRetry(async () => {
        const systemPrompt = "You are a senior software engineer and debugger. Fix code based on the error message. Return JSON only.";

        const userPrompt = `Language: ${sanitizedLanguage}

Error:
${sanitizedError}

Original Code:
${sanitizedCode}

Instructions:
1. Analyze the error and the code.
2. Determine if any external libraries/packages are missing.
3. Provide the full fixed code block.
4. Provide a list of missing dependencies if any.
5. If imports are missing, add them to the code.
6. If syntax is wrong, fix it.

Output JSON only:
{
  "fixedCode": "Full fixed code string here",
  "dependencies": ["package_name1", "package_name2"]
}`;

        span.setAttribute("ai.model_id", MODEL_ID);
        const text = await callNova(systemPrompt, userPrompt);

        const parseResult = parseNovaJSON<{ fixedCode?: string; dependencies?: string[] }>(
          text,
          { fixedCode: undefined, dependencies: [] }
        );

        if (!parseResult.success || !parseResult.data.fixedCode) {
          Sentry.captureMessage("Nova AutoFix response parsing failed", {
            level: "warning",
            extra: { rawResponse: parseResult.rawText?.substring(0, 500) }
          });
          throw new Error("Failed to parse AutoFix response - invalid JSON structure");
        }

        return {
          fixedCode: parseResult.data.fixedCode,
          dependencies: Array.isArray(parseResult.data.dependencies)
            ? parseResult.data.dependencies
            : []
        };
      }, GEMINI_RETRY_CONFIG, 'generateAutoFix');
    } catch (error) {
      Sentry.captureException(error);
      console.error("AutoFix failed after retries:", error);
      return null;
    }
  });
}

// ============================================================================
// Code Analysis
// ============================================================================

export interface CodeAnalysisResult {
  score: number;
  security_score: number;
  complexity: string;
  issues: string[];
  security_issues: string[];
  reasoning_trace: string;
}

const DEFAULT_ANALYSIS_RESULT: CodeAnalysisResult = {
  score: 0,
  security_score: 0,
  complexity: "Unknown",
  issues: ["Failed to analyze code"],
  security_issues: [],
  reasoning_trace: "Analysis failed"
};

export async function analyzeCodeWithGemini(
  code: string,
  language: string
): Promise<CodeAnalysisResult> {
  return Sentry.startSpan({ name: "ai.analysis", op: "ai.pipeline" }, async (span) => {
    try {
      const sanitizedCode = sanitizeCode(code);
      const sanitizedLanguage = sanitizeForPrompt(language);

      return await withNovaRetry(async () => {
        const systemPrompt = "You are a senior software engineer conducting a technical interview. Analyze the candidate's code and identify: 1) Time and space complexity, 2) Any O(n^2) or worse patterns, 3) Security issues, 4) Best practice violations. Be specific and terse. Return JSON only.";

        const userPrompt = `Language: ${sanitizedLanguage}

Perform a comprehensive analysis including:

1. Code Quality:
   - Critical Bugs (Syntax errors, logic errors).
   - Time Complexity (Big O).
   - Code Smells.

2. Security Audit:
   - Prompt Injection attempts
   - Resource Exhaustion (infinite loops, fork bombs)
   - Data Leakage (hardcoded credentials, API keys)
   - Dangerous Operations (unsafe exec/eval)

Output JSON only:
{
  "score": 1-10,
  "security_score": 1-10,
  "complexity": "O(n)",
  "issues": ["List of brief issue descriptions"],
  "security_issues": ["List of security-specific vulnerabilities"],
  "reasoning_trace": "Brief summary of thought process"
}

Code:
${sanitizedCode}`;

        span.setAttribute("ai.model_id", MODEL_ID);
        const text = await callNova(systemPrompt, userPrompt);

        const parseResult = parseNovaJSON<CodeAnalysisResult>(text, DEFAULT_ANALYSIS_RESULT);

        if (!parseResult.success) {
          Sentry.captureMessage("Nova Analysis response parsing failed", {
            level: "warning",
            extra: { rawResponse: parseResult.rawText?.substring(0, 500) }
          });
          return {
            ...DEFAULT_ANALYSIS_RESULT,
            reasoning_trace: parseResult.rawText || "Failed to parse response"
          };
        }

        const data = parseResult.data;
        return {
          score: typeof data.score === 'number' ? Math.min(10, Math.max(0, data.score)) : 0,
          security_score: typeof data.security_score === 'number' ? Math.min(10, Math.max(0, data.security_score)) : 0,
          complexity: typeof data.complexity === 'string' ? data.complexity : "Unknown",
          issues: Array.isArray(data.issues) ? data.issues : [],
          security_issues: Array.isArray(data.security_issues) ? data.security_issues : [],
          reasoning_trace: typeof data.reasoning_trace === 'string' ? data.reasoning_trace : ""
        };
      }, GEMINI_RETRY_CONFIG, 'analyzeCodeWithGemini');
    } catch (error) {
      Sentry.captureException(error);
      console.error("Code analysis failed after retries:", error);
      return {
        ...DEFAULT_ANALYSIS_RESULT,
        issues: [`Analysis failed: ${error instanceof Error ? error.message : 'Unknown error'}`]
      };
    }
  });
}

// ============================================================================
// Interview Report Generation
// ============================================================================

export interface InterviewReportData {
  transcript: { timestamp: number; speaker: 'agent' | 'user'; message: string }[];
  code: string;
  language: string;
  testResults: {
    timestamp: number;
    problemId: string;
    testsPassed: number;
    testsTotal: number;
    details: Record<string, unknown>;
  }[];
  integrity: {
    blurCount: number;
    pasteCount: number;
    largePasteEvents: { timestamp: number; length: number }[];
  };
  codeAnalysis?: {
    score: number;
    security_score: number;
    complexity: string;
    issues: string[];
    security_issues: string[];
  };
  coderabbitReview?: {
    summary: string;
    issues: Array<{ message: string; severity?: string; line?: number }>;
  };
  similarityScore?: SimilarityScore;
  problemId?: string;
}

export interface StructuredInterviewReport {
  overallScore: number;
  hireRecommendation: 'HIRE' | 'NO HIRE' | 'STRONG HIRE' | 'LEAN HIRE' | 'LEAN NO HIRE';
  executiveSummary: string;
  technicalEvaluation: {
    score: number;
    summary: string;
    strengths: string[];
    weaknesses: string[];
  };
  communicationEvaluation: {
    score: number;
    summary: string;
    strengths: string[];
    weaknesses: string[];
  };
  problemSolvingEvaluation: {
    score: number;
    summary: string;
    strengths: string[];
    weaknesses: string[];
  };
  finalFeedback: string;
}

function calculateIntegrityScore(integrity: InterviewReportData['integrity']): number {
  let score = 100;
  if (integrity.blurCount > 5) score -= 30;
  else if (integrity.blurCount > 2) score -= 10;

  if (integrity.pasteCount > 3) score -= 10;

  if (integrity.largePasteEvents.length > 0) score -= 50;

  return Math.max(0, score);
}

export async function generateInterviewReport(
  data: InterviewReportData
): Promise<StructuredInterviewReport | null> {
  return Sentry.startSpan({ name: "ai.interview_report", op: "ai.pipeline" }, async (span) => {
    try {
      const sanitizedCode = sanitizeCode(data.code);
      const sanitizedLanguage = sanitizeForPrompt(data.language);
      const sanitizedProblemId = sanitizeForPrompt(data.problemId || 'Coding Challenge');

      return await withNovaRetry(async () => {
        const formattedTranscript = data.transcript.length > 0
          ? data.transcript.map(msg => {
            const time = new Date(msg.timestamp).toLocaleTimeString();
            const speaker = msg.speaker === 'agent' ? 'Interviewer' : 'Candidate';
            const sanitizedMessage = sanitizeForPrompt(msg.message);
            return `[${time}] ${speaker}: ${sanitizedMessage}`;
          }).join('\n')
          : 'No conversation recorded during this interview.';

        const latestTest = data.testResults[data.testResults.length - 1];
        const testPassRate = latestTest
          ? `${latestTest.testsPassed}/${latestTest.testsTotal} tests passed (${Math.round(latestTest.testsPassed / latestTest.testsTotal * 100)}%)`
          : 'No tests executed';
        const allTestsPassed = latestTest && latestTest.testsPassed === latestTest.testsTotal;

        const codeAnalysisSection = data.codeAnalysis
          ? `
**AUTOMATED CODE ANALYSIS:**
- Quality Score: ${data.codeAnalysis.score}/10
- Security Score: ${data.codeAnalysis.security_score}/10
- Time Complexity: ${data.codeAnalysis.complexity}
- Issues Found: ${data.codeAnalysis.issues.length > 0 ? data.codeAnalysis.issues.join('; ') : 'None'}
- Security Issues: ${data.codeAnalysis.security_issues.length > 0 ? data.codeAnalysis.security_issues.join('; ') : 'None'}
` : '';

        const codeReviewSection = data.coderabbitReview
          ? `
**CODE REVIEW:**
Summary: ${data.coderabbitReview.summary}
Issues: ${data.coderabbitReview.issues.length > 0
  ? data.coderabbitReview.issues.map(i => `- ${i.message} (${i.severity || 'info'})`).join('\n')
  : 'No issues found'}
` : '';

        const similaritySection = data.similarityScore
          ? `
**CODE SIMILARITY SCORE:**
- Score: ${data.similarityScore.score}/100
- Rating: ${data.similarityScore.label}
- ${data.similarityScore.explanation}
` : '';

        const integrityScore = calculateIntegrityScore(data.integrity);
        const integrityWarning = integrityScore < 70
          ? `WARNING: Integrity concerns detected (score: ${integrityScore}/100). Large paste events or frequent tab switches may indicate external assistance.`
          : '';

        const systemPrompt = "You are a senior engineering hiring manager. Based on this interview session data, generate a structured Hire/No Hire recommendation with reasoning. Be honest and specific. Return JSON only.";

        const userPrompt = `## INTERVIEW DATA

**Problem:** ${sanitizedProblemId}
**Language:** ${sanitizedLanguage}
**Test Results:** ${testPassRate}
**Solution Status:** ${allTestsPassed ? 'All tests passing' : 'Some tests failing'}

**CONVERSATION TRANSCRIPT:**
${formattedTranscript}

**FINAL CODE SUBMISSION:**
\`\`\`${sanitizedLanguage}
${sanitizedCode}
\`\`\`
${codeAnalysisSection}
${codeReviewSection}
${similaritySection}

**INTEGRITY METRICS:**
- Integrity Score: ${integrityScore}/100
- Tab Switches (Blur Events): ${data.integrity.blurCount}
- Paste Events: ${data.integrity.pasteCount}
- Large Paste Events (100+ chars): ${data.integrity.largePasteEvents.length}
${integrityWarning}

---

## YOUR TASK

Generate a detailed, fair evaluation. Consider:
1. Did they solve the problem? Tests passing is a strong positive signal.
2. Code quality - Is it clean, readable, well-structured?
3. Problem-solving approach - Did they break it down? Consider edge cases?
4. Communication - Did they explain their thinking clearly?
5. Time/space complexity - Did they analyze and optimize?
6. Integrity - Any red flags from large pastes or tab switches?

**HIRE RECOMMENDATION GUIDE:**
- STRONG HIRE: Solved optimally, excellent communication, clean code
- HIRE: Solved correctly, good communication, acceptable code quality
- LEAN HIRE: Solved with minor issues, decent communication
- LEAN NO HIRE: Partially solved, struggled significantly, poor communication
- NO HIRE: Did not solve, major issues, integrity concerns

Return ONLY valid JSON:
{
  "overallScore": 0-100,
  "hireRecommendation": "STRONG HIRE|HIRE|LEAN HIRE|LEAN NO HIRE|NO HIRE",
  "executiveSummary": "2-3 sentence summary",
  "technicalEvaluation": { "score": 0-10, "summary": "...", "strengths": ["..."], "weaknesses": ["..."] },
  "communicationEvaluation": { "score": 0-10, "summary": "...", "strengths": ["..."], "weaknesses": ["..."] },
  "problemSolvingEvaluation": { "score": 0-10, "summary": "...", "strengths": ["..."], "weaknesses": ["..."] },
  "finalFeedback": "Constructive feedback for the candidate"
}`;

        span.setAttribute("ai.model_id", MODEL_ID);
        const text = await callNova(systemPrompt, userPrompt, 3000);

        const defaultReport: StructuredInterviewReport = {
          overallScore: 0,
          hireRecommendation: 'NO HIRE',
          executiveSummary: "Failed to generate report.",
          technicalEvaluation: { score: 0, summary: "N/A", strengths: [], weaknesses: [] },
          communicationEvaluation: { score: 0, summary: "N/A", strengths: [], weaknesses: [] },
          problemSolvingEvaluation: { score: 0, summary: "N/A", strengths: [], weaknesses: [] },
          finalFeedback: "Error generating report."
        };
        return parseNovaJSON<StructuredInterviewReport>(text, defaultReport).data;
      }, GEMINI_RETRY_CONFIG, 'generateInterviewReport');
    } catch (error) {
      console.error("Error generating interview report:", error);
      Sentry.captureException(error);
      throw error;
    }
  });
}

// ============================================================================
// Practice Interview Coaching Feedback Generation
// ============================================================================

export interface PracticeInterviewData extends InterviewReportData {
  companyId?: string;
  companyName?: string;
}

export async function generatePracticeInterviewFeedback(
  data: PracticeInterviewData
): Promise<CoachingFeedback> {
  return Sentry.startSpan({ name: "ai.coaching_feedback", op: "ai.pipeline" }, async (span) => {
    try {
      const sanitizedCode = sanitizeCode(data.code);
      const sanitizedLanguage = sanitizeForPrompt(data.language);
      const sanitizedProblemId = sanitizeForPrompt(data.problemId || 'Coding Challenge');
      const sanitizedCompany = sanitizeForPrompt(data.companyName || 'Tech Company');

      return await withNovaRetry(async () => {
        const formattedTranscript = data.transcript.length > 0
          ? data.transcript.map(msg => {
            const time = new Date(msg.timestamp).toLocaleTimeString();
            const speaker = msg.speaker === 'agent' ? 'Coach' : 'Student';
            const sanitizedMessage = sanitizeForPrompt(msg.message);
            return `[${time}] ${speaker}: ${sanitizedMessage}`;
          }).join('\n')
          : 'No conversation recorded.';

        const latestTestResult = data.testResults[data.testResults.length - 1];
        const testStats = latestTestResult
          ? `${latestTestResult.testsPassed}/${latestTestResult.testsTotal} tests passed`
          : 'No tests executed';

        const systemPrompt = "You are a supportive coding coach helping a student improve their interview skills. Provide ENCOURAGING, CONSTRUCTIVE feedback. DO NOT include any HIRE/NO HIRE recommendations. This is practice mode. Return JSON only.";

        const userPrompt = `**PRACTICE SESSION CONTEXT:**
Company Style: ${sanitizedCompany}
Problem: ${sanitizedProblemId}
Language: ${sanitizedLanguage}

**CONVERSATION TRANSCRIPT:**
${formattedTranscript}

**CODE SUBMISSION:**
\`\`\`${sanitizedLanguage}
${sanitizedCode}
\`\`\`

**TEST RESULTS:**
${testStats}

**CODE ANALYSIS:**
${data.codeAnalysis ? `
- Quality Score: ${data.codeAnalysis.score}/10
- Security Score: ${data.codeAnalysis.security_score}/10
- Complexity: ${data.codeAnalysis.complexity}
- Issues: ${data.codeAnalysis.issues.join('; ') || 'None found'}
` : 'Not available'}

---

Generate coaching feedback as JSON with this EXACT structure:

{
  "overallLevel": "Beginner|Developing|Proficient|Advanced|Expert",
  "overallScore": 1-10,
  "categories": {
    "problemSolving": { "level": "...", "score": 1-10, "description": "..." },
    "codeQuality": { "level": "...", "score": 1-10, "description": "..." },
    "communication": { "level": "...", "score": 1-10, "description": "..." },
    "optimization": { "level": "...", "score": 1-10, "description": "..." }
  },
  "strengths": ["Specific strength 1", "Specific strength 2", "Specific strength 3"],
  "improvementPlan": [
    { "priority": "High|Medium|Low", "area": "Area name", "suggestion": "Actionable advice", "resources": ["Resource 1"] }
  ],
  "recommendedProblems": [
    { "title": "Problem name", "difficulty": "Easy|Medium|Hard", "reason": "Why this helps", "tags": ["Tag1"] }
  ],
  "encouragement": "A warm, encouraging message"
}

Be ENCOURAGING and SUPPORTIVE. Focus on GROWTH. Provide SPECIFIC, ACTIONABLE suggestions. NEVER mention hiring decisions.
Output JSON only:`;

        span.setAttribute("ai.model_id", MODEL_ID);
        const text = await callNova(systemPrompt, userPrompt, 3000);

        const parseResult = parseNovaJSON<CoachingFeedback>(text, DEFAULT_COACHING_FEEDBACK);

        if (!parseResult.success) {
          Sentry.captureMessage("Nova Coaching feedback parsing failed", {
            level: "warning",
            extra: { rawResponse: parseResult.rawText?.substring(0, 500) }
          });
          return DEFAULT_COACHING_FEEDBACK;
        }

        const feedback = parseResult.data;
        return {
          overallLevel: feedback.overallLevel || calculateSkillLevel(feedback.overallScore || 5),
          overallScore: typeof feedback.overallScore === 'number'
            ? Math.min(10, Math.max(1, feedback.overallScore))
            : 5,
          categories: {
            problemSolving: feedback.categories?.problemSolving || DEFAULT_COACHING_FEEDBACK.categories.problemSolving,
            codeQuality: feedback.categories?.codeQuality || DEFAULT_COACHING_FEEDBACK.categories.codeQuality,
            communication: feedback.categories?.communication || DEFAULT_COACHING_FEEDBACK.categories.communication,
            optimization: feedback.categories?.optimization || DEFAULT_COACHING_FEEDBACK.categories.optimization,
          },
          strengths: Array.isArray(feedback.strengths) && feedback.strengths.length > 0
            ? feedback.strengths
            : DEFAULT_COACHING_FEEDBACK.strengths,
          improvementPlan: Array.isArray(feedback.improvementPlan) && feedback.improvementPlan.length > 0
            ? feedback.improvementPlan
            : DEFAULT_COACHING_FEEDBACK.improvementPlan,
          recommendedProblems: Array.isArray(feedback.recommendedProblems) && feedback.recommendedProblems.length > 0
            ? feedback.recommendedProblems
            : DEFAULT_COACHING_FEEDBACK.recommendedProblems,
          encouragement: typeof feedback.encouragement === 'string' && feedback.encouragement
            ? feedback.encouragement
            : DEFAULT_COACHING_FEEDBACK.encouragement,
        };
      }, GEMINI_RETRY_CONFIG, 'generatePracticeInterviewFeedback');
    } catch (error) {
      Sentry.captureException(error);
      console.error("Coaching feedback generation failed:", error);
      return DEFAULT_COACHING_FEEDBACK;
    }
  });
}

// ============================================================================
// Code Review (replaces CodeRabbit)
// ============================================================================

export interface CodeIssue {
  severity: 'high' | 'medium' | 'low';
  message: string;
  line?: number;
}

export interface CodeReview {
  summary: string;
  issues: CodeIssue[];
  overallRating: number;
  walkthrough: string[];
}

export async function reviewCode(code: string, language: string): Promise<CodeReview> {
  try {
    const sanitizedCode = sanitizeCode(code);
    const sanitizedLanguage = sanitizeForPrompt(language);

    return await withNovaRetry(async () => {
      const systemPrompt = "You are a senior engineer doing a code review. Focus on: correctness, efficiency, readability, edge cases. Be specific. Return JSON only.";

      const userPrompt = `Language: ${sanitizedLanguage}

Review this code:
\`\`\`${sanitizedLanguage}
${sanitizedCode}
\`\`\`

Return JSON with this structure:
{
  "summary": "Overall summary of the code review",
  "issues": [
    { "severity": "high|medium|low", "message": "Issue description", "line": 1 }
  ],
  "overallRating": 1-5,
  "walkthrough": ["Step 1 of analysis", "Step 2 of analysis"]
}`;

      const text = await callNova(systemPrompt, userPrompt);

      const defaultReview: CodeReview = {
        summary: "Code review completed.",
        issues: [],
        overallRating: 3,
        walkthrough: ["Analysis completed."],
      };

      const parseResult = parseNovaJSON<CodeReview>(text, defaultReview);
      if (!parseResult.success) {
        return defaultReview;
      }

      const data = parseResult.data;
      return {
        summary: typeof data.summary === 'string' ? data.summary : defaultReview.summary,
        issues: Array.isArray(data.issues) ? data.issues.map(i => ({
          severity: (['high', 'medium', 'low'].includes(i.severity) ? i.severity : 'medium') as 'high' | 'medium' | 'low',
          message: typeof i.message === 'string' ? i.message : 'Unknown issue',
          line: typeof i.line === 'number' ? i.line : undefined,
        })) : [],
        overallRating: typeof data.overallRating === 'number' ? Math.min(5, Math.max(1, data.overallRating)) : 3,
        walkthrough: Array.isArray(data.walkthrough) ? data.walkthrough : defaultReview.walkthrough,
      };
    }, GEMINI_RETRY_CONFIG, 'reviewCode');
  } catch (error) {
    Sentry.captureException(error);
    console.error("Code review failed:", error);
    return {
      summary: "Code review failed due to an error.",
      issues: [],
      overallRating: 3,
      walkthrough: ["Review could not be completed."],
    };
  }
}

// ============================================================================
// Follow-up Question Generation
// ============================================================================

export async function generateFollowUp(
  code: string,
  analysis: CodeAnalysisResult,
  conversationHistory: { role: string; message: string }[]
): Promise<string> {
  try {
    const sanitizedCode = sanitizeCode(code);

    const systemPrompt = "You are Alexis, a senior engineer interviewing a candidate. Based on their code and the analysis provided, ask ONE sharp follow-up question a senior engineer would ask. Be conversational, not robotic. Max 2 sentences. Never give away the answer.";

    const historyContext = conversationHistory.length > 0
      ? `\nConversation so far:\n${conversationHistory.map(m => `${m.role}: ${m.message}`).join('\n')}`
      : '';

    const userPrompt = `Code:
\`\`\`
${sanitizedCode}
\`\`\`

Analysis:
- Complexity: ${analysis.complexity}
- Issues: ${analysis.issues.join(', ') || 'None'}
- Score: ${analysis.score}/10
${historyContext}

Ask ONE follow-up question:`;

    const text = await callNova(systemPrompt, userPrompt, 200);
    return text.trim() || "Can you walk me through the time complexity of your approach?";
  } catch (error) {
    console.error("Follow-up generation failed:", error);
    return "Can you walk me through the time complexity of your approach?";
  }
}

// ============================================================================
// Nova Embeddings — Code Similarity Scoring
// ============================================================================

export interface SimilarityScore {
  score: number;
  label: 'optimal' | 'good' | 'needs-work' | 'suboptimal';
  explanation: string;
}

async function getEmbedding(text: string): Promise<number[]> {
  const command = new InvokeModelCommand({
    modelId: EMBEDDING_MODEL_ID,
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({ inputText: text }),
  });

  const response = await client.send(command);
  const result = JSON.parse(new TextDecoder().decode(response.body));
  return result.embedding;
}

function cosineSimilarity(a: number[], b: number[]): number {
  const dot = a.reduce((sum, ai, i) => sum + ai * b[i], 0);
  const magA = Math.sqrt(a.reduce((sum, ai) => sum + ai * ai, 0));
  const magB = Math.sqrt(b.reduce((sum, bi) => sum + bi * bi, 0));
  if (magA === 0 || magB === 0) return 0;
  return dot / (magA * magB);
}

export async function scoreCodeSimilarity(
  candidateCode: string,
  optimalSolution: string,
  language: string
): Promise<SimilarityScore> {
  try {
    const [candidateEmb, optimalEmb] = await Promise.all([
      getEmbedding(`${language} code:\n${candidateCode}`),
      getEmbedding(`${language} code:\n${optimalSolution}`),
    ]);

    const similarity = cosineSimilarity(candidateEmb, optimalEmb);
    const score = Math.round(similarity * 100);

    return {
      score,
      label: similarity > 0.85 ? 'optimal' :
             similarity > 0.65 ? 'good' :
             similarity > 0.45 ? 'needs-work' : 'suboptimal',
      explanation: `Your solution is ${score}% semantically similar to an optimal ${language} approach.`,
    };
  } catch (error) {
    console.error("Code similarity scoring failed:", error);
    return {
      score: 0,
      label: 'suboptimal',
      explanation: "Similarity scoring unavailable.",
    };
  }
}

// Re-export the model reference name for any code that checks it
export const model = { name: MODEL_ID };
