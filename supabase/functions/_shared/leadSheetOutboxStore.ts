// supabase-js adapter for the Sheet outbox SQL functions (service role only).
import type { OutboxRow, OutboxStore } from './leadSheetRelay.ts';

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export function createOutboxStore(client: RpcClient): OutboxStore {
  return {
    async claim(workerId, limit, leaseSeconds) {
      const { data, error } = await client.rpc('claim_lead_sheet_outbox', { p_worker: workerId, p_limit: limit, p_lease_seconds: leaseSeconds });
      if (error) throw error;
      return (data || []) as OutboxRow[];
    },
    async complete(id, workerId, sheetResult, emailResult) {
      const { data, error } = await client.rpc('complete_lead_sheet_outbox', { p_id: id, p_worker: workerId, p_sheet_result: sheetResult, p_email_result: emailResult });
      if (error) throw error;
      return data === true;
    },
    async fail(id, workerId, message, permanent) {
      const { data, error } = await client.rpc('fail_lead_sheet_outbox', { p_id: id, p_worker: workerId, p_error: message, p_permanent: permanent });
      if (error) throw error;
      return String(data);
    },
  };
}
