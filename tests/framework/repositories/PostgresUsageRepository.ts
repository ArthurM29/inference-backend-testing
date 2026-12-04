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
}
