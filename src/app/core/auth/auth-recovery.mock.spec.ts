import { TestBed } from '@angular/core/testing';
import { Observable, firstValueFrom } from 'rxjs';
import { DEMO_BINDINGS } from '../../demo/demo-bindings';
import { DemoWorld } from '../../demo/world/demo-world';
import { DEMO_OPERATOR_IDS } from '../../demo/world/seed';
import { NW_CLOCK } from '../../shared/format/clock';
import { DEMO_LATENCY_MS } from '../context/scope-directory.mock';
import { AppError } from '../errors/app-error';
import { DEMO_ACCOUNTS, DEMO_OWNER_ACCOUNT, DEMO_PASSWORD, DEMO_TOTP_CODE } from './auth.fixtures';
import { AuthGateway, UnavailableAuthGateway } from './auth.gateway';
import { MockAuthGateway } from './auth.mock';
import { DEMO_RECOVERY, DemoAuthState, demoSecretKeyDigest } from './auth.mock-state';
import { OperatorIdentifier } from './operator-identifier';

const OWNER = DEMO_OWNER_ACCOUNT.identity;
const KEY = 'TEST2-TEST3-TEST4-TEST5';
const contact: OperatorIdentifier = { kind: 'email', email: OWNER.email ?? '' };
const FAILED = { kind: 'unauthenticated', code: 'recovery_failed', status: 401 };

let now = 0;

function setUp() {
  now = Date.parse('2026-12-01T12:00:00Z');
  TestBed.configureTestingModule({
    providers: [
      { provide: DEMO_LATENCY_MS, useValue: 0 },
      { provide: NW_CLOCK, useValue: () => now },
      MockAuthGateway,
    ],
  });
  const state = TestBed.inject(DemoAuthState);
  return {
    gateway: TestBed.inject(MockAuthGateway),
    state,
    /** What "Create a new secret key" records: a digest only. */
    createKey: async (userId = OWNER.userId) =>
      state.replaceSecretKeyVerifier(
        userId,
        await demoSecretKeyDigest(KEY),
        new Date(now).toISOString(),
      ),
    factors: () => structuredClone(state.ownerFactors.get(OWNER.userId)),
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

describe('Simulated owner recovery (M5; mock only, never a real recovery)', () => {
  it('has no preset secret key: no value recovers anything until the owner creates one', async () => {
    const { gateway, state } = setUp();
    for (const key of ['', KEY, DEMO_PASSWORD, DEMO_TOTP_CODE])
      expect(await error(gateway.startRecovery(contact, DEMO_PASSWORD, key))).toEqual(FAILED);
    // Nothing the demo publishes is any account's key, and no demo account has one.
    expect(Object.keys(DEMO_BINDINGS.signIn).join()).not.toMatch(/secret|key|recovery/i);
    const published = [DEMO_PASSWORD, DEMO_TOTP_CODE, DEMO_BINDINGS.signIn.workingCode, KEY, ''];
    for (const { identity } of DEMO_ACCOUNTS)
      for (const value of published)
        expect(state.secretKeyMatches(identity.userId, await demoSecretKeyDigest(value))).toBe(
          false,
        );
  });

  it('gives one identical refusal for every wrong input, whatever exists', async () => {
    const answers: AppError[] = [];
    const { gateway, createKey } = setUp();
    answers.push(await error(gateway.startRecovery(contact, DEMO_PASSWORD, KEY))); // no key
    await createKey();
    answers.push(await error(gateway.startRecovery(contact, 'wrong', KEY)));
    answers.push(await error(gateway.startRecovery(contact, DEMO_PASSWORD, 'WRONG')));
    answers.push(await error(gateway.startRecovery(contact, 'wrong', 'WRONG')));
    answers.push(
      await error(
        gateway.startRecovery({ kind: 'email', email: 'x@y.invalid' }, DEMO_PASSWORD, KEY),
      ),
    );
    answers.push(
      await error(
        gateway.startRecovery({ kind: 'phone', phone: '+21600000000' }, DEMO_PASSWORD, KEY),
      ),
    );
    answers.push(await error(gateway.completeRecovery('unknown', KEY)));
    for (const answer of answers) expect(answer).toEqual(FAILED);
  });

  it('is for the owner only: an operator with the right password and a key is refused the same way', async () => {
    const { gateway, createKey } = setUp();
    const operator = DEMO_BINDINGS.signIn.operators[0];
    if (!operator) throw new Error('no demo operator');
    await createKey(DEMO_OPERATOR_IDS.school);
    expect(
      await error(
        gateway.startRecovery({ kind: 'email', email: operator.identifier }, DEMO_PASSWORD, KEY),
      ),
    ).toEqual(FAILED);
  });

  it('a start changes no factor, session or key, and keeps only the digest of a token returned once', async () => {
    const { gateway, state, createKey, factors } = setUp();
    await createKey();
    const session = state.openSession(OWNER, null);
    state.signedIn.set(session);
    const before = factors();
    const started = await firstValueFrom(gateway.startRecovery(contact, DEMO_PASSWORD, KEY));
    expect(started.recoveryToken).toMatch(/^[0-9a-f]{64}$/);
    expect(Date.parse(started.availableAt)).toBe(now + 2 * 60_000);
    expect(factors()).toEqual(before);
    expect(state.sessionRevoked(session)).toBe(false);
    expect(state.secretKeyMatches(OWNER.userId, await demoSecretKeyDigest(KEY))).toBe(true);

    // Nothing the demo keeps, anywhere, contains the token or the key.
    const held = (value: unknown, seen = new Set<unknown>()): string => {
      if (typeof value === 'string') return value;
      if (typeof value !== 'object' || value === null || seen.has(value)) return '';
      seen.add(value);
      if (value instanceof Map)
        return [...value.entries()].map((entry) => held(entry, seen)).join('|');
      return Object.values(value)
        .map((v) => held(v, seen))
        .join('|');
    };
    for (const store of [held(state), held(TestBed.inject(DemoWorld))]) {
      expect(store).not.toContain(started.recoveryToken);
      expect(store).not.toContain(KEY);
    }
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(
      started.recoveryToken,
    );
    expect(location.href).not.toContain(started.recoveryToken);
    // There is no way to read it back.
    expect(
      Object.getOwnPropertyNames(MockAuthGateway.prototype).filter((name) => /recover/i.test(name)),
    ).toEqual(['startRecovery', 'completeRecovery', 'cancelRecovery']);
  });

  it('a later start replaces the earlier token', async () => {
    const { gateway, createKey } = setUp();
    await createKey();
    const first = await firstValueFrom(gateway.startRecovery(contact, DEMO_PASSWORD, KEY));
    const second = await firstValueFrom(gateway.startRecovery(contact, DEMO_PASSWORD, KEY));
    now += DEMO_RECOVERY.cooldownMs;
    expect(await error(gateway.completeRecovery(first.recoveryToken, KEY))).toEqual(FAILED);
    expect(await firstValueFrom(gateway.completeRecovery(second.recoveryToken, KEY))).toBeTruthy();
  });

  it('refuses completion before the cool-down in the command itself, changing nothing', async () => {
    const { gateway, state, createKey, factors } = setUp();
    await createKey();
    const session = state.openSession(OWNER, null);
    state.signedIn.set(session);
    const before = factors();
    const { recoveryToken } = await firstValueFrom(
      gateway.startRecovery(contact, DEMO_PASSWORD, KEY),
    );
    now += DEMO_RECOVERY.cooldownMs - 1;
    expect(await error(gateway.completeRecovery(recoveryToken, KEY))).toMatchObject({
      status: 403,
      code: 'recovery_not_available',
    });
    expect(factors()).toEqual(before);
    expect(state.signedIn()).toBe(session);
    expect(state.sessionRevoked(session)).toBe(false);
    // The request and the key survive the early attempt.
    now += 1;
    expect(await firstValueFrom(gateway.completeRecovery(recoveryToken, KEY))).toBeTruthy();
  });

  it('completion needs the right key too, and an expired request is refused', async () => {
    const { gateway, createKey, factors } = setUp();
    await createKey();
    const before = factors();
    const { recoveryToken } = await firstValueFrom(
      gateway.startRecovery(contact, DEMO_PASSWORD, KEY),
    );
    now += DEMO_RECOVERY.cooldownMs;
    expect(await error(gateway.completeRecovery(recoveryToken, 'WRONG'))).toEqual(FAILED);
    now += DEMO_RECOVERY.requestTtlMs;
    expect(await error(gateway.completeRecovery(recoveryToken, KEY))).toEqual(FAILED);
    expect(factors()).toEqual(before);
  });

  it('completion ends every factor, session, grant and challenge; spends key and token; opens no session', async () => {
    const { gateway, state, createKey } = setUp();
    await createKey();
    const session = state.openSession(OWNER, null);
    const other = state.openSession(OWNER, null);
    const restored = { identity: OWNER, businessIdentityId: null };
    state.signedIn.set(session);
    const grant = state.issueStepUp('platform.create', OWNER.userId, now + 3_600_000, 'totp');
    const challenge = state.issuePasskeyChallenge(
      'stepUp',
      'platform.create',
      session,
      now + 3_600_000,
    );
    const login = await firstValueFrom(gateway.login(OWNER.email ?? '', DEMO_PASSWORD));
    const { recoveryToken } = await firstValueFrom(
      gateway.startRecovery(contact, DEMO_PASSWORD, KEY),
    );
    now += DEMO_RECOVERY.cooldownMs;
    const answer = await firstValueFrom(gateway.completeRecovery(recoveryToken, KEY));

    // An enrollment token only: one opaque string, no session, no identity.
    expect(answer).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.enrollments.has(answer)).toBe(true);
    expect(state.signedIn()).toBeNull();
    expect(await error(gateway.me())).toMatchObject({ status: 401 });
    expect(state.ownerFactors.get(OWNER.userId)).toEqual([]);
    for (const ended of [session, other, restored]) expect(state.sessionRevoked(ended)).toBe(true);
    expect(state.checkStepUp(grant, 'platform.create', OWNER.userId, now)).toBe(false);
    expect(state.checkPasskeyChallenge(challenge, 'stepUp', 'platform.create', session, now)).toBe(
      false,
    );
    if (login.kind !== 'mfa_required') throw new Error('expected a second factor');
    expect(
      await error(
        gateway.verifyOwnerFactor(login.challenge.token, {
          method: 'totp',
          code: DEMO_TOTP_CODE,
        }),
      ),
    ).toMatchObject({ status: 404 });
    expect(state.signedIn()).toBeNull();
    // Neither the token nor the key works again.
    expect(await error(gateway.completeRecovery(recoveryToken, KEY))).toEqual(FAILED);
    expect(await error(gateway.startRecovery(contact, DEMO_PASSWORD, KEY))).toEqual(FAILED);
    // The password is unchanged, but it opens nothing without a new factor.
    expect(await state.passwordMatches(OWNER.userId, DEMO_PASSWORD)).toBe(true);
    expect(await firstValueFrom(gateway.login(OWNER.email ?? '', DEMO_PASSWORD))).toEqual({
      kind: 'recovery_required',
    });
  });

  it('the session follows only a new factor; afterwards sign-in asks for it again', async () => {
    const { gateway, state, createKey } = setUp();
    await createKey();
    const { recoveryToken } = await firstValueFrom(
      gateway.startRecovery(contact, DEMO_PASSWORD, KEY),
    );
    now += DEMO_RECOVERY.cooldownMs;
    const token = await firstValueFrom(gateway.completeRecovery(recoveryToken, KEY));
    const setup = await firstValueFrom(gateway.beginTotpEnrollment(token));
    expect(state.signedIn()).toBeNull();
    await error(gateway.confirmTotpEnrollment(token, setup.factorId, '000000'));
    expect(state.signedIn()).toBeNull();
    await firstValueFrom(gateway.confirmTotpEnrollment(token, setup.factorId, DEMO_TOTP_CODE));
    expect(await firstValueFrom(gateway.me())).toMatchObject({ userId: OWNER.userId });
    expect(state.signInMethods(OWNER.userId)).toEqual(['totp']);
    expect(await firstValueFrom(gateway.login(OWNER.email ?? '', DEMO_PASSWORD))).toMatchObject({
      kind: 'mfa_required',
      challenge: { methods: ['totp'] },
    });
    // The enrollment token was for that one setup.
    expect(await error(gateway.beginTotpEnrollment(token))).toMatchObject({ status: 401 });
  });

  it('the enrollment token expires', async () => {
    const { gateway, createKey } = setUp();
    await createKey();
    const { recoveryToken } = await firstValueFrom(
      gateway.startRecovery(contact, DEMO_PASSWORD, KEY),
    );
    now += DEMO_RECOVERY.cooldownMs;
    const token = await firstValueFrom(gateway.completeRecovery(recoveryToken, KEY));
    now += DEMO_RECOVERY.enrollmentTtlMs + 1;
    expect(await error(gateway.beginTotpEnrollment(token))).toMatchObject({ status: 401 });
  });

  it('cancelling needs the signed-in owner, and answers the same whether or not one was pending', async () => {
    const { gateway, state, createKey, factors } = setUp();
    await createKey();
    const { recoveryToken } = await firstValueFrom(
      gateway.startRecovery(contact, DEMO_PASSWORD, KEY),
    );
    expect(await error(gateway.cancelRecovery())).toMatchObject({ status: 401 });
    state.signedIn.set({
      identity: { userId: 'op', email: null, phone: null, adminTier: 'operator' },
      businessIdentityId: null,
    });
    expect(await error(gateway.cancelRecovery())).toMatchObject({ status: 403 });

    const session = state.openSession(OWNER, null);
    state.signedIn.set(session);
    const before = factors();
    const pending = await firstValueFrom(gateway.cancelRecovery());
    const none = await firstValueFrom(gateway.cancelRecovery());
    expect(pending).toBe(none);
    expect(factors()).toEqual(before);
    expect(state.sessionRevoked(session)).toBe(false);
    now += DEMO_RECOVERY.cooldownMs;
    expect(await error(gateway.completeRecovery(recoveryToken, KEY))).toEqual(FAILED);
  });

  it('limits attempts per contact before looking anything up', async () => {
    const unknown: OperatorIdentifier = { kind: 'email', email: 'nobody@x.invalid' };
    for (const who of [unknown, contact]) {
      TestBed.resetTestingModule();
      const fresh = setUp();
      await fresh.createKey();
      for (let i = 0; i < DEMO_RECOVERY.limits.identifier; i += 1)
        expect(await error(fresh.gateway.startRecovery(who, 'wrong', KEY))).toEqual(FAILED);
      expect(await error(fresh.gateway.startRecovery(who, DEMO_PASSWORD, KEY))).toMatchObject({
        status: 429,
      });
    }
  });

  it('outside demo builds the adapter refuses all three commands', async () => {
    const gateway: AuthGateway = new UnavailableAuthGateway();
    for (const answer of [
      gateway.startRecovery(contact, DEMO_PASSWORD, KEY),
      gateway.completeRecovery('token', KEY),
      gateway.cancelRecovery(),
    ])
      expect(await error(answer)).toMatchObject({ kind: 'unavailable' });
  });
});
