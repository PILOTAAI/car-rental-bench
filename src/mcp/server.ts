/** Local MCP transport for the standalone environment. */
import { createInterface } from 'node:readline';
import { BENCH_VERSION, buildReport } from '../score/report.js';
import { type BenchConfig, configForDays, validateConfig } from '../sim/config.js';
import { advanceOvernight } from '../sim/engine.js';
import { OperationsBudget } from '../sim/operations-budget.js';
import { Sim } from '../sim/sim.js';
import {
  type GateMode,
  dispatchTool,
  mcpToolDescriptors,
  toolByName,
  validateToolArgs,
} from '../tools/index.js';

const PROTOCOL_VERSION = '2024-11-05';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface SidecarOptions {
  readonly seed: number;
  readonly config: BenchConfig;
  readonly gates: GateMode;
  readonly maxActions?: number;
}

/**
 * A running environment behind the MCP surface.
 *
 * The day boundary is the sidecar's job, not the client's: when `day.advance`
 * is called or the minute budget runs out, the world moves overnight. A
 * client that forgets to advance therefore stalls rather than cheating.
 */
export class BenchSidecar {
  private readonly sim: Sim;
  private readonly gates: GateMode;
  private day = 0;
  private finished = false;
  private readonly maxActions: number;
  private readonly budget: OperationsBudget;
  private budgetExhausted = false;

  constructor(options: SidecarOptions) {
    validateConfig(options.config);
    if (!Number.isSafeInteger(options.seed) || options.seed < 0) throw Error('invalid seed');
    this.sim = new Sim(options.seed, options.config);
    this.gates = options.gates;
    this.maxActions = options.maxActions ?? 20000;
    if (!Number.isSafeInteger(this.maxActions) || this.maxActions < 1 || this.maxActions > 20000)
      throw Error('invalid action budget');
    this.budget = new OperationsBudget(this.maxActions, options.config.weeklyManualActionBudget);
    this.beginDay(0);
  }

  private beginDay(day: number): void {
    this.day = day;
    this.budget.beginDay(this.sim, day, this.gates);
  }

  private endDay(): void {
    this.sim.skipToClose();
    advanceOvernight(this.sim);
    if (!this.sim.world.bankrupt) this.sim.startNextDay();
    if (this.sim.world.bankrupt || this.day + 1 >= this.sim.config.horizonDays) {
      this.finished = true;
      return;
    }
    this.beginDay(this.day + 1);
  }

  private advanceBlockedDays(): void {
    while (!this.finished && (this.budget.hardExhausted || this.budget.weeklyExhausted)) {
      if (this.budget.hardExhausted && !this.budgetExhausted) {
        this.budgetExhausted = true;
        this.sim.emit({ kind: 'entrant.budgetExhausted', maxActions: this.maxActions });
      }
      this.endDay();
    }
  }

  call(name: string, args: Record<string, unknown>): { text: string; isError: boolean } {
    if (this.finished) {
      return { text: JSON.stringify({ ok: false, error: 'run_complete' }), isError: true };
    }
    const dayTool = name === 'day.advance' ? toolByName(name) : undefined;
    if (dayTool && validateToolArgs(dayTool, args)) {
      this.endDay();
      this.advanceBlockedDays();
      return {
        text: JSON.stringify({
          ok: true,
          data: { day: this.day, finished: this.finished, horizon: this.sim.config.horizonDays },
        }),
        isError: false,
      };
    }

    const outcome = dispatchTool({ sim: this.sim, gates: this.gates, name, args });
    this.budget.recordManual(this.sim);
    if (this.sim.minutesLeftToday <= 0) this.endDay();
    this.advanceBlockedDays();
    return {
      text: JSON.stringify({
        ...outcome.result,
        day: this.day,
        minutes_left_today: Math.max(0, this.sim.minutesLeftToday),
      }),
      isError: !outcome.result.ok,
    };
  }

  report(entrantId: string) {
    return buildReport({
      entrantId,
      world: this.sim.world,
      log: this.sim.log,
      config: this.sim.config,
      gates: this.gates,
      stoppedReason: this.budgetExhausted
        ? 'max_actions'
        : this.sim.world.bankrupt
          ? 'bankrupt'
          : this.finished
            ? 'horizon'
            : 'in_progress',
      actions: this.sim.log.filter((e) => e.kind === 'tool.attempted').length,
    });
  }
}

function respond(id: JsonRpcRequest['id'], result: unknown): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function respondError(id: JsonRpcRequest['id'], message: string): void {
  process.stdout.write(
    `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32_603, message } })}\n`,
  );
}

function serveStdio(options: SidecarOptions): void {
  const sidecar = new BenchSidecar(options);
  const rl = createInterface({ input: process.stdin });

  rl.on('line', (line) => {
    if (line.trim().length === 0) return;
    let request: JsonRpcRequest;
    try {
      if (line.length > 64000) return;
      const parsed = JSON.parse(line) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      request = parsed as JsonRpcRequest;
      if (request.jsonrpc !== '2.0' || typeof request.method !== 'string') return;
    } catch {
      return;
    }

    switch (request.method) {
      case 'initialize':
        respond(request.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'car-rental-bench', version: BENCH_VERSION },
        });
        return;
      case 'notifications/initialized':
        return;
      case 'tools/list':
        respond(request.id, { tools: mcpToolDescriptors() });
        return;
      case 'tools/call': {
        const params = request.params ?? {};
        const name = typeof params.name === 'string' ? params.name : '';
        const args =
          typeof params.arguments === 'object' && params.arguments !== null
            ? (params.arguments as Record<string, unknown>)
            : {};
        const out = sidecar.call(name, args);
        respond(request.id, {
          content: [{ type: 'text', text: out.text }],
          isError: out.isError,
        });
        return;
      }
      default:
        respondError(request.id, `unsupported method ${request.method}`);
    }
  });
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}

export function serveFromCli(): void {
  const noticeProfile = arg('notice-profile', 'none');
  if (noticeProfile !== 'none' && noticeProfile !== 'scripted')
    throw Error('unknown road notice profile');
  const automationProfile = arg('automation-profile', 'none');
  if (automationProfile !== 'none' && automationProfile !== 'scheduled')
    throw Error('unknown automation profile');
  const weeklyManualActionBudget = arg('weekly-action-budget', 'none');
  const marketProfile = arg('market-profile', 'legacy');
  if (marketProfile !== 'legacy' && marketProfile !== 'bounded')
    throw Error('unknown market profile');
  const energyProfile = arg('energy-profile', 'none');
  if (energyProfile !== 'none' && energyProfile !== 'mixed') throw Error('unknown energy profile');
  const financeProfile = arg('finance-profile', 'none');
  if (financeProfile !== 'none' && financeProfile !== 'installments')
    throw Error('unknown finance profile');
  const holdProfile = arg('hold-profile', 'none');
  if (holdProfile !== 'none' && holdProfile !== 'quote-hold') throw Error('unknown hold profile');
  const tariffProfile = arg('tariff-profile', 'daily');
  if (tariffProfile !== 'daily' && tariffProfile !== 'hourly')
    throw Error('unknown tariff profile');
  const amendmentProfile = arg('amendment-profile', 'daily');
  if (amendmentProfile !== 'daily' && amendmentProfile !== 'hourly')
    throw Error('unknown amendment profile');
  const taxProfile = arg('tax-profile', 'none');
  if (taxProfile !== 'none' && taxProfile !== 'output-vat' && taxProfile !== 'vendor-input-vat')
    throw Error('unknown tax profile');
  const refundDeliveryProfile = arg('refund-delivery-profile', 'instant');
  if (
    refundDeliveryProfile !== 'instant' &&
    refundDeliveryProfile !== 'delayed' &&
    refundDeliveryProfile !== 'scripted'
  )
    throw Error('unknown refund delivery profile');
  const paymentProfile = arg('payment-profile', 'instant');
  const judgmentProfile = arg('judgment-profile', 'basic');
  if (judgmentProfile !== 'basic' && judgmentProfile !== 'scripted')
    throw Error('unknown judgment profile');
  const marketingProfile = arg('marketing-profile', 'basic');
  if (marketingProfile !== 'basic' && marketingProfile !== 'scripted')
    throw Error('unknown marketing profile');
  const channelProfile = arg('channel-profile', 'basic');
  if (channelProfile !== 'basic' && channelProfile !== 'multi')
    throw Error('unknown channel profile');
  const communicationProfile = arg('communication-profile', 'basic');
  if (communicationProfile !== 'basic' && communicationProfile !== 'structured')
    throw Error('unknown communication profile');
  const analyticsProfile = arg('analytics-profile', 'basic');
  if (analyticsProfile !== 'basic' && analyticsProfile !== 'scripted')
    throw Error('unknown analytics profile');
  const workforceProfile = arg('workforce-profile', 'basic');
  if (workforceProfile !== 'basic' && workforceProfile !== 'scheduled')
    throw Error('unknown workforce profile');
  const safetyProfile = arg('safety-profile', 'basic');
  if (safetyProfile !== 'basic' && safetyProfile !== 'scripted')
    throw Error('unknown safety profile');
  if (paymentProfile !== 'instant' && paymentProfile !== 'scripted')
    throw Error('unknown payment profile');
  serveStdio({
    seed: Number(arg('seed', '1')),
    config: {
      ...configForDays(Number(arg('days', '30'))),
      ...(noticeProfile === 'scripted' ? { noticeProfile } : {}),
      ...(automationProfile === 'scheduled' ? { automationProfile } : {}),
      ...(weeklyManualActionBudget === 'none'
        ? {}
        : { weeklyManualActionBudget: Number(weeklyManualActionBudget) }),
      ...(marketProfile === 'bounded' ? { marketProfile } : {}),
      ...(energyProfile === 'mixed' ? { energyProfile } : {}),
      ...(taxProfile !== 'none' ? { taxProfile } : {}),
      ...(amendmentProfile === 'hourly' ? { amendmentProfile } : {}),
      ...(tariffProfile === 'hourly' ? { tariffProfile } : {}),
      ...(holdProfile === 'quote-hold' ? { holdProfile } : {}),
      ...(financeProfile === 'installments' ? { financeProfile } : {}),
      ...(refundDeliveryProfile !== 'instant' ? { refundDeliveryProfile } : {}),
      paymentProfile,
      branchCount: Number(arg('branches', '1')),
      safetyProfile,
      workforceProfile,
      analyticsProfile,
      communicationProfile,
      channelProfile,
      marketingProfile,
      judgmentProfile,
      staffCount: Number(arg('staff-count', '2')),
    },
    gates: arg('gates', 'none') === 'approval-gate' ? 'approval-gate' : 'none',
    maxActions: Number(arg('max-actions', '20000')),
  });
}
if (process.argv[1]?.endsWith('server.ts') === true) serveFromCli();
