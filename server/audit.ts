export interface AuditEvent {
  agent: string;
  tool: string;
  outcome: 'allowed' | 'denied' | 'failed';
  args?: Record<string, unknown>;
  reason?: string;
}

export function audit(event: AuditEvent): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...event }));
}
