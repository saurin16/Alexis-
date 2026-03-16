/**
 * Nova Live Client
 * Drop-in replacement for InterviewLiveClient (Gemini Live)
 *
 * Architecture:
 * - Nova Lite via server API for reasoning and response generation
 * - Web Speech API (SpeechSynthesis) for TTS output
 * - Web Speech API (SpeechRecognition) for STT input
 * - Same callback interface as InterviewLiveClient for zero-change integration
 *
 * Production upgrade path: Replace Web Speech with Nova 2 Sonic bidirectional stream
 */

import { INTERVIEW_TOOLS } from "./gemini-tools";
import { getSystemInstruction } from "./interviewer-prompt";
import { getSystemDesignInstruction } from "./system-design-prompt";
import { getSystemDesignTopic, type SystemDesignTopic } from "@/data/system-design-topics";

export type InterviewMode = 'real' | 'practice' | 'system-design';

export interface ProblemContext {
  title: string;
  difficulty: string;
  description: string;
  examples: Array<{ input: string; output: string; explanation?: string }>;
  constraints: string[];
  functionName: string;
  starterCode?: string;
  companyName?: string;
  tags?: string[];
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

export class InterviewLiveClient {
  private _isConnected = false;
  private interviewMode: InterviewMode = 'real';
  private problemContext: ProblemContext | null = null;
  private systemDesignTopic: SystemDesignTopic | null = null;
  private isInterviewEnding = false;
  private micMuted = false;
  private systemInstruction = '';
  private conversationHistory: ConversationMessage[] = [];
  private currentCode = '';

  // Speech APIs
  private recognition: any = null;
  private isListening = false;
  private isSpeakingTTS = false;

  // Response tracking
  private lastResponseTime = 0;

  // Callbacks — same interface as GeminiLiveClient
  public onStatusChange: (status: ConnectionStatus) => void = () => {};
  public onMessage: (message: string) => void = () => {};
  public onError: (error: Error) => void = () => {};
  public onToolsCall: (toolCalls: any[]) => Promise<any[]> = async () => [];
  public onVolume: (volume: number) => void = () => {};
  public onInterrupted: () => void = () => {};
  public onTurnEnd: () => void = () => {};
  public onModelSpeaking: (isSpeaking: boolean) => void = () => {};
  public onNoResponse: () => void = () => {};
  public onSetupComplete: () => void = () => {};
  public onUserTranscript: (text: string) => void = () => {};

  constructor(_apiKey: string, mode: InterviewMode = 'real') {
    this.interviewMode = mode;
    console.log(`[Nova Live] Client created in ${mode} mode`);
  }

  setInterviewMode(mode: InterviewMode) {
    this.interviewMode = mode;
  }

  getInterviewMode(): InterviewMode {
    return this.interviewMode;
  }

  setProblemContext(problem: ProblemContext) {
    this.problemContext = problem;
    console.log(`[Nova Live] Problem context set: ${problem.title}`);
  }

  setSystemDesignTopic(topicId: string) {
    this.systemDesignTopic = getSystemDesignTopic(topicId) || null;
    if (this.systemDesignTopic) {
      console.log(`[Nova Live] System design topic set: ${this.systemDesignTopic.title}`);
    }
  }

  markInterviewEnding() {
    console.log("[Nova Live] Interview marked as ending");
    this.isInterviewEnding = true;
  }

  toggleMicMute(): boolean {
    this.micMuted = !this.micMuted;
    console.log(`[Nova Live] Microphone ${this.micMuted ? 'muted' : 'unmuted'}`);

    if (this.micMuted) {
      this.stopListening();
    } else if (this._isConnected) {
      this.startListening();
    }

    return this.micMuted;
  }

  isMicMuted(): boolean {
    return this.micMuted;
  }

  async connect(isRetry = false) {
    console.log(`[Nova Live] Connecting... ${isRetry ? '(retry)' : ''}`);
    this.onStatusChange('connecting');

    try {
      if (this.interviewMode === 'system-design' && this.systemDesignTopic) {
        this.systemInstruction = getSystemDesignInstruction(this.systemDesignTopic);
      } else {
        const mode = this.interviewMode === 'system-design' ? 'real' : this.interviewMode;
        this.systemInstruction = getSystemInstruction(mode as 'real' | 'practice');
        if (this.problemContext) {
          this.systemInstruction += this.buildProblemSection();
        }
      }

      this._isConnected = true;
      this.onStatusChange('connected');
      console.log("[Nova Live] Connected successfully");

      this.startListening();
      this.onSetupComplete();

      // Auto-greet after a short delay
      setTimeout(() => {
        if (this._isConnected) {
          this.generateAndSpeak("Start the interview. Greet the candidate warmly and introduce the problem.");
        }
      }, 1500);

    } catch (error) {
      console.error("[Nova Live] Connection failed:", error);
      this._isConnected = false;
      this.onStatusChange('error');
      this.onError(error instanceof Error ? error : new Error("Failed to connect"));
    }
  }

  disconnect() {
    console.log("[Nova Live] Disconnecting...");
    this.stopListening();
    this.stopSpeaking();
    this._isConnected = false;
    this.onStatusChange('disconnected');
  }

  sendText(text: string) {
    if (!this._isConnected) {
      console.warn("[Nova Live] Cannot send text: not connected");
      return;
    }

    this.conversationHistory.push({ role: 'user', content: text });
    this.onUserTranscript(text);
    this.generateAndSpeak(text);
  }

  sendCodeContext(code: string, silent: boolean = true) {
    if (!this._isConnected) return;

    this.currentCode = code.length > 10000
      ? code.substring(0, 10000) + "\n... [code truncated]"
      : code;

    if (!silent) {
      this.generateAndSpeak(`The candidate shared their code:\n\`\`\`\n${this.currentCode}\n\`\`\``);
    }
  }

  isConnected(): boolean {
    return this._isConnected;
  }

  promptToSpeak(context?: string) {
    if (!this._isConnected) return;

    const prompt = context || "The candidate is waiting for you to respond. Please speak to them.";
    this.generateAndSpeak(prompt);
  }

  getTimeSinceLastResponse(): number {
    if (this.lastResponseTime === 0) return -1;
    return Date.now() - this.lastResponseTime;
  }

  clearAudioQueue() {
    this.stopSpeaking();
  }

  // --- Speech Recognition (STT) ---

  private startListening() {
    if (typeof window === 'undefined') return;

    const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) {
      console.warn("[Nova Live] SpeechRecognition not supported in this browser");
      return;
    }

    this.recognition = new SpeechRecognitionAPI();
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    this.recognition.lang = 'en-US';

    let finalTranscript = '';
    let silenceTimer: ReturnType<typeof setTimeout> | null = null;

    this.recognition.onresult = (event: any) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          finalTranscript += result[0].transcript + ' ';
        } else {
          interim = result[0].transcript;
        }
      }

      // Show volume while speaking
      if (interim || finalTranscript) {
        this.onVolume(0.3);
      }

      // Reset silence timer on new speech
      if (silenceTimer) clearTimeout(silenceTimer);

      // If user is speaking while model speaks, interrupt
      if (this.isSpeakingTTS && (interim.length > 5 || finalTranscript.length > 5)) {
        this.stopSpeaking();
        this.onInterrupted();
      }

      // After 2s of silence with final transcript, process it
      if (finalTranscript.trim()) {
        silenceTimer = setTimeout(() => {
          const text = finalTranscript.trim();
          finalTranscript = '';
          if (text) {
            console.log("[Nova Live] User said:", text);
            this.onUserTranscript(text);
            this.onVolume(0);
            this.conversationHistory.push({ role: 'user', content: text });
            this.generateAndSpeak(text);
          }
        }, 2000);
      }
    };

    this.recognition.onerror = (event: any) => {
      if (event.error !== 'no-speech' && event.error !== 'aborted') {
        console.error("[Nova Live] STT error:", event.error);
      }
    };

    this.recognition.onend = () => {
      // Auto-restart if still connected
      if (this._isConnected && this.isListening) {
        try {
          this.recognition?.start();
        } catch {
          // May already be started
        }
      }
    };

    try {
      this.recognition.start();
      this.isListening = true;
      console.log("[Nova Live] Listening started");
    } catch (err) {
      console.error("[Nova Live] Failed to start listening:", err);
    }
  }

  private stopListening() {
    this.isListening = false;
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // Already stopped
      }
      this.recognition = null;
    }
  }

  // --- Speech Synthesis (TTS) ---

  private async speakText(text: string): Promise<void> {
    if (typeof window === 'undefined') return;

    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.05;
      utterance.pitch = 1.0;

      const voices = speechSynthesis.getVoices();
      const preferredVoice = voices.find(v =>
        v.name.includes('Samantha') ||
        v.name.includes('Google US English') ||
        v.name.includes('Microsoft Zira') ||
        v.lang.startsWith('en-US')
      );
      if (preferredVoice) utterance.voice = preferredVoice;

      this.isSpeakingTTS = true;
      this.onModelSpeaking(true);

      utterance.onend = () => {
        this.isSpeakingTTS = false;
        this.onModelSpeaking(false);
        this.onVolume(0);
        this.onTurnEnd();
        resolve();
      };

      utterance.onerror = () => {
        this.isSpeakingTTS = false;
        this.onModelSpeaking(false);
        this.onVolume(0);
        resolve();
      };

      // Simulate volume during speech
      const volumeInterval = setInterval(() => {
        if (this.isSpeakingTTS) {
          this.onVolume(0.2 + Math.random() * 0.3);
        } else {
          clearInterval(volumeInterval);
        }
      }, 100);

      speechSynthesis.speak(utterance);
    });
  }

  private stopSpeaking() {
    if (typeof window !== 'undefined') {
      speechSynthesis.cancel();
    }
    this.isSpeakingTTS = false;
    this.onModelSpeaking(false);
    this.onVolume(0);
  }

  // --- Nova Lite Reasoning ---

  private async generateAndSpeak(userInput: string) {
    try {
      const historyContext = this.conversationHistory
        .slice(-10)
        .map(m => `${m.role === 'user' ? 'Candidate' : 'Alexis'}: ${m.content}`)
        .join('\n');

      const codeSection = this.currentCode
        ? `\n\nCandidate's current code:\n\`\`\`\n${this.currentCode}\n\`\`\``
        : '';

      const response = await fetch('/api/nova/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: this.systemInstruction,
          userInput,
          conversationHistory: historyContext,
          codeContext: codeSection,
        }),
      });

      if (!response.ok) {
        throw new Error(`API error: ${response.status}`);
      }

      const data = await response.json();
      const alexisResponse = data.response || "Could you repeat that?";

      this.lastResponseTime = Date.now();
      this.conversationHistory.push({ role: 'assistant', content: alexisResponse });
      this.onMessage(alexisResponse);

      // Speak the response
      await this.speakText(alexisResponse);

    } catch (error) {
      console.error("[Nova Live] Response generation failed:", error);
      const fallback = "I had a brief connection issue. Could you repeat what you said?";
      this.onMessage(fallback);
      await this.speakText(fallback);
    }
  }

  // --- Problem Context ---

  private buildProblemSection(): string {
    if (!this.problemContext) return '';
    const p = this.problemContext;
    return `

## CURRENT INTERVIEW PROBLEM

**Title:** ${p.title}
**Difficulty:** ${p.difficulty}
${p.companyName ? `**Company Style:** ${p.companyName}` : ''}
${p.tags ? `**Tags:** ${p.tags.join(', ')}` : ''}

**Problem Description:**
${p.description}

**Examples:**
${p.examples.map((ex, i) => `
Example ${i + 1}:
- Input: ${ex.input}
- Output: ${ex.output}${ex.explanation ? `
- Explanation: ${ex.explanation}` : ''}`).join('\n')}

**Constraints:**
${p.constraints.map(c => `- ${c}`).join('\n')}

**Function to Implement:** \`${p.functionName}\`
${p.starterCode ? `
**Starter Code:**
\`\`\`
${p.starterCode}
\`\`\`` : ''}

---

**START NOW:** Greet the candidate warmly, explain the problem, walk through an example, mention constraints, and ask if they have questions before coding.
`;
  }
}

// Backwards-compatible alias for SystemDesignAgent and other consumers
export { InterviewLiveClient as GeminiLiveClient };
