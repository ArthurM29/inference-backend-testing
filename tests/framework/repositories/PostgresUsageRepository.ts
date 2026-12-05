import { waitUntilFound } from '../helpers/clock.js';
import { sharedDb, type DbHelper } from '../helpers/DbHelper.js';

// The usage records billing-service writes to Postgres: one per billed question.
export interface UsageRecordRow {
  event_id: string;
  request_id: string;
  org_id: string;
  credential_type: string;
  credential_id: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_micro_usd: number;
  stream: boolean;
  created_at: Date;
}

// One organization's total for one model on one UTC day, kept up to date by billing-service (R5.4).
export interface DailyUsageRow {
  request_count: number;
  total_tokens: number;
  cost_micro_usd: number;
}

export class PostgresUsageRepository {
  constructor(private readonly db: DbHelper = sharedDb()) {}

  // The usage records saved for one event: normally one, never more (event_id is unique).
  async findUsageRecordsByEventId(eventId: string): Promise<UsageRecordRow[]> {
    return this.db.query<UsageRecordRow>(
      `select event_id, request_id, org_id, credential_type, credential_id, model,
              prompt_tokens, completion_tokens, total_tokens, cost_micro_usd::int as cost_micro_usd, stream, created_at
       from usage_records where event_id = $1`,
      [eventId],
    );
  }

  // Waits until billing has saved the usage records of one event (it does so shortly after the event
  // is published), and returns them. Fails if none appear in time.
  async waitForUsageRecords(eventId: string, { timeoutMs = 5000 } = {}): Promise<UsageRecordRow[]> {
    return waitUntilFound(`usage records of event ${eventId}`, async () => {
      const records = await this.findUsageRecordsByEventId(eventId);
      return records.length > 0 ? records : null;
    }, { timeoutMs });
  }

  // The daily total for one organization, UTC day (YYYY-MM-DD) and model, or null if nothing was billed yet.
  async findDailyUsage(orgId: string, day: string, model: string): Promise<DailyUsageRow | null> {
    const rows = await this.db.query<DailyUsageRow>(
      `select request_count, total_tokens::int as total_tokens, cost_micro_usd::int as cost_micro_usd
       from daily_usage where org_id = $1 and day = $2 and model = $3`,
      [orgId, day, model],
    );
    return rows[0] ?? null;
  }
}
