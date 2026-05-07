import mongoose from "mongoose";

const MONGODB_URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/zerionbot";

export async function initDb(): Promise<void> {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log(`✅ Connected to MongoDB at ${MONGODB_URI}`);
  } catch (error) {
    console.error("❌ MongoDB connection error:", error);
    process.exit(1);
  }
}

// User schema
export const userSchema = new mongoose.Schema({
  telegram_id: { type: Number, required: true, unique: true },
  username: String,
  first_name: String,
  wallet_name: String,
  solana_address: String,
  agent_token_name: String,
  created_at: { type: Date, default: Date.now }
});
export const User = mongoose.model("User", userSchema);

// DCA jobs schema
export const dcaJobSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  user_id: { type: Number, required: true },
  token_in: { type: String, required: true },
  token_out: { type: String, required: true },
  amount_usd: { type: Number, required: true },
  chain: { type: String, default: 'solana' },
  cron_expr: { type: String, required: true },
  policy_name: { type: String, required: true },
  spend_limit_daily: { type: Number, required: true },
  spend_used_today: { type: Number, default: 0 },
  last_reset_date: Date,
  next_run: Date,
  active: { type: Boolean, default: true },
  created_at: { type: Date, default: Date.now }
});
export const DcaJobModel = mongoose.model("DcaJob", dcaJobSchema);

// Spend tracking schema
export const spendLogSchema = new mongoose.Schema({
  user_id: { type: Number, required: true },
  job_id: { type: String, required: true },
  amount_usd: { type: Number, required: true },
  tx_hash: String,
  chain: String,
  executed_at: { type: Date, default: Date.now }
});
export const SpendLog = mongoose.model("SpendLog", spendLogSchema);

// Watchdog jobs schema
export const watchdogJobSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  user_id: { type: Number, required: true },
  solana_address: { type: String, required: true },
  target_allocations: { type: String, required: true }, // JSON
  drift_threshold_pct: { type: Number, required: true },
  policy_name: { type: String, required: true },
  active: { type: Boolean, default: true },
  last_checked: Date,
  created_at: { type: Date, default: Date.now }
});
export const WatchdogJobModel = mongoose.model("WatchdogJob", watchdogJobSchema);

// Consensus groups schema
export const consensusGroupSchema = new mongoose.Schema({
  group_chat_id: { type: Number, required: true, unique: true },
  group_title: String,
  wallet_name: { type: String, required: true },
  solana_address: String,
  agent_token_name: String,
  policy_name: { type: String, required: true },
  required_approvals: { type: Number, default: 2 },
  member_ids: { type: [Number], default: [] },
  created_at: { type: Date, default: Date.now }
});
export const ConsensusGroupModel = mongoose.model("ConsensusGroup", consensusGroupSchema);

// Trade proposals schema
export const proposalSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  group_id: { type: Number, required: true },
  proposed_by: { type: Number, required: true },
  token_in: { type: String, required: true },
  token_out: { type: String, required: true },
  amount: { type: String, required: true },
  chain: { type: String, default: 'solana' },
  votes_for: { type: [Number], default: [] },
  votes_against: { type: [Number], default: [] },
  status: { type: String, default: 'voting' },
  tg_message_id: Number,
  expires_at: { type: Date, required: true },
  executed_at: Date,
  tx_hash: String,
  created_at: { type: Date, default: Date.now }
});
export const ProposalModel = mongoose.model("Proposal", proposalSchema);
