import { InjectionToken, Provider, inject } from '@angular/core';
import { Observable, defer, delay, of, switchMap, throwError, timer } from 'rxjs';
import { DemoAuthState } from '../../../core/auth/auth.mock-state';
import { DEMO_LATENCY_MS } from '../../../core/context/scope-directory.mock';
import { OrganizationId } from '../../../core/context/scope.model';
import { AppError } from '../../../core/errors/app-error';
import {
  createJoinCode,
  joinCodeAuthority,
  joinCodePrefixOf,
  joinCodeStatusOf,
  normaliseJoinCodeCreate,
  revokeJoinCode,
} from '../../../demo/world/commands/join-code.commands';
import { DemoWorld } from '../../../demo/world/demo-world';
import { AdminIdentityId } from '../../../demo/world/records';
import { NW_CLOCK } from '../../../shared/format/clock';
import { CreateJoinCodeRequest, CreatedJoinCode, JoinCodeList } from '../domain/join-code.model';
import { JoinCodeCommandOptions, JoinCodeGateway } from './join-code.gateway';

/**
 * Which answer the mock gives. Demo builds use `normal`, which SUCCEEDS. The others:
 * - `outcomeUnknown`: the command is applied but its answer is lost (no idempotency key: nothing replays it, and the
 *   code of a lost create can never be shown);
 * - `rateLimited`: Core's per-actor bucket is exhausted (`429`);
 * - `unavailable`: the service refuses before applying anything (`503`).
 */
export type JoinCodesDemoScenario = 'normal' | 'outcomeUnknown' | 'rateLimited' | 'unavailable';

export const JOIN_CODES_DEMO_SCENARIO = new InjectionToken<JoinCodesDemoScenario>(
  'JOIN_CODES_DEMO_SCENARIO',
  { factory: () => 'normal' },
);

/** Core's `join_code_manage_actor` bucket (default 30 per hour per actor, `app-config.ts`), shared by create and revoke. */
export const JOIN_CODE_MANAGE_LIMIT = { limit: 30, windowMs: 3_600_000 } as const;

/** Crockford base 32 (no I, L, O, U), as Core's `crypto/join-code.ts`. 256 / 32 is exact, so `& 31` is unbiased. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * A Core-format join code (`generateJoinCode`): 10 characters (50 bits) from the CSPRNG, shown `XXXXX-XXXXX`, with the
 * Platform key's cosmetic prefix when there is one (`NAWARASCHOOL-XXXXX-XXXXX`). Never the invitation format.
 */
export function generateDemoJoinCode(platformKey: string | null): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const chars = Array.from(bytes, (b) => CROCKFORD[b & 31]).join('');
  const body = `${chars.slice(0, 5)}-${chars.slice(5)}`;
  const prefix = joinCodePrefixOf(platformKey);
  return prefix ? `${prefix}-${body}` : body;
}

/**
 * Mock adapter (demo builds only): the simulated auth-service, in its verified order.
 * - Create: the body (`400`), the throttle (`429`, every attempt counts), the Organization and authority (`404`), the
 *   owner's step-up for `join_code.create` (`403 step_up_required`; an operator presents none), then the insert. The
 *   step-up is spent only when the code is committed, as in Core's transaction.
 * - Revoke: the throttle, authority, the owner's step-up for `join_code.revoke`, then the conditional update; nothing to
 *   revoke is `404` and does not spend the step-up.
 * - List: authority, then metadata and the derived status, newest first; never a code.
 * The code is generated here and returned in the one create answer: it is never stored, logged or put anywhere else.
 */
export class MockJoinCodeGateway extends JoinCodeGateway {
  readonly available = true;
  private readonly latency = inject(DEMO_LATENCY_MS);
  private readonly scenario = inject(JOIN_CODES_DEMO_SCENARIO);
  private readonly auth = inject(DemoAuthState);
  private readonly world = inject(DemoWorld);
  private readonly now = inject(NW_CLOCK);
  /** Per user id: the instants of create/revoke attempts in the current window (Core's shared bucket). */
  private readonly hits = new Map<string, number[]>();

  list(organization: OrganizationId): Observable<JoinCodeList> {
    return defer((): Observable<JoinCodeList> => {
      const session = this.session();
      if ('kind' in session) return this.fail(session);
      if (this.scenario === 'unavailable') return this.fail({ kind: 'unavailable', status: 503 });
      const world = this.world.snapshot();
      if (joinCodeAuthority(world, session.actor, organization) === null)
        return this.fail({ kind: 'not_found', code: 'not_found', status: 404 });
      const now = this.now();
      const codes = world.joinCodes
        .filter((c) => c.organizationId === organization)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map((c) => ({
          id: c.id,
          audience: c.audience,
          requiresApproval: c.requiresApproval,
          requiresSubscription: c.requiresSubscription,
          expiresAt: c.expiresAt,
          createdAt: c.createdAt,
          maxUses: c.maxUses,
          usedCount: c.usedCount,
          isActive: c.isActive,
          revokedAt: c.revokedAt,
          status: joinCodeStatusOf(c, now),
        }));
      return of<JoinCodeList>({ organizationId: organization, codes }).pipe(delay(this.latency));
    });
  }

  create(
    organization: OrganizationId,
    raw: CreateJoinCodeRequest,
    options: JoinCodeCommandOptions,
  ): Observable<CreatedJoinCode> {
    return defer((): Observable<CreatedJoinCode> => {
      const session = this.session();
      if ('kind' in session) return this.fail(session);
      const request = normaliseJoinCodeCreate(raw);
      if ('kind' in request) return this.fail(request);
      if (this.scenario === 'unavailable') return this.fail({ kind: 'unavailable', status: 503 });
      const throttled = this.throttle(session.userId);
      if (throttled) return this.fail(throttled);
      const now = this.now();
      const world = this.world.snapshot();
      const authority = joinCodeAuthority(world, session.actor, organization);
      if (authority === null)
        return this.fail({ kind: 'not_found', code: 'not_found', status: 404 });
      if (
        authority === 'owner' &&
        !this.auth.checkStepUp(options.stepUpToken, 'join_code.create', session.userId, now)
      )
        return this.fail({ kind: 'forbidden', code: 'step_up_required', status: 403 });
      const outcome = this.world.commit((tables) =>
        createJoinCode(tables, {
          organizationId: organization,
          request,
          actor: session.actor,
          createdBy: session.userId,
          now,
        }),
      );
      if (!outcome.ok) return this.fail(outcome.error);
      // Committed: the owner's step-up is spent.
      if (authority === 'owner')
        this.auth.consumeStepUp(options.stepUpToken, 'join_code.create', session.userId, now);
      if (this.scenario === 'outcomeUnknown') return this.fail({ kind: 'network', status: 0 });
      const c = outcome.result;
      const platformKey = world.platforms.find((p) => p.id === c.platformId)?.key ?? null;
      return of<CreatedJoinCode>({
        id: c.id,
        audience: c.audience,
        requiresApproval: c.requiresApproval,
        requiresSubscription: c.requiresSubscription,
        expiresAt: c.expiresAt,
        createdAt: c.createdAt,
        maxUses: c.maxUses,
        usedCount: c.usedCount,
        code: generateDemoJoinCode(platformKey),
      }).pipe(delay(this.latency));
    });
  }

  revoke(
    organization: OrganizationId,
    codeId: string,
    options: JoinCodeCommandOptions,
  ): Observable<void> {
    return defer((): Observable<void> => {
      const session = this.session();
      if ('kind' in session) return this.fail(session);
      if (this.scenario === 'unavailable') return this.fail({ kind: 'unavailable', status: 503 });
      const throttled = this.throttle(session.userId);
      if (throttled) return this.fail(throttled);
      const now = this.now();
      const authority = joinCodeAuthority(this.world.snapshot(), session.actor, organization);
      if (authority === null)
        return this.fail({ kind: 'not_found', code: 'not_found', status: 404 });
      if (
        authority === 'owner' &&
        !this.auth.checkStepUp(options.stepUpToken, 'join_code.revoke', session.userId, now)
      )
        return this.fail({ kind: 'forbidden', code: 'step_up_required', status: 403 });
      const outcome = this.world.commit((tables) =>
        revokeJoinCode(tables, {
          organizationId: organization,
          codeId,
          actor: session.actor,
          revokedBy: session.userId,
          now,
        }),
      );
      // Nothing to revoke: Core rolls back, so the step-up stays unspent.
      if (!outcome.ok) return this.fail(outcome.error);
      if (authority === 'owner')
        this.auth.consumeStepUp(options.stepUpToken, 'join_code.revoke', session.userId, now);
      if (this.scenario === 'outcomeUnknown') return this.fail({ kind: 'network', status: 0 });
      return of(undefined).pipe(delay(this.latency));
    });
  }

  private session(): { readonly userId: string; readonly actor: AdminIdentityId } | AppError {
    const signedIn = this.auth.signedIn();
    if (signedIn === null) return { kind: 'unauthenticated', status: 401 };
    // An account without a business identity has no relation to any Organization: one 404.
    if (signedIn.businessIdentityId === null)
      return { kind: 'not_found', code: 'not_found', status: 404 };
    return { userId: signedIn.identity.userId, actor: signedIn.businessIdentityId };
  }

  /** Core's shared bucket: every create or revoke attempt counts, failed or not. */
  private throttle(userId: string): AppError | null {
    if (this.scenario === 'rateLimited') return { kind: 'rate_limited', status: 429 };
    const now = this.now();
    const recent = (this.hits.get(userId) ?? []).filter(
      (t) => t > now - JOIN_CODE_MANAGE_LIMIT.windowMs,
    );
    recent.push(now);
    this.hits.set(userId, recent);
    return recent.length > JOIN_CODE_MANAGE_LIMIT.limit
      ? { kind: 'rate_limited', status: 429 }
      : null;
  }

  private fail<T>(error: AppError): Observable<T> {
    return timer(this.latency).pipe(switchMap(() => throwError(() => error)));
  }
}

export const MOCK_JOIN_CODE_PROVIDERS: readonly Provider[] = [
  { provide: JoinCodeGateway, useClass: MockJoinCodeGateway },
];
