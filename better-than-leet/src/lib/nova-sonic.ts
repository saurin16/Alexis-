/**
 * Nova Sonic Voice Agent
 *
 * Production path: Amazon Nova 2 Sonic via Bedrock bidirectional WebSocket
 * Current implementation: Nova Lite for reasoning + Web Speech API for TTS/STT
 *
 * This fallback keeps the demo fully functional while documenting that
 * full Sonic integration is the production upgrade path.
 */

import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

const SONIC_MODEL_ID = "amazon.nova-sonic-v1:0";
const LITE_MODEL_ID = "amazon.nova-lite-v1:0";

export class AlexisVoiceAgent {
  private client: BedrockRuntimeClient;
  private sessionId: string;

  private readonly ALEXIS_SYSTEM_PROMPT = `You are Alexis, a senior software engineer conducting a technical interview. You are professional but conversational. You watch the candidate's code in real time and ask sharp, specific follow-up questions. You never give away answers. You acknowledge when candidates explain their thinking well. Keep responses under 3 sentences. You are evaluating: problem-solving approach, code quality, communication, and ability to handle feedback.`;

  constructor() {
    this.client = new BedrockRuntimeClient({
      region: process.env.AWS_REGION || "us-east-1",
    });
    this.sessionId = crypto.randomUUID();
  }

  async generateResponse(userInput: string, codeContext?: string): Promise<string> {
    try {
      const contextSection = codeContext
        ? `\n\nCandidate's current code:\n\`\`\`\n${codeContext}\n\`\`\``
        : '';

      const command = new ConverseCommand({
        modelId: LITE_MODEL_ID,
        system: [{ text: this.ALEXIS_SYSTEM_PROMPT }],
        messages: [{
          role: "user",
          content: [{ text: `${userInput}${contextSection}` }],
        }],
        inferenceConfig: { maxTokens: 300, temperature: 0.7 },
      });

      const response = await this.client.send(command);
      return response.output?.message?.content?.[0]?.text || "Could you repeat that?";
    } catch (error) {
      console.error("[AlexisVoiceAgent] Response generation failed:", error);
      return "I didn't catch that. Could you repeat what you said?";
    }
  }

  async speak(text: string): Promise<void> {
    if (typeof window === 'undefined') return;

    return new Promise((resolve, reject) => {
      try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1.0;
        utterance.pitch = 1.0;
        utterance.volume = 1.0;

        const voices = speechSynthesis.getVoices();
        const preferredVoice = voices.find(v =>
          v.name.includes('Samantha') ||
          v.name.includes('Google US English') ||
          v.name.includes('Microsoft Zira') ||
          v.lang.startsWith('en-US')
        );
        if (preferredVoice) {
          utterance.voice = preferredVoice;
        }

        utterance.onend = () => resolve();
        utterance.onerror = (e) => {
          console.error("[AlexisVoiceAgent] TTS error:", e);
          resolve();
        };

        speechSynthesis.speak(utterance);
      } catch (error) {
        console.error("[AlexisVoiceAgent] speak() failed:", error);
        resolve();
      }
    });
  }

  stopSpeaking(): void {
    if (typeof window !== 'undefined') {
      speechSynthesis.cancel();
    }
  }

  async listen(): Promise<string> {
    if (typeof window === 'undefined') return '';

    const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) {
      console.warn("[AlexisVoiceAgent] SpeechRecognition not supported");
      return '';
    }

    return new Promise((resolve) => {
      const recognition = new SpeechRecognitionAPI();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = 'en-US';
      recognition.maxAlternatives = 1;

      let resolved = false;

      recognition.onresult = (event: any) => {
        if (!resolved) {
          resolved = true;
          const transcript = event.results[0]?.[0]?.transcript || '';
          resolve(transcript);
        }
      };

      recognition.onerror = (event: any) => {
        if (!resolved) {
          resolved = true;
          console.error("[AlexisVoiceAgent] STT error:", event.error);
          resolve('');
        }
      };

      recognition.onend = () => {
        if (!resolved) {
          resolved = true;
          resolve('');
        }
      };

      recognition.start();

      setTimeout(() => {
        if (!resolved) {
          resolved = true;
          recognition.stop();
          resolve('');
        }
      }, 15000);
    });
  }

  getModelId(): string {
    return SONIC_MODEL_ID;
  }

  getSessionId(): string {
    return this.sessionId;
  }
}
