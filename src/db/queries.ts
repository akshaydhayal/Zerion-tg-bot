import { User, DcaJobModel, SpendLog, WatchdogJobModel, ConsensusGroupModel, ProposalModel } from "./schema";
import { v4 as uuidv4 } from "uuid";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface IUser {
  telegram_id: number;
  username: string | null;
  first_name: string | null;
  wallet_name: string | null;
  solana_address: string | null;
  created_at: Date;
}

export interface IDcaJob {
  id: string;
  user_id: number;
  token_in: string;
  token_out: string;
  amount_usd: number;
  cron_expr: string;
  spend_limit_daily: number;
  policy_name: string;
  active: boolean;
  next_run: Date | null;
  created_at: Date;
}

export interface IWatchdogJob {
  id: string;
  user_id: number;
  solana_address: string;
  target_allocations: string; // JSON
  drift_threshold_pct: number;
  policy_name: string;
  active: boolean;
  last_checked: Date | null;
  created_at: Date;
}

export interface IConsensusGroup {
  group_chat_id: number;
  group_title: string | null;
  wallet_name: string;
  solana_address: string | null;
  policy_name: string;
  required_approvals: number;
  member_ids: number[];
  created_at: Date;
}

export interface IProposal {
  id: string;
  group_id: number;
  proposed_by: number;
  token_in: string;
  token_out: string;
  amount: string;
  votes_for: number[];
  votes_against: number[];
  status: "voting" | "approved" | "rejected" | "expired" | "executed";
  tg_message_id: number | null;
  expires_at: Date;
  executed_at: Date | null;
  tx_hash: string | null;
  created_at: Date;
}

// ─── Users ───────────────────────────────────────────────────────────────────

export const UserQueries = {
  async upsert(user: { telegram_id: number; username?: string; first_name?: string }) {
    await User.findOneAndUpdate(
      { telegram_id: user.telegram_id },
      { $set: user },
      { upsert: true, new: true }
    );
  },

  async findById(telegram_id: number): Promise<IUser | null> {
    return User.findOne({ telegram_id }).lean() as unknown as IUser | null;
  },

  async setWallet(telegram_id: number, wallet_name: string, solana_address: string) {
    await User.updateOne(
      { telegram_id },
      { $set: { wallet_name, solana_address } }
    );
  },
};

// ─── DCA Jobs ────────────────────────────────────────────────────────────────

export const DcaQueries = {
  async create(job: Omit<IDcaJob, "id" | "active" | "created_at" | "next_run">): Promise<IDcaJob> {
    const id = uuidv4();
    const newJob = await DcaJobModel.create({ id, ...job });
    return newJob.toObject() as unknown as IDcaJob;
  },

  async findById(id: string): Promise<IDcaJob | null> {
    return DcaJobModel.findOne({ id }).lean() as unknown as IDcaJob | null;
  },

  async findActiveByUser(user_id: number): Promise<IDcaJob[]> {
    return DcaJobModel.find({ user_id, active: true }).lean() as unknown as IDcaJob[];
  },

  async findAllActive(): Promise<IDcaJob[]> {
    return DcaJobModel.find({ active: true }).lean() as unknown as IDcaJob[];
  },

  async setActive(id: string, active: boolean) {
    await DcaJobModel.updateOne({ id }, { $set: { active } });
  },

  async updateNextRun(id: string, next_run: number) {
    await DcaJobModel.updateOne({ id }, { $set: { next_run: new Date(next_run * 1000) } });
  },
};

// ─── Spend Tracking ──────────────────────────────────────────────────────────

export const SpendQueries = {
  async record(user_id: number, job_id: string, amount_usd: number, tx_hash: string) {
    await SpendLog.create({ user_id, job_id, amount_usd, tx_hash });
  },

  async getDailyTotal(job_id: string): Promise<number> {
    const since = new Date(Date.now() - 86400000); // last 24h
    const result = await SpendLog.aggregate([
      { $match: { job_id, executed_at: { $gte: since } } },
      { $group: { _id: null, total: { $sum: "$amount_usd" } } }
    ]);
    return result.length > 0 ? result[0].total : 0;
  },
};

// ─── Watchdog Jobs ───────────────────────────────────────────────────────────

export const WatchdogQueries = {
  async create(job: Omit<IWatchdogJob, "id" | "active" | "created_at" | "last_checked">): Promise<IWatchdogJob> {
    const id = uuidv4();
    const newJob = await WatchdogJobModel.create({ id, ...job });
    return newJob.toObject() as unknown as IWatchdogJob;
  },

  async findById(id: string): Promise<IWatchdogJob | null> {
    return WatchdogJobModel.findOne({ id }).lean() as unknown as IWatchdogJob | null;
  },

  async findActiveByUser(user_id: number): Promise<IWatchdogJob[]> {
    return WatchdogJobModel.find({ user_id, active: true }).lean() as unknown as IWatchdogJob[];
  },

  async findAllActive(): Promise<IWatchdogJob[]> {
    return WatchdogJobModel.find({ active: true }).lean() as unknown as IWatchdogJob[];
  },

  async setActive(id: string, active: boolean) {
    await WatchdogJobModel.updateOne(
      { id },
      { $set: { active, last_checked: new Date() } }
    );
  },

  async updateLastChecked(id: string) {
    await WatchdogJobModel.updateOne({ id }, { $set: { last_checked: new Date() } });
  },
};

// ─── Consensus Groups ────────────────────────────────────────────────────────

export const GroupQueries = {
  async create(group: Omit<IConsensusGroup, "created_at">): Promise<IConsensusGroup> {
    const newGroup = await ConsensusGroupModel.findOneAndUpdate(
      { group_chat_id: group.group_chat_id },
      { $set: group },
      { upsert: true, new: true }
    );
    return newGroup.toObject() as unknown as IConsensusGroup;
  },

  async findById(group_chat_id: number): Promise<IConsensusGroup | null> {
    return ConsensusGroupModel.findOne({ group_chat_id }).lean() as unknown as IConsensusGroup | null;
  },

  async addMember(group_chat_id: number, user_id: number) {
    await ConsensusGroupModel.updateOne(
      { group_chat_id },
      { $addToSet: { member_ids: user_id } }
    );
  },
};

// ─── Proposals ───────────────────────────────────────────────────────────────

export const ProposalQueries = {
  async create(p: { group_id: number; proposed_by: number; token_in: string; token_out: string; amount: string }): Promise<IProposal> {
    const id = uuidv4();
    const expires_at = new Date(Date.now() + 86400000); // 24h window
    const newProp = await ProposalModel.create({ id, ...p, expires_at });
    return newProp.toObject() as unknown as IProposal;
  },

  async findById(id: string): Promise<IProposal | null> {
    return ProposalModel.findOne({ id }).lean() as unknown as IProposal | null;
  },

  async findActiveByGroup(group_id: number): Promise<IProposal[]> {
    return ProposalModel.find({ group_id, status: 'voting' }).sort({ created_at: -1 }).lean() as unknown as IProposal[];
  },

  async findAllVoting(): Promise<IProposal[]> {
    return ProposalModel.find({ status: 'voting' }).lean() as unknown as IProposal[];
  },

  async vote(id: string, user_id: number, vote: "for" | "against") {
    // Remove from both before adding to avoid duplicates in either array
    await ProposalModel.updateOne(
      { id },
      { $pull: { votes_for: user_id, votes_against: user_id } }
    );
    if (vote === "for") {
      await ProposalModel.updateOne({ id }, { $addToSet: { votes_for: user_id } });
    } else {
      await ProposalModel.updateOne({ id }, { $addToSet: { votes_against: user_id } });
    }
  },

  async setMessageId(id: string, message_id: number) {
    await ProposalModel.updateOne({ id }, { $set: { tg_message_id: message_id } });
  },

  async setStatus(id: string, status: IProposal["status"], tx_hash?: string) {
    await ProposalModel.updateOne(
      { id },
      { $set: { status, executed_at: new Date(), tx_hash: tx_hash ?? null } }
    );
  },

  async expireOld() {
    await ProposalModel.updateMany(
      { status: 'voting', expires_at: { $lt: new Date() } },
      { $set: { status: 'expired' } }
    );
  },
};
