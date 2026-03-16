# BetterThanLeet Setup & Run Guide

Complete guide to get the Amazon Nova-powered AI technical interview platform running locally.

---

## Prerequisites

| Requirement | Version | Check |
|-------------|---------|-------|
| **Node.js** | 18+ (recommended 20+) | `node --version` |
| **npm** | 9+ | `npm --version` |
| **Git** | Any recent | `git --version` |
| **Browser** | Chrome or Edge (required for Web Speech API) | — |
| **AWS Account** | With Bedrock access enabled | See Step 1 below |
| **Daytona Account** | For live sandbox execution (optional for demo) | [daytona.io](https://daytona.io) |

---

## Step 1: Enable Amazon Bedrock Model Access

Before running anything, you need to enable the three Nova models in your AWS account.

1. Go to the [AWS Bedrock Console](https://console.aws.amazon.com/bedrock/)
2. Select region **us-east-1** (N. Virginia)
3. In the left sidebar, click **Model access**
4. Click **Manage model access** and enable:
   - **Amazon Nova Lite** (`amazon.nova-lite-v1:0`) — text reasoning
   - **Amazon Nova Sonic** (`amazon.nova-sonic-v1:0`) — voice (future)
   - **Amazon Nova Embed Text** (`amazon.nova-embed-text-v1:0`) — code similarity
5. Wait for access status to show **Access granted** (usually instant)

### Get AWS Credentials

Option A — **IAM User** (simplest for hackathon):

1. Go to [IAM Console](https://console.aws.amazon.com/iam/) > Users > Create user
2. Attach the policy `AmazonBedrockFullAccess`
3. Create an access key under the Security credentials tab
4. Save the **Access Key ID** and **Secret Access Key**

Option B — **AWS CLI** (if already configured):

```bash
aws configure
# This sets up ~/.aws/credentials which the SDK reads automatically
```

If using Option B, you can leave `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` blank in `.env.local` — the SDK will find credentials automatically.

---

## Step 2: Clone & Install

```bash
git clone https://github.com/nihalnihalani/BetterThanLeet.git
cd BetterThanLeet
npm install
```

This installs all dependencies including:
- `@aws-sdk/client-bedrock-runtime` — Amazon Nova API client
- `@daytonaio/sdk` — Daytona sandbox management
- `next` 16 + `react` 19 — frontend framework
- `@monaco-editor/react` — VS Code editor component
- `zustand` — state management

---

## Step 3: Configure Environment Variables

Create the `.env.local` file in the project root:

```bash
# On macOS/Linux:
cp .env.local.example .env.local 2>/dev/null || touch .env.local

# On Windows (PowerShell):
New-Item -Path .env.local -ItemType File -Force
```

Open `.env.local` and add:

```env
# ═══════════════════════════════════════
# AMAZON NOVA — REQUIRED
# ═══════════════════════════════════════
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=AKIA...your_key_here
AWS_SECRET_ACCESS_KEY=your_secret_here

# ═══════════════════════════════════════
# DAYTONA SANDBOX — REQUIRED for live code execution
# ═══════════════════════════════════════
DAYTONA_API_KEY=your_daytona_api_key
DAYTONA_API_URL=https://app.daytona.io/api

# ═══════════════════════════════════════
# MOCK MODES — Set to 'true' to skip real services
# ═══════════════════════════════════════
# Use these for local development or demos without real API keys:
NEXT_PUBLIC_USE_MOCK_DAYTONA=true
NEXT_PUBLIC_USE_MOCK_CODERABBIT=true

# ═══════════════════════════════════════
# SENTRY — OPTIONAL (error monitoring)
# ═══════════════════════════════════════
# SENTRY_AUTH_TOKEN=your_sentry_token
```

### Environment Variables Reference

| Variable | Required | Description |
|----------|:--------:|-------------|
| `AWS_REGION` | Yes | AWS region for Bedrock. Use `us-east-1` |
| `AWS_ACCESS_KEY_ID` | Yes* | AWS IAM access key. *Skip if using AWS CLI profile |
| `AWS_SECRET_ACCESS_KEY` | Yes* | AWS IAM secret key. *Skip if using AWS CLI profile |
| `DAYTONA_API_KEY` | For live sandboxes | Daytona API key from [daytona.io](https://daytona.io) |
| `DAYTONA_API_URL` | For live sandboxes | Daytona server URL |
| `NEXT_PUBLIC_USE_MOCK_DAYTONA` | No | `true` = fake sandbox (no Daytona needed) |
| `NEXT_PUBLIC_USE_MOCK_CODERABBIT` | No | `true` = mock code reviews |
| `SENTRY_AUTH_TOKEN` | No | Sentry error tracking token |

---

## Step 4: Run the App

### Development Mode (with hot reload)

```bash
npm run dev
```

Open **http://localhost:3000** in Chrome or Edge.

### Production Build (verify everything compiles)

```bash
npm run build
npm start
```

### Run Tests

```bash
npm test
```

---

## Step 5: Using the App

### Landing Page (`/`)

The home page shows an overview. Click **Start Interview** or **Practice Mode** to begin.

### Interview Mode (`/interview`)

A real technical interview with Alexis:

1. **Select a problem** from the problem selector
2. **Wait for the workspace** to initialize (or mock to load)
3. **Alexis connects** — she'll greet you and explain the problem via voice
4. **Code in the editor** — Alexis watches your code in real time
5. **Talk to Alexis** — explain your approach; she'll ask follow-ups
6. **Run your code** — click Run to execute in the Daytona sandbox
7. **End interview** — generates a Hire/No Hire report with scores

**Microphone required** — Chrome will ask for permission on first connect.

### Practice Mode (`/practice`)

Same as interview mode but with coaching feedback instead of hire/no-hire decisions. Choose company-specific problems (Google, Meta, Amazon, Microsoft, Apple).

### System Design Mode (`/system-design`)

Voice-guided system design interviews with Mermaid diagram support.

---

## How the AI Stack Works

```
Candidate speaks    ─── Web Speech API (STT) ──→  Text
                                                      │
                                                      ▼
                                              ┌──────────────┐
                                              │ Nova 2 Lite  │
                                              │ (Reasoning)  │
                                              └──────┬───────┘
                                                     │
Candidate hears     ←── Web Speech API (TTS) ───  Response text
                                                      │
                                                      ▼
Code in editor      ─── Nova 2 Lite ──→  Analysis (complexity, issues)
                                                      │
                                                      ▼
                    ─── Nova Embeddings ──→  Similarity score vs optimal
                                                      │
                                                      ▼
                    ─── Nova 2 Lite ──→  Final Hire/No Hire report
```

### Models Used

| Model | Model ID | Purpose |
|-------|----------|---------|
| **Nova 2 Lite** | `amazon.nova-lite-v1:0` | Code analysis, follow-up questions, reports, coaching |
| **Nova 2 Sonic** | `amazon.nova-sonic-v1:0` | Voice (production path; fallback uses Web Speech API) |
| **Nova Embed Text** | `amazon.nova-embed-text-v1:0` | Code similarity scoring via embeddings |

### Key Files

| File | What It Does |
|------|-------------|
| `src/lib/nova.ts` | All Nova 2 Lite AI calls (analysis, reports, reviews, embeddings) |
| `src/lib/nova-sonic.ts` | AlexisVoiceAgent class (TTS/STT with Web Speech API fallback) |
| `src/lib/nova-live-client.ts` | Real-time interview client (replaces Gemini Live WebSocket) |
| `src/app/api/nova/respond/route.ts` | Server-side Nova response generation endpoint |
| `src/lib/daytona.ts` | Daytona sandbox management (unchanged) |
| `src/lib/coderabbit.ts` | Code review service (now powered by Nova Lite) |
| `src/lib/store.ts` | Zustand interview state management (unchanged) |

---

## Troubleshooting

### "AccessDeniedException" or "UnauthorizedException" from Bedrock

- Verify your AWS credentials are correct in `.env.local`
- Confirm you've enabled the Nova models in Bedrock Console (Step 1)
- Make sure your IAM user has `AmazonBedrockFullAccess` policy
- Check the region is `us-east-1`

### Microphone not working

- Use **Chrome** or **Edge** (Firefox has limited Web Speech API support)
- Allow microphone permission when the browser prompts
- Check that no other app (Zoom, Teams) is using the mic
- Try `chrome://settings/content/microphone` to verify permissions

### Voice not speaking (TTS silent)

- Web Speech API requires a user interaction (click) before first playback
- Check `chrome://settings/content/sound` — ensure the site isn't muted
- Try a different voice: the app prefers "Samantha" or "Google US English"

### "Module not found" or build errors

```bash
# Clean install
rm -rf node_modules .next
npm install
npm run build
```

### Daytona workspace creation fails

- Set `NEXT_PUBLIC_USE_MOCK_DAYTONA=true` in `.env.local` to use mock mode
- If using real Daytona, verify `DAYTONA_API_KEY` and `DAYTONA_API_URL`
- Check Daytona dashboard for quota/rate limit issues

### "No speech detected" or STT returns empty

- Speak clearly and close to the microphone
- Check the browser console for `[Nova Live] STT error:` messages
- SpeechRecognition requires a secure context (HTTPS or localhost)
- If running on a remote server, use HTTPS

---

## Wizard Mode (Demo Insurance)

For presentations where you need guaranteed behavior:

1. Start an interview normally
2. Press **Ctrl+Shift+X** to activate Wizard Mode
3. Each press advances through a scripted interview dialogue
4. The voice agent reads pre-written lines instead of generating AI responses

This ensures your demo works perfectly regardless of API latency or AI unpredictability.

---

## Project Structure

```
better-than-leet/
├── src/
│   ├── app/                          # Next.js App Router
│   │   ├── page.tsx                  # Landing page
│   │   ├── interview/page.tsx        # Real interview mode
│   │   ├── practice/page.tsx         # Practice/coaching mode
│   │   ├── system-design/page.tsx    # System design interviews
│   │   └── api/                      # Backend API routes
│   │       ├── nova/respond/         # Nova Live response generation
│   │       ├── analysis/review/      # Code analysis (Nova Lite)
│   │       ├── analysis/autofix/     # Auto-fix generation (Nova Lite)
│   │       ├── analysis/coderabbit/  # Code review (Nova Lite)
│   │       ├── interview/report/     # Hire report generation (Nova Lite)
│   │       ├── practice/feedback/    # Coaching feedback (Nova Lite)
│   │       ├── sandbox/              # Daytona workspace operations
│   │       └── tts/                  # Text processing for speech
│   ├── components/
│   │   ├── agent/                    # Voice agent UI (InterviewAgent, Visualizer)
│   │   ├── analysis/                 # Code review panels
│   │   ├── editor/                   # Monaco code editor
│   │   ├── interview/                # Dashboard, timer, controls, reports
│   │   ├── practice/                 # Practice mode UI
│   │   └── ui/                       # Shadcn/Radix UI components
│   ├── lib/
│   │   ├── nova.ts                   # Amazon Nova 2 Lite — all AI reasoning
│   │   ├── nova-sonic.ts             # Amazon Nova Sonic voice agent
│   │   ├── nova-live-client.ts       # Real-time interview client
│   │   ├── daytona.ts                # Daytona sandbox SDK wrapper
│   │   ├── coderabbit.ts             # Code review (powered by Nova)
│   │   ├── store.ts                  # Zustand state management
│   │   ├── coaching.ts               # Coaching feedback types
│   │   ├── agent-reasoning.ts        # Multi-step agent logic
│   │   ├── agent-tools.ts            # Tool implementations for voice agent
│   │   └── constants.ts              # App-wide constants
│   └── data/                         # Problem sets, company problems
├── public/                           # Static assets, screenshots
├── .env.local                        # Environment variables (not committed)
├── package.json                      # Dependencies & scripts
├── next.config.ts                    # Next.js configuration
├── devpost.md                        # Hackathon submission writeup
└── guide.md                          # This file
```

---

## Available Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start dev server with hot reload (http://localhost:3000) |
| `npm run build` | Production build — verifies TypeScript, no errors |
| `npm start` | Serve production build |
| `npm run lint` | Run ESLint |
| `npm test` | Run Vitest test suite |
| `npm run test:integration` | Run integration tests |

---

## Quick Demo Checklist

For a quick demo without full infrastructure:

1. Set `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` in `.env.local`
2. Set `NEXT_PUBLIC_USE_MOCK_DAYTONA=true`
3. Set `NEXT_PUBLIC_USE_MOCK_CODERABBIT=true`
4. Run `npm run dev`
5. Open http://localhost:3000 in Chrome
6. Go to Interview or Practice mode
7. Allow microphone when prompted
8. Talk to Alexis and code in the editor

The mock modes simulate Daytona sandboxes and code reviews locally so you only need AWS credentials for the AI to work.

---

## Switching from Mock to Real Daytona

When you're ready for real code execution:

1. Sign up at [daytona.io](https://daytona.io) and get API credentials
2. Update `.env.local`:

```env
DAYTONA_API_KEY=your_real_key
DAYTONA_API_URL=https://app.daytona.io/api
NEXT_PUBLIC_USE_MOCK_DAYTONA=false
NEXT_PUBLIC_USE_MOCK_CODERABBIT=false
```

3. Restart the dev server (`npm run dev`)

Now code execution, test running, and package installation happen in real isolated Linux containers.
