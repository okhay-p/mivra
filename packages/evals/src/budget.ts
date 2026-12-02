import type { TrialUsage } from "./types.js";

/**
 * The `--max-budget-usd` cap, shared by tutor trials and judge calls. Spending is checked before each paid call, and a
 * call whose cost is unknown stops everything after it, since the spend can no longer be counted (never as zero).
 */
export class Budget {
  spent = 0;
  stopReason: string | undefined;

  constructor(readonly maxUsd: number | null) {}

  /** Why no more paid calls may start, or undefined while they may. */
  check(): string | undefined {
    if (this.maxUsd !== null && !this.stopReason && this.spent >= this.maxUsd) this.stopReason = `Budget of $${this.maxUsd.toFixed(2)} spent`;
    return this.stopReason;
  }

  /** Counts a call's spend; `who` names it when its cost was unknown. */
  charge(usage: TrialUsage, who: string) {
    this.spent += usage.costUsd;
    if (this.maxUsd !== null && usage.unknownCostCalls > 0 && !this.stopReason) {
      this.stopReason = `${who} made ${usage.unknownCostCalls} call(s) with no known cost, so the $${this.maxUsd.toFixed(2)} budget can't be enforced (price it with --price)`;
    }
  }
}
