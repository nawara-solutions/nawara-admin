import { TestBed } from '@angular/core/testing';
import { Observable, firstValueFrom, of, throwError } from 'rxjs';
import { NW_CLOCK } from '../../shared/format/clock';
import {
  CorePurpose,
  StepUpFactor,
  PURPOSE_RULES,
  allowsFactor,
} from '../authorization/purpose-registry';
import { DEMO_LATENCY_MS } from '../context/scope-directory.mock';
import { AppError } from '../errors/app-error';
import { DEMO_OWNER_ACCOUNT } from './auth.fixtures';
import { DemoAuthState, demoSecretKeyDigest } from './auth.mock-state';
import { FactorProof, PasskeyAssertion } from './auth.model';
import { OwnerFactorType, offeredMethods, stepUpChoice } from './step-up-choice';
import { StepUpPurpose } from './step-up.gateway';
import { MockStepUpGateway } from './step-up.mock';
import { PasskeyPromptError, WebAuthnClient } from './webauthn-client';

const OWNER = DEMO_OWNER_ACCOUNT.identity;
const KEY = 'TEST2-TEST3-TEST4-TEST5';
const INVALID = { kind: 'unauthenticated', status: 401 };

class ScriptedClient extends WebAuthnClient {
  static cancelled = false;
  async get(): Promise<PasskeyAssertion> {
    if (ScriptedClient.cancelled) throw new PasskeyPromptError('cancelled');
    return { credential: { type: 'simulated-passkey' } };
  }
}

async function error(answer: Observable<unknown>): Promise<AppError> {
  try {
    await firstValueFrom(answer);
  } catch (e: unknown) {
    return e as AppError;
  }
  throw new Error('expected an error');
}

const CORE_PURPOSES = Object.keys(PURPOSE_RULES) as CorePurpose[];

describe('offeredMethods', () => {
  it('offers, for every Core purpose, exactly its permitted methods the owner can have', () => {
    const all: readonly OwnerFactorType[] = ['totp', 'webauthn'];
    for (const purpose of CORE_PURPOSES) {
      const permitted = (['totp', 'webauthn', 'secret_key'] as const).filter((f) =>
        allowsFactor(purpose, f),
      );
      const offered = (enrolled: readonly OwnerFactorType[] | null, prompt = true) =>
        [...offeredMethods(purpose, enrolled, prompt)].sort();
      const only = (...kept: StepUpFactor[]) =>
        permitted.filter((f) => f === 'secret_key' || kept.includes(f)).sort();
      expect(offered(all), purpose).toEqual([...permitted].sort());
      expect(offered(null), purpose).toEqual([...permitted].sort());
      expect(offered(['totp']), purpose).toEqual(only('totp'));
      expect(offered(['webauthn']), purpose).toEqual(only('webauthn'));
      expect(offered([]), purpose).toEqual(only());
      expect(offered(all, false), purpose).toEqual(only('totp'));
    }
  });

  it('offers the secret key only to the purposes Core accepts it for', () => {
    const withKey: CorePurpose[] = [
      'platform.create',
      'organization.create',
      'operator.create',
      'platform_assignment.grant',
      'platform_assignment.revoke',
      'join_code.create',
      'join_code.revoke',
    ];
    for (const purpose of withKey) expect(allowsFactor(purpose, 'secret_key'), purpose).toBe(true);
    for (const purpose of [
      'owner.factor.enroll',
      'owner.factor.remove',
      'owner.secret_key.rotate',
      'owner.password.change',
      'admin_invitation.create',
      'admin_invitation.revoke',
      'organization.admin.grant',
      'organization.admin.revoke',
      'refund.authorize',
    ] as const)
      expect(offeredMethods(purpose, null, true), purpose).not.toContain('secret_key');
  });
});

describe('stepUpChoice', () => {
  it('treats a failed read as unknown, and drops an answer a newer read replaced', () => {
    TestBed.configureTestingModule({ providers: [] });
    const gateway = {
      enrolledFactors: (): Observable<readonly OwnerFactorType[] | null> =>
        throwError(() => new Error('down')),
      passkeyChallenge: () => of({ challengeId: 'c', publicKey: { challenge: new Uint8Array(1) } }),
    };
    const choice = TestBed.runInInjectionContext(() =>
      stepUpChoice(gateway, () => 'platform.create' as const),
    );
    expect(choice.methods()).toBeNull();
    choice.load();
    // No client can prompt here: no passkey.
    expect(choice.methods()).toEqual(
      expect.arrayContaining(['totp', 'secret_key']) as unknown as StepUpFactor[],
    );
    expect(choice.methods()).not.toContain('webauthn');
  });
});

describe('Step-up proofs (simulated; M5)', () => {
  function setUp() {
    ScriptedClient.cancelled = false;
    let now = Date.parse('2026-12-01T12:00:00Z');
    TestBed.configureTestingModule({
      providers: [
        { provide: DEMO_LATENCY_MS, useValue: 0 },
        { provide: NW_CLOCK, useValue: () => now },
        { provide: WebAuthnClient, useClass: ScriptedClient },
        MockStepUpGateway,
      ],
    });
    const state = TestBed.inject(DemoAuthState);
    state.signedIn.set(state.openSession(OWNER, null));
    const gateway = TestBed.inject(MockStepUpGateway);
    const challenge = async (purpose: StepUpPurpose) =>
      (await firstValueFrom(gateway.passkeyChallenge(purpose))).challengeId;
    const passkey = (challengeId?: string): FactorProof => ({
      method: 'passkey',
      assertion: { credential: { type: 'simulated-passkey' } },
      ...(challengeId === undefined ? {} : { challengeId }),
    });
    return { state, gateway, challenge, passkey, advance: (ms: number) => (now += ms) };
  }

  it('a passkey proves only its own purpose, once', async () => {
    const { gateway, state, challenge, passkey } = setUp();
    const id = await challenge('platform.create');
    expect(await error(gateway.obtain('organization.create', passkey(id)))).toMatchObject(INVALID);
    const grant = await firstValueFrom(gateway.obtain('platform.create', passkey(id)));
    expect(await error(gateway.obtain('platform.create', passkey(id)))).toMatchObject(INVALID);
    expect(await error(gateway.obtain('platform.create', passkey()))).toMatchObject(INVALID);
    // The grant is for that purpose and user, once.
    const at = Date.parse('2026-12-01T12:00:01Z');
    expect(state.checkStepUp(grant.token, 'organization.create', OWNER.userId, at)).toBe(false);
    expect(state.checkStepUp(grant.token, 'platform.create', 'someone', at)).toBe(false);
    expect(state.consumeStepUp(grant.token, 'platform.create', OWNER.userId, at)).toBe(true);
    expect(state.consumeStepUp(grant.token, 'platform.create', OWNER.userId, at)).toBe(false);
  });

  it('a passkey challenge of another session, an expired one, or a removed passkey proves nothing', async () => {
    const { gateway, state, challenge, passkey, advance } = setUp();
    const other = await challenge('platform.create');
    state.signedIn.set(state.openSession(OWNER, null));
    expect(await error(gateway.obtain('platform.create', passkey(other)))).toMatchObject(INVALID);
    const late = await challenge('platform.create');
    advance(3_600_000);
    expect(await error(gateway.obtain('platform.create', passkey(late)))).toMatchObject(INVALID);
    const removed = await challenge('platform.create');
    state.ownerFactors.set(
      OWNER.userId,
      (state.ownerFactors.get(OWNER.userId) ?? []).filter((f) => f.type !== 'webauthn'),
    );
    expect(await error(gateway.obtain('platform.create', passkey(removed)))).toMatchObject(INVALID);
    expect(await error(gateway.passkeyChallenge('platform.create'))).toMatchObject({
      code: 'factor_unavailable',
    });
  });

  it('a secret key is refused alike when wrong or missing, and refused outright for factor-only purposes', async () => {
    const { gateway, state } = setUp();
    const proof = { method: 'secretKey', secretKey: KEY } as const;
    const missing = await error(gateway.obtain('join_code.create', proof));
    state.replaceSecretKeyVerifier(
      OWNER.userId,
      await demoSecretKeyDigest(KEY),
      '2026-12-01T12:00:00Z',
    );
    const wrong = await error(
      gateway.obtain('join_code.create', { method: 'secretKey', secretKey: 'WRONG' }),
    );
    expect(wrong).toEqual(missing);
    for (const purpose of ['join_code.create', 'join_code.revoke', 'platform.create'] as const)
      expect((await firstValueFrom(gateway.obtain(purpose, proof))).token).toMatch(
        /^demo-step-up-/,
      );
    for (const purpose of [
      'owner.factor.enroll',
      'owner.factor.remove',
      'owner.secret_key.rotate',
      'owner.password.change',
      'admin_invitation.create',
      'organization.admin.grant',
    ] as const)
      expect(await error(gateway.obtain(purpose, proof)), purpose).toMatchObject({
        status: 400,
        code: 'step_up_unsupported',
      });
  });

  it('no method gives an operator a step-up', async () => {
    const { gateway, state, passkey } = setUp();
    state.signedIn.set({
      identity: { userId: 'op', email: null, phone: null, adminTier: 'operator' },
      businessIdentityId: null,
    });
    for (const proof of [
      { method: 'totp', code: '123456' } as const,
      { method: 'secretKey', secretKey: KEY } as const,
      passkey('c'),
    ])
      expect(await error(gateway.obtain('platform.create', proof))).toMatchObject({ status: 403 });
    expect(await error(gateway.enrolledFactors())).toMatchObject({ status: 403 });
    expect(await error(gateway.passkeyChallenge('platform.create'))).toMatchObject({ status: 403 });
  });

  it('a cancelled prompt rejects, proving nothing', async () => {
    const { gateway } = setUp();
    const choice = TestBed.runInInjectionContext(() =>
      stepUpChoice<StepUpPurpose>(gateway, () => 'platform.create'),
    );
    ScriptedClient.cancelled = true;
    await expect(choice.promptPasskey()).rejects.toEqual(new PasskeyPromptError('cancelled'));
    ScriptedClient.cancelled = false;
    const proof = await choice.promptPasskey();
    expect((await firstValueFrom(gateway.obtain('platform.create', proof))).token).toBeTruthy();
  });
});
