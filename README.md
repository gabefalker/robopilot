# RoboPilot

RoboPilot is a hackathon-ready 2D robot planner demo for Gemma 4 31B on Cerebras. It turns natural-language commands into a safe JSON plan, shows safety checks and inference timing, then animates a tabletop robot moving objects in a browser simulator.

## Run it

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

No install step is required; the app uses only built-in Node.js APIs.

## Add API keys

Copy `.env.example` to `.env.local` and add your approved Cerebras hackathon key:

```bash
CEREBRAS_API_KEY=your_key_here
CEREBRAS_MODEL=gemma-4-31b
```

The hackathon brief says Gemma 4 uses the standard Cerebras Inference API and existing Cerebras API keys, with no separate preview endpoint. The app rehearses in mock/fallback mode without a key, so you can still practice the demo.

## Demo script

1. Use **Gemma 4** for the live hackathon route, or **Mock** for rehearsal.
2. Try: `Move the red cube next to the blue cup.`
3. Review the JSON plan and safety checks.
4. Point out the Cerebras timing/usage metrics when live inference is active.
5. Click **Execute** to animate the robot.
6. Try a blocked prompt like `Throw the green ball off the table.`
