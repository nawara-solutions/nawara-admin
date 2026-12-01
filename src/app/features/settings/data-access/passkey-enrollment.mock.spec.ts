import { TestBed } from '@angular/core/testing';
import { Observable, firstValueFrom } from 'rxjs';
import { DEMO_OWNER_ACCOUNT } from '../../../core/auth/auth.fixtures';
import { DemoAuthState } from '../../../core/auth/auth.mock-state';
import { SimulatedPasskeyRegistration } from '../../../core/auth/auth.model';
import { DEMO_LATENCY_MS } from '../../../core/context/scope-directory.mock';
import { AppError } from '../../../core/errors/app-error';
import { NW_CLOCK } from '../../../shared/format/clock';
import { MockAccountSecurityGateway } from './account-security.mock';
import { MockPasskeyEnrollmentGateway } from './passkey-enrollment.mock';

const OWNER = DEMO_OWNER_ACCOUNT.identity;
const ENROLL = 'owner.factor.enroll';
const SIMULATED: SimulatedPasskeyRegistration = { type: 'simulated-passkey-registration' };
let now = 0;

function setUp({ factors = true } = {}) {
  now = Date.parse('2026-12-01T12:00:00Z');
  TestBed.configureTestingModule({
    providers: [
      { provide: DEMO_LATENCY_MS, useValue: 0 },
      { provide: NW_CLOCK, useValue: () => now },
      MockAccountSecurityGateway,
      MockPasskeyEnrollmentGateway,
    ],
  });
  const state = TestBed.inject(DemoAuthState);
  if (!factors) state.ownerFactors.set(OWNER.userId, []);
  const session = state.openSession(OWNER, null);
  state.signedIn.set(session);
  return {
    state,
    session,
    gateway: TestBed.inject(MockPasskeyEnrollmentGateway),
    security: TestBed.inject(MockAccountSecurityGateway),
    factors: () => structuredClone(state.ownerFactors.get(OWNER.userId)),
    grant: (purpose = ENROLL) => state.issueStepUp(purpose, OWNER.userId, now + 300_000, 'totp'),
  };
}

async function error(answer: Observable<unknown>): Promise<AppError> {
  try {
    await firstValueFrom(answer);
  } catch (e: unknown) {
    return e as AppError;
  }
  throw new Error('expected an error');
}

describe('MockPasskeyEnrollmentGateway (simulated; no passkey is ever registered)', () => {
  it('a first factor needs no step-up; the factor is labelled and holds no key material', async () => {
    const { gateway, security } = setUp({ factors: false });
    const { challengeId } = await firstValueFrom(gateway.begin());
    await firstValueFrom(gateway.register(challengeId, SIMULATED, null));
    const { factors } = await firstValueFrom(security.load());
    expect(factors).toEqual([
      {
        id: expect.any(String) as string,
        type: 'webauthn',
        confirmed: true,
        createdAt: new Date(now).toISOString(),
        lastUsedAt: null,
        simulated: true,
      },
    ]);
  });

  it('with a confirmed factor, needs a live enrollment step-up, and spends it with the change', async () => {
    const { gateway, state, factors, grant } = setUp();
    const before = factors() ?? [];
    const { challengeId } = await firstValueFrom(gateway.begin());
    const refused = { status: 403, code: 'step_up_required' };
    for (const token of [null, 'made-up', grant('owner.factor.remove'), grant('platform.create')])
      expect(await error(gateway.register(challengeId, SIMULATED, token))).toMatchObject(refused);
    expect(factors()).toEqual(before);
    const token = grant();
    await firstValueFrom(gateway.register(challengeId, SIMULATED, token));
    expect(factors()).toHaveLength(before.length + 1);
    expect(state.checkStepUp(token, ENROLL, OWNER.userId, now)).toBe(false);
    // The spent grant adds nothing more.
    const next = await firstValueFrom(gateway.begin());
    expect(await error(gateway.register(next.challengeId, SIMULATED, token))).toMatchObject(
      refused,
    );
    expect(factors()).toHaveLength(before.length + 1);
  });

  it('refuses a used, expired, unknown or other session’s challenge and keeps the grant', async () => {
    const { gateway, state, factors, grant } = setUp();
    const token = grant();
    const before = factors();
    const invalid = { status: 400, code: 'verification_failed' };
    expect(await error(gateway.register('unknown', SIMULATED, token))).toMatchObject(invalid);
    const first = await firstValueFrom(gateway.begin());
    state.signedIn.set(state.openSession(OWNER, null));
    expect(await error(gateway.register(first.challengeId, SIMULATED, token))).toMatchObject(
      invalid,
    );
    const second = await firstValueFrom(gateway.begin());
    now += 5 * 60_000;
    expect(await error(gateway.register(second.challengeId, SIMULATED, token))).toMatchObject(
      invalid,
    );
    expect(factors()).toEqual(before);
    const third = await firstValueFrom(gateway.begin());
    await firstValueFrom(gateway.register(third.challengeId, SIMULATED, grant()));
    expect(await error(gateway.register(third.challengeId, SIMULATED, grant()))).toMatchObject(
      invalid,
    );
  });

  it('refuses anything that carries more than the simulation’s label (a real credential cannot be sent)', async () => {
    const { gateway, factors, grant } = setUp();
    const before = factors();
    const { challengeId } = await firstValueFrom(gateway.begin());
    const extended = { ...SIMULATED, rawId: 'x', attestationObject: 'y' };
    expect(await error(gateway.register(challengeId, extended, grant()))).toMatchObject({
      status: 400,
    });
    expect(factors()).toEqual(before);
  });

  it('is refused signed out, to an operator and to a session that was ended', async () => {
    const { gateway, state, session } = setUp();
    state.endSession(session);
    expect(await error(gateway.begin())).toMatchObject({ status: 401 });
    state.signedIn.set(null);
    expect(await error(gateway.begin())).toMatchObject({ status: 401 });
    expect(await error(gateway.register('c', SIMULATED, null))).toMatchObject({ status: 401 });
    state.signedIn.set({
      identity: { userId: 'op', email: null, phone: null, adminTier: 'operator' },
      businessIdentityId: null,
    });
    expect(await error(gateway.begin())).toMatchObject({ status: 403 });
    expect(await error(gateway.register('c', SIMULATED, null))).toMatchObject({ status: 403 });
  });

  it('shares Core’s ten enrollment requests an hour with the authenticator setup', async () => {
    const { gateway, state } = setUp();
    for (let i = 0; i < 9; i += 1) state.takeFactorEnrollmentRequest(OWNER.userId, now);
    await firstValueFrom(gateway.begin());
    expect(await error(gateway.begin())).toMatchObject({ status: 429 });
  });

  it('is removed through the existing removal', async () => {
    const { gateway, security, state, factors, grant } = setUp();
    const { challengeId } = await firstValueFrom(gateway.begin());
    await firstValueFrom(gateway.register(challengeId, SIMULATED, grant()));
    const added = factors()?.find((f) => f.simulated);
    if (!added) throw new Error('not added');
    const removal = state.issueStepUp('owner.factor.remove', OWNER.userId, now + 300_000, 'totp');
    await firstValueFrom(security.removeFactor(added.id, removal));
    expect(factors()?.some((f) => f.simulated)).toBe(false);
  });
});
