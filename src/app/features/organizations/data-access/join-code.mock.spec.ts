import { TestBed } from '@angular/core/testing';
import { Observable, firstValueFrom } from 'rxjs';
import { DemoAuthState } from '../../../core/auth/auth.mock-state';
import { MockStepUpGateway } from '../../../core/auth/step-up.mock';
import { allowsFactor, purposeRule } from '../../../core/authorization/purpose-registry';
import { DEMO_LATENCY_MS } from '../../../core/context/scope-directory.mock';
import { OrganizationId, companyId, platformId } from '../../../core/context/scope.model';
import { AppError } from '../../../core/errors/app-error';
import {
  joinCodeStatusOf,
  normaliseJoinCodeCreate,
} from '../../../demo/world/commands/join-code.commands';
import { DemoWorld } from '../../../demo/world/demo-world';
import { AdminIdentityId } from '../../../demo/world/records';
import {
  DEMO_DRIVE_PLATFORM_ID,
  DEMO_OPERATOR_IDS,
  DEMO_OWNER_ID,
  DEMO_SCHOOL_PLATFORM_ID,
  demoWorldSeed,
} from '../../../demo/world/seed';
import { organizationsOf } from '../../../demo/world/selectors';
import { NW_CLOCK } from '../../../shared/format/clock';
import { CreateJoinCodeRequest } from '../domain/join-code.model';
import {
  JOIN_CODES_DEMO_SCENARIO,
  JOIN_CODE_MANAGE_LIMIT,
  JoinCodesDemoScenario,
  MockJoinCodeGateway,
  generateDemoJoinCode,
} from './join-code.mock';

const NOW = Date.parse('2026-10-23T12:00:00Z');
const DAY = 86_400_000;
const seed = demoWorldSeed(NOW);
const SCHOOL_ORG = organizationsOf(seed, DEMO_SCHOOL_PLATFORM_ID)[0]!.id;
const DRIVE_ORG = organizationsOf(seed, DEMO_DRIVE_PLATFORM_ID)[0]!.id;
const REQUEST: CreateJoinCodeRequest = {
  audience: 'member',
  requiresApproval: true,
  requiresSubscription: false,
  expiresInDays: 30,
};
/** Core's join-code format: an optional prefix, then two groups of five Crockford base-32 characters. */
const JOIN_CODE = /^(?:[A-Z0-9]{1,12}-)?[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/;

function setUp(
  identity: AdminIdentityId = DEMO_OWNER_ID,
  tier: 'owner' | 'operator' = 'owner',
  scenario: JoinCodesDemoScenario = 'normal',
  now: () => number = () => NOW,
) {
  TestBed.configureTestingModule({
    providers: [
      { provide: DEMO_LATENCY_MS, useValue: 0 },
      { provide: NW_CLOCK, useValue: now },
      { provide: JOIN_CODES_DEMO_SCENARIO, useValue: scenario },
      MockJoinCodeGateway,
      MockStepUpGateway,
    ],
  });
  const auth = TestBed.inject(DemoAuthState);
  auth.signedIn.set({
    identity: { userId: identity, email: null, phone: null, adminTier: tier },
    businessIdentityId: identity,
  });
  const gateway = TestBed.inject(MockJoinCodeGateway);
  const grant = async (purpose: 'join_code.create' | 'join_code.revoke') =>
    (
      await firstValueFrom(
        TestBed.inject(MockStepUpGateway).obtain(purpose, { method: 'totp', code: '123456' }),
      )
    ).token;
  const create = async (
    org: OrganizationId = SCHOOL_ORG,
    request = REQUEST,
    token?: string | null,
  ) =>
    firstValueFrom(
      gateway.create(org, request, {
        stepUpToken:
          token === undefined ? (tier === 'owner' ? await grant('join_code.create') : null) : token,
      }),
    );
  const revoke = async (codeId: string, org: OrganizationId = SCHOOL_ORG, token?: string | null) =>
    firstValueFrom(
      gateway.revoke(org, codeId, {
        stepUpToken:
          token === undefined ? (tier === 'owner' ? await grant('join_code.revoke') : null) : token,
      }),
    );
  const list = (org: OrganizationId = SCHOOL_ORG) => firstValueFrom(gateway.list(org));
  return { gateway, grant, create, revoke, list, auth, world: TestBed.inject(DemoWorld) };
}

async function error(answer: Promise<unknown> | Observable<unknown>): Promise<AppError> {
  try {
    await (answer instanceof Observable ? firstValueFrom(answer) : answer);
  } catch (e: unknown) {
    return e as AppError;
  }
  throw new Error('expected an error');
}

describe('Join-code contract (M3, Core b1baacc)', () => {
  it('validates exactly Core’s DTO: audience, the two booleans, expiry 1–365 and uses 1–100,000', () => {
    expect(normaliseJoinCodeCreate(REQUEST)).toEqual({ ...REQUEST, maxUses: null });
    // Core's defaults: 30 days, unlimited uses.
    expect(
      normaliseJoinCodeCreate({
        audience: 'staff',
        requiresApproval: false,
        requiresSubscription: true,
      }),
    ).toEqual({
      audience: 'staff',
      requiresApproval: false,
      requiresSubscription: true,
      expiresInDays: 30,
      maxUses: null,
    });
    for (const [field, value] of [
      ['audience', 'admin'],
      ['audience', 'Member'],
      ['audience', ''],
      ['audience', 'a'.repeat(33)],
      ['requiresApproval', undefined],
      ['requiresSubscription', 'yes'],
      ['expiresInDays', 0],
      ['expiresInDays', 366],
      ['expiresInDays', 1.5],
      ['maxUses', 0],
      ['maxUses', 100_001],
      ['code', 'ABCDE-FGHJK'],
    ] as const)
      expect(
        normaliseJoinCodeCreate({ ...REQUEST, [field]: value }),
        `${field}=${String(value)}`,
      ).toMatchObject({
        kind: 'validation',
        status: 400,
      });
    expect(
      normaliseJoinCodeCreate({ ...REQUEST, expiresInDays: 365, maxUses: 100_000 }),
    ).toMatchObject({
      expiresInDays: 365,
      maxUses: 100_000,
    });
  });

  it('derives the status in Core’s order: inactive (revoked), then expired, then used up', () => {
    const base = {
      isActive: true,
      expiresAt: new Date(NOW + DAY).toISOString(),
      maxUses: 2,
      usedCount: 0,
    };
    expect(joinCodeStatusOf(base, NOW)).toBe('active');
    expect(joinCodeStatusOf({ ...base, usedCount: 2 }, NOW)).toBe('exhausted');
    expect(
      joinCodeStatusOf({ ...base, usedCount: 2, expiresAt: new Date(NOW).toISOString() }, NOW),
    ).toBe('expired');
    expect(
      joinCodeStatusOf(
        { ...base, isActive: false, usedCount: 2, expiresAt: new Date(NOW - DAY).toISOString() },
        NOW,
      ),
    ).toBe('revoked');
    expect(joinCodeStatusOf({ ...base, maxUses: null, usedCount: 9 }, NOW)).toBe('active');
  });

  it('keeps Core’s factors for the two purposes (any factor, the secret key included)', () => {
    for (const purpose of ['join_code.create', 'join_code.revoke'] as const) {
      expect(purposeRule(purpose).factors).toEqual(['totp', 'webauthn', 'secret_key']);
      expect(allowsFactor(purpose, 'secret_key')).toBe(true);
    }
  });

  it('generates Core’s format, with the Platform key as a cosmetic prefix, never the invitation format', () => {
    expect(generateDemoJoinCode('nawara-school')).toMatch(
      /^NAWARASCHOOL-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/,
    );
    expect(generateDemoJoinCode(null)).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(generateDemoJoinCode(null)).not.toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  });
});

describe('MockJoinCodeGateway (M3, demo world)', () => {
  it('lets the owner create with a join_code.create step-up: metadata stored, the code answered once', async () => {
    const { create, list, world } = setUp();
    const created = await create();
    expect(created).toMatchObject({
      audience: 'member',
      requiresApproval: true,
      requiresSubscription: false,
      maxUses: null,
      usedCount: 0,
      expiresAt: new Date(NOW + 30 * DAY).toISOString(),
    });
    expect(created.code).toMatch(JOIN_CODE);
    expect(created.code.startsWith('NAWARASCHOOL-')).toBe(true);
    const record = world.snapshot().joinCodes.find((c) => c.id === created.id)!;
    expect(Object.keys(record).sort()).toEqual(
      [
        'audience',
        'createdAt',
        'createdBy',
        'expiresAt',
        'id',
        'isActive',
        'maxUses',
        'organizationId',
        'platformId',
        'requiresApproval',
        'requiresSubscription',
        'revokedAt',
        'revokedBy',
        'usedCount',
      ].sort(),
    );
    // The code is nowhere: not in any table (activity included), and the list carries metadata only.
    const body = created.code.slice(-11);
    expect(JSON.stringify(world.snapshot())).not.toContain(body);
    expect(world.snapshot().activity.at(-1)).toMatchObject({
      action: 'join_code.created',
      organizationId: SCHOOL_ORG,
    });
    const listed = await list();
    expect(listed.codes).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(body);
    expect(listed.codes[0]).toMatchObject({ id: created.id, status: 'active', isActive: true });
  });

  it('refuses the owner without a live step-up of the exact purpose, and spends it only on commit', async () => {
    const { create, grant, world } = setUp();
    const before = world.snapshot();
    expect(await error(create(SCHOOL_ORG, REQUEST, null))).toMatchObject({
      status: 403,
      code: 'step_up_required',
    });
    expect(await error(create(SCHOOL_ORG, REQUEST, await grant('join_code.revoke')))).toMatchObject(
      {
        code: 'step_up_required',
      },
    );
    expect(world.snapshot()).toBe(before);
    const token = await grant('join_code.create');
    await create(SCHOOL_ORG, REQUEST, token);
    expect(await error(create(SCHOOL_ORG, REQUEST, token))).toMatchObject({
      code: 'step_up_required',
    });
  });

  it('lets an assigned operator create and revoke with no step-up', async () => {
    const { create, revoke, list, world } = setUp(DEMO_OPERATOR_IDS.school, 'operator');
    const created = await create();
    expect(created.code).toMatch(JOIN_CODE);
    expect(world.snapshot().joinCodes.at(-1)).toMatchObject({
      createdBy: DEMO_OPERATOR_IDS.school,
      organizationId: SCHOOL_ORG,
    });
    await revoke(created.id);
    expect((await list()).codes[0]).toMatchObject({ status: 'revoked', isActive: false });
  });

  it('answers one collapsed 404 to an operator outside the Platform, an unassigned operator and an unknown Organization', async () => {
    const assigned = setUp(DEMO_OPERATOR_IDS.school, 'operator');
    const before = assigned.world.snapshot();
    for (const answer of [assigned.create(DRIVE_ORG), assigned.list(DRIVE_ORG)])
      expect(await error(answer)).toMatchObject({ status: 404, code: 'not_found' });
    expect(assigned.world.snapshot()).toBe(before);
    TestBed.resetTestingModule();
    const unassigned = setUp(DEMO_OPERATOR_IDS.unassigned, 'operator');
    expect(await error(unassigned.create())).toMatchObject({ status: 404 });
    expect(await error(unassigned.list())).toMatchObject({ status: 404 });
    TestBed.resetTestingModule();
    const owner = setUp();
    expect(
      await error(owner.list('00000000-0000-4000-8000-000000000000' as OrganizationId)),
    ).toMatchObject({ status: 404 });
  });

  it('never reaches another Company’s Organization', async () => {
    const { create, list, world } = setUp();
    const foreignPlatform = platformId('9e9e9e9e-0000-4000-8000-000000000001');
    const foreignOrg = '9e9e9e9e-0000-4000-8000-0000000000a1' as OrganizationId;
    world.commit((tables) => ({
      ok: true,
      result: null,
      world: {
        ...tables,
        platforms: [
          ...tables.platforms,
          {
            id: foreignPlatform,
            companyId: companyId('9e9e9e9e-0000-4000-8000-0000000000c0'),
            name: 'Elsewhere',
            key: null,
            product: null,
          },
        ],
        organizations: [
          ...tables.organizations,
          { ...tables.organizations[0]!, id: foreignOrg, platformId: foreignPlatform },
        ],
      },
    }));
    const before = world.snapshot();
    expect(await error(create(foreignOrg))).toMatchObject({ status: 404 });
    expect(await error(list(foreignOrg))).toMatchObject({ status: 404 });
    expect(world.snapshot()).toBe(before);
  });

  it('revokes for good: a second revoke is 404 and does not spend the step-up', async () => {
    const { create, revoke, grant, list, world } = setUp();
    const created = await create();
    await revoke(created.id);
    expect(world.snapshot().activity.at(-1)).toMatchObject({ action: 'join_code.revoked' });
    const token = await grant('join_code.revoke');
    expect(await error(revoke(created.id, SCHOOL_ORG, token))).toMatchObject({ status: 404 });
    // The refused revoke did not spend it: the same token still works for another code.
    const other = await create();
    await revoke(other.id, SCHOOL_ORG, token);
    expect((await list()).codes.map((c) => c.status)).toEqual(['revoked', 'revoked']);
  });

  it('keeps an expired code listed as expired, and still revocable', async () => {
    let now = NOW;
    const { create, revoke, list } = setUp(DEMO_OWNER_ID, 'owner', 'normal', () => now);
    const created = await create(SCHOOL_ORG, { ...REQUEST, expiresInDays: 7 });
    now = NOW + 8 * DAY;
    expect((await list()).codes[0]?.status).toBe('expired');
    await revoke(created.id);
    expect((await list()).codes[0]?.status).toBe('revoked');
  });

  it('limits creates and revokes to Core’s 30 per hour per actor, every attempt counting', async () => {
    const { create, world } = setUp(DEMO_OPERATOR_IDS.school, 'operator');
    for (let i = 0; i < JOIN_CODE_MANAGE_LIMIT.limit; i++) await create();
    const before = world.snapshot();
    expect(await error(create())).toMatchObject({ status: 429, kind: 'rate_limited' });
    expect(world.snapshot()).toBe(before);
  });

  it('simulates an outage and a lost answer: the lost create is applied once and never replayed', async () => {
    const down = setUp(DEMO_OWNER_ID, 'owner', 'unavailable');
    const before = down.world.snapshot();
    expect(await error(down.create())).toMatchObject({ status: 503 });
    expect(down.world.snapshot()).toBe(before);
    TestBed.resetTestingModule();
    const lost = setUp(DEMO_OWNER_ID, 'owner', 'outcomeUnknown');
    expect((await error(lost.create())).kind).toBe('network');
    expect(lost.world.snapshot().joinCodes).toHaveLength(1);
    expect((await lost.list()).codes).toHaveLength(1);
  });

  it('records no use: Admin administers codes, it never redeems one', async () => {
    const { create, world } = setUp();
    const before = world.snapshot();
    await create(SCHOOL_ORG, { ...REQUEST, maxUses: 5 });
    expect(world.snapshot().joinCodes.every((c) => c.usedCount === 0)).toBe(true);
    expect(world.snapshot().memberships).toBe(before.memberships);
    expect(world.snapshot().members).toBe(before.members);
  });
});

describe('Join codes in the demo world (security, carried over from the WP-4.4 boundary)', () => {
  it('seeds no join code, and no record holds a code value', () => {
    expect(seed.joinCodes).toEqual([]);
    for (const [table, records] of Object.entries(seed))
      expect(JSON.stringify(records), table).not.toMatch(
        /\b[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}\b/,
      );
  });

  it('memberships keep only Core’s opaque audience label, never a code or a code id', () => {
    for (const membership of seed.memberships)
      expect(
        Object.keys(membership).filter((k) => /code/i.test(k)),
        membership.id,
      ).toEqual([]);
  });
});
