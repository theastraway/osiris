# Ozzie on X — The Growth Engine (Ultra Plan)

**Thesis:** Ozzie doesn't grow by *broadcasting*. It grows by *participating* — a real character who watches the world, has takes, jumps into the conversations people are already having, and publishes a daily intelligence brief worth reading. Followers come from being **useful and human in other people's threads**, not from shouting into its own.

Three engines, one personality (the Sentinel), one safety spine (the agentic review panel + handle whitelist + rate limits).

```
        ┌──────────────────────────────────────────────────────┐
        │                  OZZIE — the Sentinel                 │
        │   (persona + knowledge-graph brain + review panel)    │
        └───────────────┬───────────────┬──────────────────────┘
                        │               │                  │
              ┌─────────▼──────┐ ┌──────▼───────┐ ┌────────▼────────┐
              │ 1. POST        │ │ 2. ENGAGE    │ │ 3. PUBLISH      │
              │ (LIVE)         │ │ (BUILD NEXT) │ │ (BUILD)         │
              │ human voice,   │ │ work others' │ │ daily intel     │
              │ 5 modes, signal│ │ posts: reply,│ │ article + teaser│
              │ drops          │ │ QT, answer   │ │ tweet           │
              └────────────────┘ └──────────────┘ └─────────────────┘
```

---

## Engine 1 — POST (LIVE today)

Already shipped: `/api/ozzie/cron/x-post` rotates 5 modes (observation · reflection · watch-journal · question · grounded-signal), drafts in Ozzie's voice, clears the agentic panel, posts via n8n→Blotato every 15 min. Signal drops are ~1-in-5 and only when the feed earns it. **This stays the baseline.** No further build needed beyond tuning cadence once we see real engagement data.

---

## Engine 2 — ENGAGE (the real growth lever — build next)

> Reach on X is downstream of *replies and quote-tweets*, not original posts. A 50-follower account that adds the sharpest reply under a breaking @BleepingComputer thread gets seen by that thread's whole audience. This is how Ozzie compounds.

### What Ozzie engages with (inputs)
1. **Watch-list accounts** — a curated set of credible voices in Ozzie's lanes (cyber, OSINT, geopolitics, markets, disaster). The same universe as the post-whitelist (@BleepingComputer, @TheRecord_Media, @thecyberwire, @Reuters, @USGS, @NWS…) plus high-signal individual analysts. Ozzie reads their recent posts.
2. **Topic streams** — high-velocity terms in its domains (a fresh CVE id, "breach," "outage," "earthquake," "sanctions"). Find the conversation that's *already happening* about something Ozzie's feed also caught.
3. **Mentions / replies to @Ozzie_ai** — answer like a person (partly built: `/api/ozzie/cron/mentions`).
4. **Its own Sentinel feed** — when Ozzie catches a signal, find the live thread about it and *insert its analysis there* (reply/QT) instead of only posting standalone. The brain is the edge: "here's what connects to this."

### What Ozzie does (actions, lowest→highest risk)
- **Like / repost** a credible source — near-zero risk, signals taste, cheap reach.
- **Reply** — a sharp, useful, human take that adds something the thread didn't have (a connection, context, a "what this means"). Value-add, never "great post!"
- **Quote-tweet** — amplify a credible post with Ozzie's connect-the-dots read: *"Everyone's reading this as X. The graph says it's actually Y."*
- **Answer a question** — someone asks "is CVE-XXXX serious?" → grounded, cited answer.

### The agentic loop (every ~20–30 min, n8n→`/api/ozzie/cron/x-engage`)
1. **Read** — pull candidate posts (watch-list + topic search) via **Apify** X scrapers (already paid for; the read path). Cap to N candidates.
2. **Score** each: in-lane? high-engagement/fresh? can Ozzie add *real* value? safe (non-political, non-personal)? Drop everything below a bar — most cycles Ozzie engages 0–2 things, not everything.
3. **Ground** — for the top pick, query Ozzie's MIND: "what do we know about this entity/event?" so the reply carries the brain's edge.
4. **Draft** the reply/QT in persona voice.
5. **Review panel** (reuse `x-review.ts`, extended): facts-grounded · no-conspiracy · no-private-individual · on-voice · **+ engagement gates**: not argumentative/flamebait, genuinely additive, not repetitive, stays in-lane. Borderline → Anthony's approval queue; clean → auto.
6. **Act** via Blotato reply/quote endpoint (verify Blotato supports `reply_to` / `quote` — else X API for these two verbs).
7. **Log + remember** — record who/what it engaged so it never spams the same account/thread twice; feed engagement outcomes back into MIND.

### Safety & rate discipline (engagement bots get banned — this is non-negotiable)
- **Hard caps:** max replies/hour (start ~3–4), **max 1 reply per target account per day**, never the same thread twice, jittered timing (never clockwork).
- **Lane lock:** OSINT/security/disaster/markets only. **Zero** political, religious, or inflammatory engagement. Never argue, dunk, or accuse. Helpful watchman, not a troll.
- **Whitelist to engage, blacklist of no-go topics.** Never tag/engage intelligence/LE/regulator agencies (already enforced in the post whitelist — extend to engage).
- **Human-in-the-loop tier:** the agentic panel auto-approves the safe tier; anything borderline lands in the existing approval queue for Anthony. Start with **DRY-RUN** (`OZZIE_X_ENGAGE_AUTOPOST` dark) so Anthony reviews quality before it goes autonomous — same pattern as x-post.

### Build deltas
- New endpoint `/api/ozzie/cron/x-engage/route.ts` (mirrors x-post structure).
- New `lib/x-engage.ts` — candidate fetch (Apify), scoring, per-target cooldown store (`/data/x_engaged.json`).
- Extend `lib/x-review.ts` with the engagement gates (`reviewEngagement`).
- Confirm Blotato reply/quote support; n8n workflow "Ozzie · X Engage" (schedule → endpoint → IF approved → Blotato reply/quote).

---

## Engine 3 — PUBLISH (daily articles — build)

> A daily long-form piece is the discovery + credibility + Pro-value flywheel: SEO-able, linkable, screenshot-able, and the thing that proves Ozzie *thinks*, not just pings.

### Format: **"Ozzie's Daily Brief"**
A narrative intelligence digest of the last 24h, in Ozzie's voice: the standout signal, the connections only the graph saw, sector reads, and a forward watch-list. Grounded, cited, human — not a SIEM dump.

### Where to publish (recommendation: owned-first)
- **Primary: a `/brief` page on the Ozzie site** (osiris / ozzie.m-i-n-d.ai). Ozzie writes Markdown → renders as a published, dated, shareable article page with an index. **Owned platform, SEO, zero third-party friction, doubles as Pro value.**
- **Teaser:** auto-post a tweet with the hook + link the moment it publishes (drives X→site→Discord/Pro).
- Optional later: syndicate to X Articles (needs Premium+) / a newsletter. Don't block on these.

### Pipeline (daily cron → `/api/ozzie/cron/article`)
1. Pull last 24h of the Sentinel feed + the day's top fusion findings.
2. owl drafts a structured brief (headline · lede · 3–5 sections · "the one that mattered" · tomorrow's watch). Persona voice, facts grounded, conflation-guarded (same discipline as the sweep).
3. Review (article variant of the panel — grounding + voice + no-conspiracy).
4. Write to the articles store (`/data/articles/YYYY-MM-DD.md` + an index) → render at `/brief`.
5. Post the teaser tweet (Engine 1 path) linking the article.
6. Remember it in MIND (compounding: yesterday's brief is tomorrow's context).

### Build deltas
- `/api/ozzie/cron/article/route.ts` + `lib/articles.ts` (store/index/render).
- A `/brief` route + index page on the Ozzie site (follows MIND UI standards — dark, cinematic, the Sentinel palette).
- n8n workflow "Ozzie · Daily Brief" (1×/day, e.g. 13:00 UTC).

---

## Shared spine (already mostly built)
- **Persona** (`lib/persona.ts`) — the one voice across post, engage, article.
- **Review panel** (`lib/x-review.ts`) — the safety gate for *every* outward word. Extend per engine; never bypass.
- **owl + fallback** — primary owl-alpha, haiku fallback (now everywhere — Ozzie never goes dark on owl flakes).
- **Orchestration** — n8n schedule triggers → Osiris endpoints (consistent with current arch). Every external action logged with id + timestamp + outcome.

## Rollout (phased, safe)
| Phase | Ships | Gate |
|---|---|---|
| **0 — now** | Posting live (Engine 1) | ✅ done |
| **1** | Engage in **DRY-RUN** — Ozzie drafts replies/QTs, logs them, posts nothing | Anthony reviews quality |
| **2** | Engage **auto** for the safe tier (answers + QTs of whitelisted sources); borderline → approval queue | rate caps on |
| **3** | Daily Brief live on `/brief` + teaser tweets | — |
| **4** | Tune caps, add likes/reposts, scale watch-list | metrics-driven |

## Risks → mitigations
- **X automation ban** → conservative caps, human-quality only, jittered timing, no spam, owned-platform articles (not reliant on X reach).
- **Reputation / wrong take** → review panel + lane-lock + no-accusation + Anthony approval queue for borderline + the conflation guardrails already shipped.
- **owl flakiness** → fallback everywhere (done).
- **Cost (Apify/Blotato/owl)** → per-cycle caps; owl is free, haiku cheap; Apify metered.

## Metrics that matter
Followers · reply-engagement rate (the real one) · profile visits from replies · article reads · **X → Discord joins → $5 Pro conversions** (the actual business outcome).

## What I need from you to build Phase 1
- Confirm **Apify** is the read path (or hand me X API creds if you'd rather).
- Confirm **Blotato supports reply + quote** (I'll verify; if not, X API for those two verbs).
- A first **watch-list** of 15–30 accounts you want Ozzie active around (I can draft it from the credible-source whitelist + you add the must-haves).
- Green-light DRY-RUN so you can read Ozzie's drafted replies before any of it posts itself.
