#!/usr/bin/env node
/**
 * One-time setup script for ZerionBot.
 *
 * Run this ONCE before starting the bot:
 *   npm run setup
 *
 * This script:
 *   1. Checks zerion CLI is installed
 *   2. Guides you through wallet creation / import
 *   3. Creates an agent token for the bot wallet
 *   4. Creates the base policies
 *   5. Prints the config you need to put in .env
 */

import "dotenv/config";
import { exec as execCb } from "child_process";
import { promisify } from "util";
import readline from "readline";

const exec = promisify(execCb);

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q: string): Promise<string> =>
  new Promise((res) => rl.question(q, res));

async function run(cmd: string): Promise<string> {
  const { stdout } = await exec(cmd, {
    env: { ...process.env },
    timeout: 30_000,
  });
  return stdout.trim();
}

async function main() {
  console.log("\n🚀 ZerionBot — One-Time Setup\n");
  console.log("This script will set up your bot wallet and agent token.\n");

  // ── 1. Check zerion CLI ─────────────────────────────────────────────────
  try {
    const ver = await run("npx zerion --version");
    console.log(`✅ Zerion CLI found: ${ver}`);
  } catch {
    console.error("❌ Zerion CLI not found. Install it first:\n   npm install -g zerion-cli\n");
    process.exit(1);
  }

  // ── 2. Check API key ────────────────────────────────────────────────────
  if (!process.env.ZERION_API_KEY) {
    console.log("\n⚠️  ZERION_API_KEY is not set in .env");
    console.log("   Get a free key at: https://dashboard.zerion.io");
    const key = await ask("   Paste your API key (zk_...): ");
    process.env.ZERION_API_KEY = key.trim();
    console.log("   (Add this to your .env file)\n");
  } else {
    console.log("✅ ZERION_API_KEY found");
  }

  // ── 3. Wallet setup ─────────────────────────────────────────────────────
  const walletName = process.env.ZERION_WALLET_NAME ?? "zerion-bot";
  console.log(`\n📋 Bot wallet name: "${walletName}"`);
  console.log("   (Change with ZERION_WALLET_NAME in .env)\n");

  const action = await ask("Do you want to (1) create a new wallet or (2) import existing? [1/2]: ");

  if (action.trim() === "2") {
    console.log("\n🔑 Import Solana wallet:");
    console.log("   Run this command manually in a separate terminal:");
    console.log(`   npx zerion wallet import --name ${walletName} --sol-key`);
    console.log("   (Enter your Solana private key and a passphrase when prompted)");
    await ask("\nPress Enter when done...");
  } else {
    console.log("\n🔑 Create new wallet:");
    console.log("   Run this command manually in a separate terminal:");
    console.log(`   npx zerion wallet create --name ${walletName}`);
    console.log("   (Choose a secure passphrase — you'll need it to export the key)");
    await ask("\nPress Enter when done...");
  }

  // ── 4. Create agent token ───────────────────────────────────────────────
  console.log("\n🤖 Creating agent token for automated trading...");
  const tokenName = `${walletName}-agent`;
  try {
    await run(`npx zerion agent create-token --name ${tokenName} --wallet ${walletName} --json`);
    console.log(`✅ Agent token "${tokenName}" created`);
  } catch (err) {
    console.error("❌ Failed to create agent token:", err);
    console.log("   Run manually: zerion agent create-token --name " + tokenName + " --wallet " + walletName);
  }

  // ── 5. Create default policies ──────────────────────────────────────────
  console.log("\n🛡 Creating Zerion policies...");

  const policies = [
    { name: "bot-dca-default", args: "--chains solana --expires 30d --deny-transfers" },
    { name: "bot-rebalance-default", args: "--chains solana --expires 7d --deny-transfers --deny-approvals" },
    { name: "bot-consensus-default", args: "--chains solana --expires 90d --deny-transfers" },
  ];

  for (const p of policies) {
    try {
      await run(`npx zerion agent create-policy --name ${p.name} ${p.args} --json`);
      console.log(`  ✅ Policy "${p.name}" created`);
    } catch {
      console.log(`  ⚠️  Policy "${p.name}" may already exist — skipping`);
    }
  }

  // ── 6. Get Solana address ───────────────────────────────────────────────
  console.log("\n🔍 Fetching wallet address...");
  try {
    const walletsRaw = await run("npx zerion wallet list --json");
    const wallets = JSON.parse(walletsRaw) as Array<Record<string, unknown>>;
    const wallet = wallets.find((w) => w.name === walletName);
    const solana = wallet?.solanaAddress ?? wallet?.solana_address ?? "";
    if (solana) {
      console.log(`\n✅ Solana address: ${solana}`);
      console.log(`   Fund this address with SOL + USDC before running DCA jobs.\n`);
    }
  } catch {
    console.log("   Could not fetch address automatically. Run: zerion wallet fund --wallet " + walletName);
  }

  // ── 7. Summary ──────────────────────────────────────────────────────────
  console.log("\n────────────────────────────────────────────────────");
  console.log("✅ Setup complete! Add these to your .env file:\n");
  console.log(`ZERION_WALLET_NAME=${walletName}`);
  if (process.env.ZERION_API_KEY) {
    console.log(`ZERION_API_KEY=${process.env.ZERION_API_KEY}`);
  }
  console.log("\nThen start the bot with: npm run dev");
  console.log("────────────────────────────────────────────────────\n");

  rl.close();
}

main().catch((err) => {
  console.error(err);
  rl.close();
  process.exit(1);
});
