import { exec as execCb } from "child_process";
import { promisify } from "util";

const exec = promisify(execCb);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SwapResult {
  txHash: string;
  fromToken: string;
  toToken: string;
  fromAmount: string;
  toAmount: string;
  chain: string;
}

export interface PortfolioPosition {
  symbol: string;
  name: string;
  valueUsd: number;
  amount: string;
  percentOfPortfolio: number;
  priceUsd: number;
}

export interface PortfolioResult {
  totalUsd: number;
  positions: PortfolioPosition[];
  chain?: string;
}

export interface WalletInfo {
  name: string;
  solanaAddress?: string;
  evmAddress?: string;
}

export interface PolicyOpts {
  name: string;
  chains?: string;
  expires?: string;
  denyTransfers?: boolean;
  denyApprovals?: boolean;
  allowlist?: string;
}

// ─── Base executor ────────────────────────────────────────────────────────────

/**
 * Run a zerion-cli command and return parsed JSON output.
 * The CLI always outputs JSON by default; we pass `--json` as an extra safety net.
 * Structured errors are written to stderr; we extract them when present.
 */
async function runCli(args: string[]): Promise<unknown> {
  // Build env — zerion-cli reads ZERION_API_KEY directly from the environment
  const env = {
    ...process.env,
    ZERION_API_KEY: process.env.ZERION_API_KEY ?? "",
  };

  // Resolve the zerion binary:
  // On Linux/WSL: node_modules/.bin/zerion (symlink, executable)
  // Fallback: npx zerion (works anywhere but slower due to npx overhead)
  const bin = "node_modules/.bin/zerion";
  // Build the command — no quotes around bin on Linux (would break the symlink path)
  const cmd = `${bin} ${args.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")} --json`;

  try {
    const { stdout, stderr } = await exec(cmd, {
      env,
      timeout: 90_000,
      cwd: process.cwd(),
    });

    // Zerion CLI sometimes writes warnings to stderr — try to surface real errors
    if (stderr) {
      try {
        const parsed = JSON.parse(stderr);
        if (parsed?.error?.message) {
          throw new Error(`Zerion CLI: ${parsed.error.message}`);
        }
        if (parsed?.code) {
          throw new Error(`Zerion CLI [${parsed.code}]: ${parsed.message ?? stderr}`);
        }
      } catch (jsonErr) {
        if (jsonErr instanceof Error && jsonErr.message.startsWith("Zerion CLI")) throw jsonErr;
        // Non-JSON stderr — usually debug noise; ignore
      }
    }

    if (!stdout.trim()) {
      throw new Error("zerion CLI returned empty output");
    }

    return JSON.parse(stdout);
  } catch (err: any) {
    // If we re-threw a structured error above, propagate it directly
    if (err.message?.startsWith("Zerion CLI")) throw err;

    let msg = err.message || String(err);

    // Try to extract a readable error from stdout/stderr (skip Node.js warnings)
    for (const out of [err.stdout, err.stderr]) {
      if (!out) continue;
      // Find first `{` to skip any warning lines before JSON
      const startIdx = out.indexOf("{");
      if (startIdx >= 0) {
        try {
          const json = JSON.parse(out.substring(startIdx));
          if (json?.error?.message) { msg = json.error.message; break; }
          if (json?.message)        { msg = json.message;        break; }
        } catch { /* not JSON */ }
      }
    }

    const shortArgs = args.slice(0, 4).join(" ");
    throw new Error(`zerionCli failed (${shortArgs}…): ${msg}`);
  }
}

// ─── Wallet Analysis via REST API ─────────────────────────────────────────────
//
// The Zerion CLI's `portfolio`/`positions` commands accept a raw Solana address
// (base58 pubkey). We call the Zerion REST API directly here so that portfolio
// data never depends on a locally-stored wallet name — it only needs the public
// address, which the user provides at DCA-setup time.

/**
 * Fetch portfolio data for a Solana address using the Zerion REST API.
 * Falls back to CLI if no API key is configured.
 */
export async function getPortfolio(address: string): Promise<PortfolioResult> {
  const apiKey = process.env.ZERION_API_KEY;

  if (apiKey) {
    return getPortfolioViaApi(address, apiKey);
  }

  // CLI fallback: zerion portfolio <address>
  const raw = (await runCli(["portfolio", address])) as Record<string, unknown>;
  return parsePortfolioRaw(raw);
}

async function getPortfolioViaApi(address: string, apiKey: string): Promise<PortfolioResult> {
  const encoded = Buffer.from(`${apiKey}:`).toString("base64");

  // 1. Fetch positions
  const posUrl =
    `https://api.zerion.io/v1/wallets/${address}/positions/` +
    `?filter[chain_ids]=solana&currency=usd&sort=-value`;

  const posRes = await fetch(posUrl, {
    headers: { Authorization: `Basic ${encoded}`, "Content-Type": "application/json" },
  });

  if (!posRes.ok) {
    throw new Error(`Zerion API positions error ${posRes.status}: ${await posRes.text()}`);
  }

  const posJson = (await posRes.json()) as { data?: unknown[] };
  const positions = parseApiPositions(posJson.data ?? []);

  // 2. Fetch portfolio totals
  const portUrl = `https://api.zerion.io/v1/wallets/${address}/portfolio/?currency=usd`;
  const portRes = await fetch(portUrl, {
    headers: { Authorization: `Basic ${encoded}` },
  });

  let totalUsd = 0;
  if (portRes.ok) {
    const portJson = (await portRes.json()) as Record<string, any>;
    totalUsd =
      Number(portJson?.data?.attributes?.total?.positions ?? 0) ||
      Number(portJson?.data?.attributes?.positions_distribution_data?.total ?? 0) ||
      positions.reduce((s, p) => s + p.valueUsd, 0);
  } else {
    totalUsd = positions.reduce((s, p) => s + p.valueUsd, 0);
  }

  // Compute percentage allocations
  positions.forEach((p) => {
    p.percentOfPortfolio = totalUsd > 0 ? (p.valueUsd / totalUsd) * 100 : 0;
  });

  return { totalUsd, positions };
}

function parseApiPositions(data: unknown[]): PortfolioPosition[] {
  const posMap = new Map<string, PortfolioPosition>();

  for (const item of data) {
    const pos = item as Record<string, any>;
    const attr = pos.attributes as Record<string, any>;
    if (!attr) continue;

    const symbol = String(attr.fungible_info?.symbol ?? "?").toUpperCase();
    const valueUsd = Number(attr.value ?? 0);
    const qty = Number(attr.quantity?.float ?? 0);
    const price = Number(attr.price ?? 0);
    const name = String(attr.fungible_info?.name ?? symbol);

    if (posMap.has(symbol)) {
      const existing = posMap.get(symbol)!;
      existing.valueUsd += valueUsd;
      existing.amount = (Number(existing.amount) + qty).toString();
    } else {
      posMap.set(symbol, {
        symbol,
        name,
        valueUsd,
        amount: qty.toString(),
        percentOfPortfolio: 0,
        priceUsd: price,
      });
    }
  }

  return Array.from(posMap.values());
}

function parsePortfolioRaw(raw: Record<string, unknown>): PortfolioResult {
  const positionsRaw: unknown[] = Array.isArray(raw.positions)
    ? (raw.positions as unknown[])
    : Array.isArray(raw.data)
    ? (raw.data as unknown[])
    : [];

  const posMap = new Map<string, PortfolioPosition>();
  let computedTotal = 0;

  for (const p of positionsRaw) {
    const pos = p as Record<string, any>;
    const attr = (pos.attributes ?? pos) as Record<string, any>;
    const valueUsd = Number(attr.value ?? attr.value_usd ?? 0);
    computedTotal += valueUsd;
    const symbol = String(attr.symbol ?? attr.fungible_info?.symbol ?? "?").toUpperCase();

    if (posMap.has(symbol)) {
      const existing = posMap.get(symbol)!;
      existing.valueUsd += valueUsd;
      existing.amount = (
        Number(existing.amount) + Number(attr.quantity?.float ?? attr.amount ?? 0)
      ).toString();
    } else {
      posMap.set(symbol, {
        symbol,
        name: String(attr.name ?? attr.fungible_info?.name ?? symbol),
        valueUsd,
        amount: String(attr.quantity?.float ?? attr.amount ?? "0"),
        percentOfPortfolio: 0,
        priceUsd: Number(attr.price ?? 0),
      });
    }
  }

  const positions = Array.from(posMap.values());
  const totalUsd = Number(raw.total_value ?? raw.totalUsd ?? computedTotal);
  positions.forEach((p) => {
    p.percentOfPortfolio = totalUsd > 0 ? (p.valueUsd / totalUsd) * 100 : 0;
  });

  return { totalUsd, positions };
}

// ─── Trading ──────────────────────────────────────────────────────────────────

/**
 * Execute a Solana swap via Zerion CLI.
 *
 * Correct CLI syntax (from official docs):
 *   zerion swap <from> <to> <amount> --chain solana --wallet <walletName>
 *
 * The CLI infers the signing address from the local wallet store (--wallet flag).
 * No --to-address is needed.
 */
export async function swap(
  amount: string,
  fromToken: string,
  toToken: string,
  walletName: string
): Promise<SwapResult> {
  const raw = (await runCli([
    "swap",
    "solana",
    amount,
    fromToken,
    toToken,
    "--wallet", walletName,
  ])) as any;

  return {
    txHash: String(raw?.tx?.hash ?? raw?.hash ?? raw?.transaction_hash ?? ""),
    fromToken,
    toToken,
    fromAmount: String(raw?.swap?.input ?? raw?.fromAmount ?? amount),
    toAmount: String(raw?.swap?.output ?? raw?.toAmount ?? ""),
    chain: "solana",
  };
}

// ─── Wallet Management ────────────────────────────────────────────────────────

/**
 * List all wallets stored by the zerion CLI.
 * The CLI returns a JSON array of wallet objects.
 */
export async function listWallets(): Promise<WalletInfo[]> {
  const raw = (await runCli(["wallet", "list"])) as any;

  // Handle both array response and wrapped response
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.wallets)
    ? raw.wallets
    : Array.isArray(raw?.data)
    ? raw.data
    : [];

  return list.map((w) => {
    const wallet = w as Record<string, unknown>;
    return {
      name:          String(wallet.name ?? ""),
      solanaAddress: wallet.solanaAddress ?? wallet.solana_address
        ? String(wallet.solanaAddress ?? wallet.solana_address)
        : undefined,
      evmAddress:    wallet.evmAddress ?? wallet.evm_address
        ? String(wallet.evmAddress ?? wallet.evm_address)
        : undefined,
    };
  });
}

/**
 * Get the Solana address for a named wallet.
 * Throws a clear error if the wallet isn't found.
 */
export async function getSolanaAddress(walletName: string): Promise<string> {
  const wallets = await listWallets();
  const wallet = wallets.find((w) => w.name === walletName);
  if (!wallet) {
    const names = wallets.map((w) => `"${w.name}"`).join(", ");
    throw new Error(
      `Wallet "${walletName}" not found in zerion CLI. ` +
      `Available wallets: [${names || "none"}]. ` +
      `Run: npx zerion wallet create --name ${walletName}`
    );
  }
  if (!wallet.solanaAddress) {
    throw new Error(
      `Wallet "${walletName}" exists but has no Solana address. ` +
      `Import a Solana key with: npx zerion wallet import --name ${walletName} --sol-key`
    );
  }
  return wallet.solanaAddress;
}

// ─── Agent Policies ───────────────────────────────────────────────────────────

export async function createPolicy(opts: PolicyOpts): Promise<string> {
  const args = ["agent", "create-policy", "--name", opts.name];
  if (opts.chains)        args.push("--chains",       opts.chains);
  if (opts.expires)       args.push("--expires",      opts.expires);
  if (opts.denyTransfers) args.push("--deny-transfers");
  if (opts.denyApprovals) args.push("--deny-approvals");
  if (opts.allowlist)     args.push("--allowlist",    opts.allowlist);

  await runCli(args);
  return opts.name;
}

export async function createAgentToken(tokenName: string, walletName: string): Promise<void> {
  await runCli(["agent", "create-token", "--name", tokenName, "--wallet", walletName]);
}

export async function listPolicies(): Promise<unknown[]> {
  const raw = (await runCli(["agent", "list-policies"])) as any;
  return Array.isArray(raw) ? raw : (raw?.data ?? []);
}

// ─── Token Discovery ──────────────────────────────────────────────────────────

/**
 * List swappable tokens on Solana.
 * CLI: zerion swap tokens [chain]
 */
export async function listSwapTokens(): Promise<string[]> {
  const raw = (await runCli(["swap", "tokens", "solana"])) as any;

  const list: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.tokens)
    ? raw.tokens
    : Array.isArray(raw?.data)
    ? raw.data
    : [];

  return list
    .map((t) => {
      const token = t as Record<string, unknown>;
      return String(token.symbol ?? token.Symbol ?? "");
    })
    .filter(Boolean);
}
