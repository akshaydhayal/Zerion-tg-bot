# ZerionBot — Refined Implementation Plan (Solana-First)

## Overview

**ZerionBot** is a Telegram bot that wraps a forked [Zerion CLI](https://github.com/zeriontech/zerion-ai) as its wallet + execution layer. All transactions execute **real onchain swaps on Solana** via Zerion API routing.

### Three Core Features
1. **DCA Engine** — Schedule recurring SOL/USDC/token buys (hourly/daily/weekly) with policy-enforced spend limits
2. **Portfolio Watchdog** — Monitor Solana wallet allocations; auto-rebalance on drift > threshold
3. **Group Consensus Trades** — Multi-member group voting; bot executes only after M-of-N approval

### Decisions Finalized
| Question | Answer |
|----------|--------|
| Zerion API key | Assume present (`ZERION_API_KEY=zk_...`); you'll paste it in `.env` |
| Telegram Bot | Instructions below — ~2 min setup |
| Chain | **Solana** (primary); all swaps via `zerion swap solana` |
| Hosting | **Railway** — free tier, persistent SQLite, dead-simple Node.js deploy |
| Group wallet | **Shared wallet** (Option A) — one Zerion wallet per group |

---

## 🤖 Telegram Bot Token Setup (Do This First)

**2 minutes, no code needed:**

1. Open Telegram, search for **`@BotFather`**
2. Send `/newbot`
3. Choose a display name: e.g. `ZerionBot`
4. Choose a username (must end in `bot`): e.g. `zerion_dca_bot`
5. BotFather replies with your token:
   ```
   8123456789:ABCDefGhIJklMnoPQRsTUVwxyz1234567890
   ```
6. Paste this in your `.env` as `TELEGRAM_BOT_TOKEN`

**For Group Consensus feature** — also run these in BotFather:
- `/setprivacy` → select your bot → **Disable** (so bot can read group messages)
- `/setjoingroups` → **Enable**

---

## Tech Stack

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Language | **TypeScript (Node 20)** | Same as Zerion CLI; full type safety |
| TG Framework | **grammY** | Modern, TypeScript-first, conversation plugin built-in |
| Scheduler | **node-cron** | Zero-infra cron scheduler |
| Persistence | **better-sqlite3** | Embedded DB, no external service needed |
| Zerion CLI | **Forked repo → `npm link`** | Subprocess via `execa`, parses JSON stdout |
| Spend Limits | **Bot-layer enforcement** | Track 24h cumulative spend in SQLite (CLI has no `--max-spend` flag natively) |
| Deployment | **Railway** | Free tier, auto-deploys from GitHub, persistent disk for SQLite |
| Process Manager | **PM2** (local dev) / Railway (prod) | Keep bot alive |

> **Important note on `--max-spend`**: The Zerion CLI does NOT have a native spend limit flag. Our spend-limit policy is enforced **in the bot middleware** — we log every swap's USD value in SQLite and block execution if the 24h rolling sum exceeds the policy limit. This is our key policy innovation in the forked CLI.

---

## Correct Zerion CLI Commands (Solana-Specific)

```bash
# Solana swap (main trading command)
zerion swap solana <amount> <from-token> <to-token>
zerion swap solana 5 USDC SOL          # Buy SOL with 5 USDC
zerion swap solana 0.1 SOL USDC        # Sell SOL for USDC

# List swappable tokens on Solana
zerion swap tokens solana

# Portfolio analysis (Solana wallet)
zerion portfolio <solana-pubkey>        # JSON output by default
zerion positions <solana-pubkey>

# Wallet operations
zerion wallet create --name dca-bot    # Creates EVM + Solana wallet pair
zerion wallet import --name dca-bot --sol-key   # Import Solana key

# Agent token (required for unattended swaps)
zerion agent create-token --name dca-agent --wallet dca-bot

# Policy (Solana-locked, no raw transfers, 30-day expiry)
zerion agent create-policy --name dca-policy \
  --chains solana \
  --expires 30d \
  --deny-transfers \
  --deny-approvals

# Analytics with x402 pay-per-call (no API key needed for read ops)
SOLANA_PRIVATE_KEY="..." zerion portfolio <addr> --x402
```

---

## Repository Structure

```
zerion-tg/
├── src/
│   ├── bot/
│   │   ├── index.ts                  # grammY bot entry; registers all handlers
│   │   ├── middleware/
│   │   │   ├── auth.ts               # Register user, check wallet linked
│   │   │   └── spendGuard.ts         # 🔑 Spend limit enforcement middleware
│   │   └── scenes/
│   │       ├── dca.ts                # DCA setup conversation wizard
│   │       ├── rebalance.ts          # Watchdog setup conversation wizard
│   │       └── consensus.ts          # Group proposal + voting UI
│   ├── agents/
│   │   ├── zerionCli.ts              # Typed subprocess wrapper for zerion CLI
│   │   ├── dcaAgent.ts               # DCA cron scheduler
│   │   ├── watchdogAgent.ts          # Portfolio polling + rebalance logic
│   │   └── consensusAgent.ts         # Proposal state machine
│   ├── policies/
│   │   ├── policyManager.ts          # Creates Zerion CLI policies per feature
│   │   └── spendTracker.ts           # SQLite-based 24h spend limit tracker
│   ├── db/
│   │   ├── schema.ts                 # SQLite schema + migrations
│   │   └── queries.ts                # Type-safe query helpers
│   └── utils/
│       ├── format.ts                 # Portfolio → Telegram-friendly formatting
│       └── notify.ts                 # Send TG messages, alerts, tx links
├── .env.example                      # Template for all env vars
├── Dockerfile                        # For Railway deployment
├── railway.toml                      # Railway config
├── package.json
└── README.md
```

---

## Proposed Changes (Phased Execution)

---

### Phase 1 — Foundation (Day 1 AM, ~3 hours)

#### Fork & Setup
```bash
# 1. Fork zeriontech/zerion-ai on GitHub → your GitHub account
# 2. Clone your fork
git clone https://github.com/YOUR_USERNAME/zerion-ai.git
cd zerion-ai
npm install
npm link       # makes `zerion` CLI available globally from local fork

# 3. In zerion-tg/ project:
cd ../zerion-tg
npm init -y
npm install grammy @grammyjs/conversations better-sqlite3 execa node-cron dotenv
npm install -D typescript @types/node tsx
```

#### [NEW] `src/agents/zerionCli.ts`
Thin async wrapper — calls `zerion` CLI subprocess, parses JSON stdout:
```ts
type SwapResult = { txHash: string; fromAmount: string; toAmount: string; chain: string };

export const zerionCli = {
  swap: async (chain: string, amount: string, from: string, to: string, wallet: string): Promise<SwapResult> => {
    // execa: zerion swap solana 5 USDC SOL --wallet dca-bot --json
    // parses stdout JSON, throws on stderr
  },
  portfolio: async (address: string): Promise<PortfolioResult> => { ... },
  positions: async (address: string): Promise<PositionResult[]> => { ... },
  createPolicy: async (name: string, opts: PolicyOpts): Promise<string> => { ... },
  createAgentToken: async (name: string, wallet: string): Promise<string> => { ... },
};
```

#### [NEW] `src/db/schema.ts`
SQLite tables:
```sql
-- User wallets
CREATE TABLE users (
  telegram_id INTEGER PRIMARY KEY,
  username TEXT,
  wallet_name TEXT,         -- Zerion CLI wallet name
  solana_address TEXT,
  agent_token_name TEXT,    -- active agent token
  created_at INTEGER
);

-- DCA jobs
CREATE TABLE dca_jobs (
  id TEXT PRIMARY KEY,
  user_id INTEGER,
  token_in TEXT,            -- e.g., "USDC"
  token_out TEXT,           -- e.g., "SOL"
  amount_usd REAL,          -- per-run spend
  chain TEXT DEFAULT 'solana',
  cron_expr TEXT,           -- e.g., "0 9 * * *" (daily 9am)
  policy_name TEXT,
  spend_limit_daily REAL,   -- 24h cap in USD
  spend_used_today REAL DEFAULT 0,
  last_reset_date TEXT,
  next_run INTEGER,
  active INTEGER DEFAULT 1,
  created_at INTEGER
);

-- Spend tracking (for policy enforcement)
CREATE TABLE spend_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  job_id TEXT,
  amount_usd REAL,
  tx_hash TEXT,
  chain TEXT,
  executed_at INTEGER
);

-- Watchdog jobs
CREATE TABLE watchdog_jobs (
  id TEXT PRIMARY KEY,
  user_id INTEGER,
  solana_address TEXT,
  target_allocations TEXT,  -- JSON: {"SOL": 50, "USDC": 30, "BONK": 20}
  drift_threshold_pct REAL, -- e.g., 5.0
  policy_name TEXT,
  active INTEGER DEFAULT 1,
  last_checked INTEGER,
  created_at INTEGER
);

-- Consensus groups
CREATE TABLE consensus_groups (
  group_chat_id INTEGER PRIMARY KEY,
  wallet_name TEXT,
  solana_address TEXT,
  agent_token_name TEXT,
  policy_name TEXT,
  required_approvals INTEGER DEFAULT 2,
  member_ids TEXT,          -- JSON array of telegram user IDs
  created_at INTEGER
);

-- Trade proposals
CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  group_id INTEGER,
  proposed_by INTEGER,
  token_in TEXT,
  token_out TEXT,
  amount TEXT,
  chain TEXT DEFAULT 'solana',
  votes_for TEXT DEFAULT '[]',    -- JSON array of user IDs
  votes_against TEXT DEFAULT '[]',
  status TEXT DEFAULT 'voting',   -- voting | approved | rejected | expired | executed
  message_id INTEGER,             -- TG message ID for editing vote counts
  expires_at INTEGER,
  executed_at INTEGER,
  tx_hash TEXT
);
```

#### [NEW] `src/bot/index.ts`
Bot commands registered:
```
/start          → Onboarding, wallet creation
/dca            → Open DCA setup wizard
/stopdca <id>   → Pause a DCA job
/status         → List all active jobs
/portfolio      → Show current Solana portfolio
/watchdog       → Open rebalance setup wizard
/stopwatchdog   → Pause watchdog
/setup_group    → (groups) Initialize consensus trading for this group
/propose        → (groups) Propose a trade
/help           → Command reference
```

---

### Phase 2 — DCA Engine (Day 1 PM → Day 2 AM, ~5 hours)

#### [NEW] `src/policies/spendTracker.ts`
```ts
// Check if a swap is within the 24h spend limit
export function canSpend(userId: number, jobId: string, amountUsd: number): boolean {
  // Query spend_log for last 24h, sum amounts, compare to job.spend_limit_daily
}

// Log a completed swap
export function recordSpend(userId: number, jobId: string, amountUsd: number, txHash: string): void { ... }
```

#### [NEW] `src/policies/policyManager.ts`
Creates Zerion CLI policies using actual available flags:
```ts
// DCA policy: Solana-locked, no transfers, 30d expiry
await createDcaPolicy(userId, tokenOut):
  zerion agent create-policy \
    --name dca-{userId}-{tokenOut} \
    --chains solana \
    --expires 30d \
    --deny-transfers     // block sends, swaps only

// Spend limit is enforced at bot layer (spendTracker.ts)
```

#### [NEW] `src/agents/dcaAgent.ts`
```ts
// On server start: restore all active DCA cron jobs from DB
// On cron trigger:
async function executeDca(job: DcaJob) {
  // 1. Check spend limit via spendTracker.canSpend()
  if (!canSpend(job.userId, job.id, job.amountUsd)) {
    await notify(job.userId, `⚠️ DCA skipped: daily limit of $${job.spendLimitDaily} reached`);
    return;
  }
  // 2. Execute: zerion swap solana {amount} {tokenIn} {tokenOut} --wallet {walletName}
  const result = await zerionCli.swap('solana', job.amountUsd.toString(), job.tokenIn, job.tokenOut, job.wallet);
  // 3. Log spend
  recordSpend(job.userId, job.id, job.amountUsd, result.txHash);
  // 4. Notify user
  await notify(job.userId, `✅ DCA executed!\n${job.amountUsd} ${job.tokenIn} → ${job.tokenOut}\nTx: ${result.txHash}`);
}
```

#### [NEW] `src/bot/scenes/dca.ts`
grammY conversation wizard:
```
Step 1: "Which token to buy?" → [SOL] [BONK] [JUP] [Custom]
Step 2: "Which token to spend?" → [USDC] [SOL] [Custom]
Step 3: "Amount per run (USD)?" → user types "5"
Step 4: "Schedule?" → [Every hour] [Daily 9am] [Weekly Mon] [Custom cron]
Step 5: "Daily spend limit (USD)?" → user types "25"
Step 6: Confirm summary → [✅ Start DCA] [❌ Cancel]
→ Creates Zerion policy → Creates agent token → Schedules cron → Confirms
```

---

### Phase 3 — Portfolio Watchdog (Day 2, ~4 hours)

#### Monitoring Logic (`src/agents/watchdogAgent.ts`)
```ts
// Polls every 15 minutes (setInterval)
async function checkWallets() {
  for (const job of getActiveWatchdogJobs()) {
    const portfolio = await zerionCli.portfolio(job.solanaAddress);
    const currentAllocations = computeAllocations(portfolio);   // {SOL: 62, USDC: 28, BONK: 10}
    const drift = computeDrift(currentAllocations, job.targetAllocations);

    if (drift.max > job.driftThresholdPct) {
      // Calculate rebalancing swaps needed
      const swaps = computeRebalanceSwaps(currentAllocations, job.targetAllocations, portfolio.totalUsd);
      // Execute each swap
      for (const swap of swaps) {
        const result = await zerionCli.swap('solana', swap.amount, swap.from, swap.to, job.walletName);
        // Notify user
      }
    }
  }
}
```

#### Wizard (`src/bot/scenes/rebalance.ts`)
```
Step 1: "Enter your Solana address to monitor"
Step 2: "Set target allocations" → Interactive: SOL 50% / USDC 30% / Other 20%
Step 3: "Rebalance when drift exceeds?" → [3%] [5%] [10%] [Custom]
Step 4: Confirm → Creates rebalance policy → Activates watchdog
```

---

### Phase 4 — Group Consensus (Day 3, ~5 hours)

#### Policy (`policyManager.ts` extension)
```ts
// Consensus policy: Solana-locked, deny-transfers, 90d expiry
zerion agent create-policy \
  --name consensus-{groupId} \
  --chains solana \
  --expires 90d \
  --deny-transfers
```

#### State Machine (`src/agents/consensusAgent.ts`)
```
PROPOSED (24h window)
  ├── member votes ✅ → add to votes_for[]
  ├── member votes ❌ → add to votes_against[]
  ├── votes_for.length >= required_approvals → APPROVED → execute swap
  ├── votes_against.length > (total - required) → REJECTED
  └── timeout → EXPIRED
```

#### Group Setup Flow (`src/bot/scenes/consensus.ts`)
```
Admin runs /setup_group in group chat:
  → Bot creates shared Solana wallet (zerion wallet create)
  → Bot asks: "How many approvals needed?" → [2 of 3] [3 of 5] [custom]
  → Group is registered in DB with wallet + policy

Member runs /propose swap 5 USDC SOL:
  → Bot posts proposal message with live tally
  → Inline buttons: [✅ Approve (0/2)] [❌ Reject]
  → As votes come in, bot edits message to update tally
  → On M-of-N: executes → posts tx link
  → On timeout: posts "Proposal expired"
```

---

## Policy Design Summary (Judging Criteria)

| Feature | Policy Name | Zerion CLI Flags | Bot-Layer Enforcement |
|---------|-------------|------------------|-----------------------|
| DCA | `dca-{user}-{token}` | `--chains solana --expires 30d --deny-transfers` | 24h spend limit via `spendTracker.ts` |
| Watchdog | `rebalance-{user}` | `--chains solana --expires 7d --deny-transfers --deny-approvals` | Drift threshold check before swap |
| Consensus | `consensus-{group}` | `--chains solana --expires 90d --deny-transfers` | M-of-N vote gate before execution |

**Key policy innovation**: The `spendTracker.ts` module implements a rolling 24h spend-limit window enforced at the bot execution layer, complementing Zerion's native chain/expiry/transfer scoping. This demonstrates defense-in-depth policy design — Zerion handles what can be done onchain, the bot handles how much.

---

## Deployment: Railway

**Why Railway**: Free tier, deploy from GitHub in 3 clicks, persistent disk for SQLite, env vars UI.

### Steps
1. Push forked project to GitHub (public repo — required by hackathon)
2. Go to [railway.app](https://railway.app) → New Project → Deploy from GitHub
3. Set environment variables in Railway UI:
   ```
   TELEGRAM_BOT_TOKEN=8123...:ABC...
   ZERION_API_KEY=zk_...
   SOLANA_PRIVATE_KEY=...   # for x402 pay-per-call analytics
   NODE_ENV=production
   ```
4. Add `railway.toml`:
   ```toml
   [build]
   builder = "nixpacks"

   [deploy]
   startCommand = "node dist/bot/index.js"
   restartPolicyType = "ON_FAILURE"
   ```
5. Railway auto-detects Node.js, installs deps, starts bot — done

### SQLite Persistence
Railway provides a `/data` volume. Point `better-sqlite3` to `/data/zerion-bot.db` in production, `./zerion-bot.db` in dev.

---

## `.env.example`

```bash
# Required
TELEGRAM_BOT_TOKEN=         # From @BotFather
ZERION_API_KEY=             # From dashboard.zerion.io (starts with zk_)

# Solana wallet (for CLI wallet operations)
# The bot manages wallets via zerion CLI; the agent token handles signing
# SOLANA_PRIVATE_KEY is only needed for x402 pay-per-call analytics
SOLANA_PRIVATE_KEY=         # base58 encoded; optional if using API key for all calls

# Optional
NODE_ENV=development
DB_PATH=./zerion-bot.db
PORT=3000
POLL_INTERVAL_MS=900000     # Watchdog poll interval (default: 15 min)
```

---

## Execution Timeline (5 days, ~4 hours/day)

| Day | Morning | Afternoon | Deliverable |
|-----|---------|-----------|-------------|
| **Day 1** | Fork CLI, scaffold project, `zerionCli.ts` wrapper, SQLite schema | Bot `/start` + wallet creation + `/portfolio` command | Bot responds, creates wallet, shows portfolio |
| **Day 2** | DCA wizard + spend guard middleware | DCA cron scheduler + real swap execution + Telegram notification | `/dca` fully working with real SOL swap |
| **Day 3** | Watchdog polling + rebalance calculation | Rebalance swap execution + drift alerts | Auto-rebalance on drift |
| **Day 4** | Group setup + proposal creation | Inline voting UI + consensus execution | Multi-member vote → real swap |
| **Day 5** | Error handling, README polish | Demo video (3–5 min) + Railway deploy | Submission-ready |

---

## Demo Video Script (Day 5)

1. Show forked CLI repo (your GitHub)
2. `/start` → wallet created
3. `/dca` wizard → set daily SOL buy → wait for trigger → show tx on Solscan
4. `/watchdog` → add allocation → manually unbalance wallet → show auto-rebalance swap
5. Group chat: `/setup_group` → `/propose swap 5 USDC SOL` → 2 members vote ✅ → tx fires
6. Show policy list (`zerion agent list-policies`) and spend log from bot `/status`

---

## Open Questions (Resolved)

> [!NOTE]
> All open questions from v1 of this plan are now resolved. No blocking decisions remain — ready to start execution immediately upon your approval.
