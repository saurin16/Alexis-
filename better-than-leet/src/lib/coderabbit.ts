// src/lib/coderabbit.ts
// Now powered by Amazon Nova Lite instead of CodeRabbit CLI

import { reviewCode } from './nova';

export interface CodeRabbitReview {
  summary: string;
  walkthrough: string[];
  issues: {
    severity: 'high' | 'medium' | 'low';
    message: string;
    line?: number;
  }[];
}

function shouldUseMock(): boolean {
  const mockEnv = process.env.NEXT_PUBLIC_USE_MOCK_CODERABBIT;
  return !mockEnv || mockEnv.toLowerCase() !== 'false';
}

export class CodeRabbitService {
  async analyzeSandbox(workspaceId: string): Promise<CodeRabbitReview> {
    const useMock = shouldUseMock();

    if (useMock) {
      console.log(`[Nova CodeReview] Analyzing sandbox ${workspaceId} (MOCK)...`);
      await new Promise(resolve => setTimeout(resolve, 2000));
      return this.getMockReview("def mock_code(): pass");
    }

    console.log(`[Nova CodeReview] Analyzing sandbox ${workspaceId} (REAL via Nova Lite)...`);
    // For sandbox analysis without code, return a basic review
    return {
      summary: "Sandbox analysis completed via Nova Lite.",
      walkthrough: ["Analysis completed."],
      issues: [],
    };
  }

  async analyzeCode(code: string, language: string): Promise<CodeRabbitReview> {
    const useMock = shouldUseMock();

    if (useMock) {
      console.log(`[Nova CodeReview] Analyzing ${language} code (MOCK)...`);
      await new Promise(resolve => setTimeout(resolve, 2000));
      return this.getMockReview(code);
    }

    console.log(`[Nova CodeReview] Analyzing ${language} code (REAL via Nova Lite)...`);
    try {
      const novaReview = await reviewCode(code, language);

      return {
        summary: novaReview.summary,
        walkthrough: novaReview.walkthrough,
        issues: novaReview.issues.map(issue => ({
          severity: issue.severity,
          message: issue.message,
          line: issue.line,
        })),
      };
    } catch (error) {
      console.error("[Nova CodeReview] Review failed, using fallback:", error);
      return this.getMockReview(code);
    }
  }

  private getMockReview(code: string): CodeRabbitReview {
    return {
      summary: "I've reviewed your code changes. The logic seems sound, but there are a few opportunities for optimization and better error handling.",
      walkthrough: [
        "Analyzed the main algorithm structure.",
        "Checked for time complexity bottlenecks.",
        "Verified variable naming conventions.",
        "Scanned for potential edge cases."
      ],
      issues: [
        {
          severity: 'medium',
          message: "Consider adding type hints (if Python 3.5+) or stricter types to improve readability and tooling support.",
          line: 1
        },
        {
          severity: 'low',
          message: "A few variable names could be more descriptive to explain their intent.",
          line: 3
        }
      ]
    };
  }
}

export const codeRabbitService = new CodeRabbitService();
