import * as zerionCli from "../agents/zerionCli";

/**
 * Create a Solana-locked DCA policy.
 * Denies raw transfers — swap-only agent.
 */
export async function createDcaPolicy(userId: number, tokenOut: string): Promise<string> {
  const name = `dca-${userId}-${tokenOut.toLowerCase()}`;
  await zerionCli.createPolicy({
    name,
    chains: "solana",
    expires: "30d",
    denyTransfers: true,
  });
  return name;
}

/**
 * Create a Solana-locked rebalance policy.
 * Denies both raw transfers and approvals — pure swap agent.
 */
export async function createRebalancePolicy(userId: number): Promise<string> {
  const name = `rebalance-${userId}`;
  await zerionCli.createPolicy({
    name,
    chains: "solana",
    expires: "7d",
    denyTransfers: true,
    denyApprovals: true,
  });
  return name;
}

/**
 * Create a Solana-locked group consensus policy.
 * 90-day expiry, deny raw transfers.
 */
export async function createConsensusPolicy(groupId: number): Promise<string> {
  const name = `consensus-${Math.abs(groupId)}`;
  await zerionCli.createPolicy({
    name,
    chains: "solana",
    expires: "90d",
    denyTransfers: true,
  });
  return name;
}
