# VoltLock — Demo Video Recording Table & Voiceover Script

Synced verbatim to the generated AssemblyAI voiceover (`voice_id: toufiq-real-9b2619`, total length **`6:22`**, **`381.87s`**) in:
- `C:\Users\toufi\Desktop\demo-videos\sentry-hack\sentry-voiceover-full.mp3`
- `C:\Users\toufi\Desktop\demo-videos\sentry-hack\sentry-voiceover-full.wav`
- `C:\Users\toufi\Desktop\demo-videos\sentry-hack\vo\manifest.json`

## Exact Recording Schedule (`M:SS` — measured directly from WAV durations)

| Time (`M:SS`) | Audio File | Duration | Screen / Tab to Show | Exact Actions to Record |
| --- | --- | --- | --- | --- |
| **`0:00 – 0:28`** | `vo/01-hook.wav` | `0:28` | VoltLock `/` (Dark Landing Page — Hero) | Stay on hero waterfall (`e401d29b` vs `86e43b12` + `190 vs 140 kW` chip). Slow scroll to dark `#results` band at `0:22`. |
| **`0:28 – 1:20`** | `vo/02-example.wav` | `0:52` | `/pitch` Slides `01` → `02` → `03` | `0:28` Slide 1 (`VOLTLOCK` cover) → `0:40` Slide 2 (`Same burst, two different stories`) → `1:05` Slide 3 (yellow universal race statement). |
| **`1:21 – 2:16`** | `vo/03-why-sentry.wav` | `0:55` | `/pitch` Slides `04` → `05` → `06` | `1:21` Slide 4 (`That’s why we built VoltLock` reveal) → `1:42` Slide 5 (`One scenario, three modes`) → `1:56` Slide 6 (7-step flow). |
| **`2:16 – 2:55`** | `vo/04-live-console.wav` | `0:38` | VoltLock `/app` (Live Console) | Point at SVG load chart (`145 / 150 kW`), Bay 1–4 full-day sessions (`11` rows), `live=connected`, toggle `Unsafe` → `Serial` → `Locked`, hover `Export JSON`. |
| **`2:55 – 3:42`** | `vo/05-what-went-wrong.wav` | `0:47` | `/app` `Session runs` → `/pitch` Slide `08` | `2:55` highlight `OVERLOAD` (`190 kW`) vs `OK` (`140 kW`) rows in Neon-persisted ledger → `3:18` switch to `/pitch` Slide 8 (`10/10`, `2/2`, `241 vs 529`, `0/10` + waterfall code). |
| **`3:43 – 4:28`** | `vo/06-sentry-waterfalls.wav` | `0:46` | Sentry UI (AI Spans Waterfalls) | `3:43` winner `e401d29b` (`EV-B` Bay 3, `240.59ms` lock → `COMMIT`) → `3:58` loser `86e43b12` (`EV-A` Bay 2, `528.62ms` lock wait → `ROLLBACK`, `status: ok`) → `4:12` live burst `38d29c18` (`8.25s`, `64` spans, 2 overlapping agents). |
| **`4:29 – 5:53`** | `vo/07-performance-bonus.wav` | `1:24` | Sentry UI (`AI Agents`, `Explore`, `Conversations`, `Issues`) | `4:29` `Dashboards → AI Agents` & `Explore → Agents` (`16` runs, `36` LLM calls, `34,931` tok, `$0.0257`, `0%` errors) → `5:00` `Conversations` `conv_multiturn_46bf3d` (Turn 1 book, Turn 2 refuse) → `5:22` pricing note (`$0.45/$3.20` vs `$0.80/$4.00`) → `5:38` `Issues` `VOLTLOCK-AGENT-1` (Groq `429`). |
| **`5:53 – 6:22`** | `vo/08-close.wav` | `0:29` | `/pitch` Slide `09` → GitHub / Live URL | Stay on Slide 9 (`Don’t trust green logs. Trace the race.`) → `6:12` briefly show GitHub repo `toufiqfarhan0/sentry-h` / live Vercel URL. |

*(There is a **`0.45s`** natural breath gap between each WAV clip in `sentry-voiceover-full.mp3`.)*

## Verbatim Narration Script

### `0:00 – 0:28` — `01-hook.wav`
> Hi everyone, I'm Farhan, and this is my submission for the Sentry Agent Tracing Challenge. It's called VoltLock. Quick note up front — I'm keeping my face covered for privacy, and this is my real voice. Every developer knows how to spot a crashed AI agent: red stack trace, 500 error, instant alert. The harder bug is when every single span returns green okay, and the real world still breaks.

### `0:28 – 1:20` — `02-example.wav`
> Let me give you a quick three-second example. Picture a 150-kilowatt E V fast-charging depot with four bays: two 100-kilowatt chargers and two 50-kilowatt chargers. That's 300 kilowatts of hardware behind one 150-kilowatt breaker. Bus 41 is already charging on Bay 1 at 90 kilowatts from ten to eleven, leaving 60 kilowatts of headroom. Now two drivers request 50 kilowatts at the exact same moment — E V A on Bay 2, and E V B on Bay 3. Alone, each one fits: 90 plus 50 is 140. Together, they hit 190 kilowatts and trip the breaker. A single-column unique constraint can't stop that, because they're two different bays — and flat logs just show two green 200 okay responses.

### `1:21 – 2:16` — `03-why-sentry.wav`
> Now the real question: why does this need Sentry Agent Tracing? When an L L M sits between a read tool and a write tool, model reasoning latency opens a huge time-of-check to time-of-use race window. That's why we built VoltLock — a controlled experiment using Groq's open-weight Qwen 3.8 27B model, Sentry Node SDK 11.29, and real async Neon Postgres. To be completely upfront: baseline is deliberately unlocked so we can measure the race over real database socket I O, with zero fake sleeps and zero mock traces. Then we test a common quick fix, serial mode, which sets parallel tool calls to false. And finally locked mode, which checks out one Postgres client and holds a transaction-scoped advisory lock across the check and insert.

### `2:16 – 2:55` — `04-live-console.wav`
> Here's the live console wired to Neon Postgres, Groq, and Sentry, with live Server-Sent Events syncing every open tab in real time. The chart shows a valid full-day depot schedule across all four bays — 11 sessions peaking at 145 out of 150 kilowatts — while keeping ten to eleven strictly at Bus 41's 90 kilowatts. Up top, you can switch between Unsafe, Serial, and Locked modes, click any trace I D to copy it straight to Sentry, or export all 8 real persisted experiment runs as JSON.

### `2:55 – 3:42` — `05-what-went-wrong.wav`
> So here's what happened when we fired two real concurrent users against Neon Postgres. In Unsafe baseline mode, 10 out of 10 direct database trials and 2 out of 2 full-stack L L M bursts overloaded to 190 kilowatts. In Serial mode, with parallel tool calls turned off, it still overloaded 2 out of 2 times — because serializing one model turn does not stop two separate users from racing. In Locked mode, using Postgres transaction-scoped advisory locks, zero out of 10 database trials and zero out of 2 L L M bursts overloaded. Peak load held at 140 kilowatts, and normal single bookings still succeed.

### `3:43 – 4:28` — `06-sentry-waterfalls.wav`
> Now let's look straight inside Sentry — this is where everything clicks. Open the two simultaneous traces from our locked burst. The winner, E V B on Bay 3, acquired the advisory lock in 241 milliseconds, inserted, and committed. The loser, E V A on Bay 2, waited 529 milliseconds on that exact same lock, re-read the updated 140-kilowatt load, and rolled back cleanly. And on our live burst trace 38d29c18 — 64 spans in 8.25 seconds — you can literally see both concurrent VoltLock dispatch agents overlapping inside the same distributed request trace.

### `4:29 – 5:53` — `07-performance-bonus.wav`
> On the AI Agents dashboard and Explore view, across 16 runs and 36 model calls, Qwen 3.8 27B used 34,931 tokens at an estimated cost of under three cents. Safety cost an extra 1.73 seconds of average latency and 94 extra tokens — about two and a half percent. We also kept expected capacity rejections at span status okay with custom VoltLock outcome attributes, so Sentry's Tool Errors panel reports zero percent across 17 reserve charger calls instead of punishing working safety checks. Three bonus findings: first, our multi-turn chat inside Sentry Conversations booked E V Chat 1 on turn one and cleanly refused E V Chat 2 on turn two with the exact load table. Second, Sentry estimated pricing at roughly 45 cents input and 3 dollars 20 output per million tokens versus Groq's published 80 cents and 4 dollars — a good reminder that cost widgets are estimates, not invoices. And third, our first unpaced burst surfaced cleanly in Sentry Issues as a real Groq 429 rate-limit error, which pushed us to add inter-burst pacing.

### `5:53 – 6:22` — `08-close.wav`
> To be honest about boundaries: Sentry's free Developer plan includes one user, so judges see full annotated screenshots rather than a shared org login, and Groq's free-tier quota capped our full-stack L L M bursts at two per mode alongside ten direct Postgres trials per mode. Don't trust green logs — trace the race. Everything is MIT-licensed and live at the links below. Thank you so much!
