import { NextRequest } from 'next/server';
import { errorResponse, handleApiError } from '@/lib/api-utils';
import { TTSRequestSchema, validateRequest } from '@/lib/schemas';
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

const client = new BedrockRuntimeClient({
  region: process.env.AWS_REGION || "us-east-1",
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    const validation = validateRequest(TTSRequestSchema, body);
    if (!validation.success) {
      return errorResponse(validation.error || 'Invalid request', 400, 'VALIDATION_ERROR');
    }

    const { text } = validation.data!;

    // Use Nova Lite to generate a clean spoken version of the text
    // The actual TTS is handled client-side via Web Speech API
    // This endpoint now serves as a text-processing pass-through
    const command = new ConverseCommand({
      modelId: "amazon.nova-lite-v1:0",
      system: [{ text: "Convert the following text into natural, conversational speech text. Keep it concise. Return ONLY the text to speak, no markup." }],
      messages: [{ role: "user", content: [{ text }] }],
      inferenceConfig: { maxTokens: 500, temperature: 0.3 },
    });

    const response = await client.send(command);
    const spokenText = response.output?.message?.content?.[0]?.text || text;

    // Return as JSON for client-side Web Speech API to consume
    return new Response(JSON.stringify({ text: spokenText }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  } catch (error) {
    return handleApiError(error, 'TTS Error');
  }
}
