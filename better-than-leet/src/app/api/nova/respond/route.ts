import { NextRequest, NextResponse } from 'next/server';
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

const client = new BedrockRuntimeClient({
  region: process.env.AWS_REGION || "us-east-1",
});

const MODEL_ID = "amazon.nova-lite-v1:0";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { systemInstruction, userInput, conversationHistory, codeContext } = body;

    if (!userInput) {
      return NextResponse.json({ error: 'Missing userInput' }, { status: 400 });
    }

    const fullSystemPrompt = systemInstruction || "You are Alexis, a senior software engineer conducting a technical interview. Be conversational, concise (under 3 sentences), and never give away answers.";

    const userMessage = [
      conversationHistory ? `Recent conversation:\n${conversationHistory}` : '',
      codeContext || '',
      `\nRespond to: ${userInput}`,
    ].filter(Boolean).join('\n');

    const command = new ConverseCommand({
      modelId: MODEL_ID,
      system: [{ text: fullSystemPrompt }],
      messages: [{ role: "user", content: [{ text: userMessage }] }],
      inferenceConfig: { maxTokens: 300, temperature: 0.7 },
    });

    const response = await client.send(command);
    const text = response.output?.message?.content?.[0]?.text || "Could you repeat that?";

    return NextResponse.json({ response: text });
  } catch (error) {
    console.error("[Nova Respond API] Error:", error);
    return NextResponse.json(
      { error: 'Failed to generate response', response: "I had a brief issue. Could you repeat that?" },
      { status: 500 }
    );
  }
}
