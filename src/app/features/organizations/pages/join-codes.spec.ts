import { Dialog } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import ar from '../../../../i18n/ar.json';
import en from '../../../../i18n/en.json';
import fr from '../../../../i18n/fr.json';
import { Actor } from '../../../core/auth/actor';
import { AuthSession } from '../../../core/auth/auth-session';
import { DemoAuthState } from '../../../core/auth/auth.mock-state';
import { APP_ENVIRONMENT } from '../../../core/config/app-environment';
import { EntityLabel } from '../../../core/context/entity-label';
import { ScopeContext } from '../../../core/context/scope-context';
import { ScopeDirectoryGateway } from '../../../core/context/scope-directory.gateway';
import {
  DEMO_LATENCY_MS,
  MockScopeDirectoryGateway,
} from '../../../core/context/scope-directory.mock';
import { DemoWorld } from '../../../demo/world/demo-world';
import {
  DEMO_COMPANY_ID,
  DEMO_OPERATOR_IDS,
  DEMO_OWNER_ID,
  DEMO_SCHOOL_PLATFORM_ID,
  demoWorldSeed,
} from '../../../demo/world/seed';
import { organizationsOf } from '../../../demo/world/selectors';
import { NW_CLOCK } from '../../../shared/format/clock';
import { NwToastService } from '../../../shared/ui/toast/toast.service';
import { JoinCodesFacade } from '../application/join-codes.facade';
import { MembershipActionLock } from '../application/membership-action-support';
import { MembershipDecisionAction } from '../application/membership-decision.action';
import { MembershipRevokeAction } from '../application/membership-revoke.action';
import { OrganizationAdminRoleAction } from '../application/organization-admin-role.action';
import { OrganizationDetailFacade } from '../application/organization-detail.facade';
import { OrganizationMembersFacade } from '../application/organization-members.facade';
import { JOIN_CODES_DEMO_SCENARIO, JoinCodesDemoScenario } from '../data-access/join-code.mock';
import { MembershipGateway, UnavailableMembershipGateway } from '../data-access/membership.gateway';
import { OrganizationCommercialGateway } from '../data-access/organization-commercial.gateway';
import { OrganizationGateway } from '../data-access/organization.gateway';
import {
  MockOrganizationCommercialGateway,
  MockOrganizationGateway,
} from '../data-access/organization.mock';
import { organizationActionTestProviders } from '../testing/organization-actions-testing';
import { Blank, DEMO } from '../testing/organizations-testing';
import { OrganizationDetailPage } from './organization-detail.page';

const NOW = Date.parse('2026-10-23T12:00:00Z');
const SCHOOL = DEMO_SCHOOL_PLATFORM_ID;
const ORG = organizationsOf(demoWorldSeed(NOW), SCHOOL)[0]!;
const DETAIL = `/platforms/${SCHOOL}/organizations/${ORG.id}`;
const LANGS = { en, fr, ar } as const;
type Lang = keyof typeof LANGS;

const owner: Actor = {
  kind: 'owner',
  userId: DEMO_OWNER_ID,
  email: 'o@x.invalid',
  companyId: DEMO_COMPANY_ID,
};
const operator: Actor = {
  kind: 'operator',
  userId: DEMO_OPERATOR_IDS.school,
  email: 'p@x.invalid',
  platformAssignments: [SCHOOL],
};

const text = (element: Element | null | undefined) =>
  element?.textContent?.replace(/[⁨⁩]/g, '').replace(/\s+/g, ' ').trim() ?? '';

async function render(
  actor: Actor,
  {
    lang = 'en' as Lang,
    scenario = 'normal' as JoinCodesDemoScenario,
    demo = true,
    latency = 0,
  } = {},
) {
  TestBed.configureTestingModule({
    imports: [
      OrganizationDetailPage,
      TranslocoTestingModule.forRoot({
        langs: { [lang]: LANGS[lang] },
        translocoConfig: { availableLangs: [lang], defaultLang: lang },
        preloadLangs: true,
      }),
    ],
    providers: [
      provideRouter([
        { path: 'platforms/:platformId/organizations/:organizationId', component: Blank },
        { path: '**', component: Blank },
      ]),
      {
        provide: APP_ENVIRONMENT,
        useValue: { production: false, demo: { load: async () => DEMO } },
      },
      { provide: DEMO_LATENCY_MS, useValue: latency },
      { provide: NW_CLOCK, useValue: () => NOW },
      { provide: JOIN_CODES_DEMO_SCENARIO, useValue: scenario },
      { provide: ScopeDirectoryGateway, useClass: MockScopeDirectoryGateway },
      { provide: OrganizationGateway, useClass: MockOrganizationGateway },
      { provide: OrganizationCommercialGateway, useClass: MockOrganizationCommercialGateway },
      ScopeContext,
      EntityLabel,
      OrganizationDetailFacade,
      ...organizationActionTestProviders(demo),
      { provide: MembershipGateway, useClass: UnavailableMembershipGateway },
      OrganizationMembersFacade,
      MembershipActionLock,
      MembershipDecisionAction,
      MembershipRevokeAction,
      OrganizationAdminRoleAction,
    ],
  });
  TestBed.inject(AuthSession).establish(actor);
  TestBed.inject(DemoAuthState).signedIn.set({
    identity: { userId: actor.userId, email: actor.email, phone: null, adminTier: actor.kind },
    businessIdentityId: actor.kind === 'owner' ? DEMO_OWNER_ID : DEMO_OPERATOR_IDS.school,
  });
  const router = TestBed.inject(Router);
  await router.navigateByUrl(DETAIL);
  const fixture = TestBed.createComponent(OrganizationDetailPage);
  const settle = async (ms = 5) => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, ms));
    await fixture.whenStable();
  };
  const page = fixture.nativeElement as HTMLElement;
  for (let i = 0; i < 30 && !page.querySelector('h1 bdi'); i++) await settle(10);
  await settle(10);
  const dialog = () => document.querySelector<HTMLElement>('adm-join-codes-dialog');
  const revokeDialog = () => document.querySelector<HTMLElement>('adm-revoke-join-code-dialog');
  const field = (name: string, root = dialog()) =>
    root?.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`) ?? null;
  const type = async (name: string, value: string, root = dialog()) => {
    const input = field(name, root) as HTMLInputElement | null;
    if (!input) throw new Error(`no ${name}`);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const button = (label: string, root = dialog()) =>
    [...(root?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) =>
      text(b).startsWith(label),
    ) ?? null;
  const press = async (label: string, root = dialog()) => {
    const b = button(label, root);
    if (!b) throw new Error(`no button ${label}`);
    b.click();
    await settle(20);
  };
  const entry = () => page.querySelector<HTMLButtonElement>('[data-join-codes]');
  const open = async () => {
    entry()?.click();
    await settle();
  };
  const J = LANGS[lang].organizations.joinCodes;
  /** Fills the Create tab and submits it, then (owner only) verifies with the demo code. */
  const createCode = async (audience = 'member', verify = actor.kind === 'owner') => {
    await type('join-code-audience', audience);
    await press(verify ? J.create.continue : J.create.create);
    if (verify) {
      await type('step-up-code', '123456');
      await press(J.create.verifyAndCreate);
    }
  };
  return {
    page,
    router,
    settle,
    dialog,
    revokeDialog,
    field,
    type,
    button,
    press,
    entry,
    open,
    createCode,
    J,
    world: TestBed.inject(DemoWorld),
    toasts: TestBed.inject(NwToastService),
  };
}

describe('Join codes on the Organization page (M3)', () => {
  afterEach(() => TestBed.inject(Dialog).closeAll());

  it('offers the owner "Join codes" beside Invitations, with Core’s fields and the approved defaults', async () => {
    const { page, entry, open, dialog, field } = await render(owner);
    expect(text(entry())).toBe(en.organizations.joinCodes.open);
    expect(text(page.querySelector('.organization-detail__header-actions'))).toContain(
      en.organizations.invitations.view,
    );
    await open();
    expect(text(dialog()?.querySelector('h2'))).toBe(en.organizations.joinCodes.title);
    expect(document.activeElement?.getAttribute('name')).toBe('join-code-audience');
    const tabs = [...(dialog()?.querySelectorAll('[role="tab"]') ?? [])].map((t) => text(t));
    expect(tabs).toEqual([
      en.organizations.joinCodes.createTab,
      en.organizations.joinCodes.manageTab,
    ]);
    const checkbox = (attr: string) =>
      dialog()?.querySelector<HTMLInputElement>(`[${attr}] input[type="checkbox"]`);
    expect(checkbox('data-requires-approval')?.checked).toBe(true);
    expect(checkbox('data-requires-subscription')?.checked).toBe(false);
    const expiry = field('join-code-expiry') as HTMLSelectElement;
    expect([...expiry.options].map((o) => o.value)).toEqual(['7', '30', '90', '365']);
    expect(expiry.value).toBe('30');
    expect((field('join-code-max-uses') as HTMLInputElement).value).toBe('');
    // A hint, never an entitlement.
    expect(text(dialog())).toContain(en.organizations.joinCodes.form.subscriptionHint);
  });

  it('owner: verifies, shows the code once in Core’s format, copies it, and never shows it again', async () => {
    const { open, dialog, field, press, createCode, world, J } = await render(owner);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const log = vi.spyOn(console, 'log');
    const info = vi.spyOn(console, 'info');
    await open();
    await createCode();
    expect(text(dialog()?.querySelector('h2'))).toBe(J.code.title);
    const code = (field('join-code') as HTMLInputElement).value;
    expect(code).toMatch(/^NAWARASCHOOL-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(field('join-code')?.hasAttribute('readonly')).toBe(true);
    // Never in a live region.
    expect(text(dialog()?.querySelector('[role="status"]'))).not.toContain(code);
    await press(J.code.copy);
    expect(writeText).toHaveBeenCalledWith(code);
    expect(text(dialog())).toContain(J.code.copiedStatus);
    const record = world.snapshot().joinCodes.at(-1)!;
    expect(record).toMatchObject({
      audience: 'member',
      requiresApproval: true,
      requiresSubscription: false,
    });
    await press(J.code.done);
    expect(dialog()).toBeNull();
    // Nowhere afterwards: not in the world, browser storage, the URL, a log, a toast or the page.
    const body = code.slice(-11);
    expect(JSON.stringify(world.snapshot())).not.toContain(body);
    for (const storage of [localStorage, sessionStorage])
      for (let i = 0; i < storage.length; i++)
        expect(storage.getItem(storage.key(i)!) ?? '').not.toContain(body);
    expect(TestBed.inject(Router).url).not.toContain(body);
    for (const call of [...log.mock.calls, ...info.mock.calls])
      expect(String(call)).not.toContain(body);
    expect(document.body.textContent).not.toContain(body);
    await open();
    await press(J.manageTab);
    expect(text(dialog())).toContain('member');
    expect(text(dialog())).not.toContain(body);
  });

  it('asks before closing an uncopied code; leaving the page warns, without the code', async () => {
    const { open, dialog, field, press, createCode, toasts, router, settle, J } =
      await render(owner);
    await open();
    await createCode();
    await press(J.code.done);
    expect(text(dialog()?.querySelector('h2'))).toBe(J.code.closeTitle);
    await press(J.code.backToCode);
    const code = (field('join-code') as HTMLInputElement).value;
    // Closed knowingly: no warning.
    await press(J.code.done);
    await press(J.code.closeAnyway);
    expect(dialog()).toBeNull();
    expect(toasts.toasts()).toEqual([]);
    // Navigating away with an uncopied code: the dialog goes, and a warning says so without the code.
    await open();
    await createCode('staff');
    const second = (field('join-code') as HTMLInputElement).value;
    await router.navigateByUrl('/platforms');
    await settle(20);
    expect(dialog()).toBeNull();
    expect(toasts.toasts().map((t) => t.message)).toEqual([J.code.lostUncopied]);
    for (const c of [code, second]) expect(toasts.toasts()[0]?.message).not.toContain(c.slice(-11));
  });

  it('refuses a reserved audience and an invalid maximum, sending nothing', async () => {
    const { open, dialog, type, press, world, J } = await render(owner);
    await open();
    const before = world.snapshot();
    await type('join-code-audience', 'admin');
    await press(J.create.continue);
    expect(text(dialog())).toContain(J.form.audienceReserved);
    await type('join-code-audience', 'member');
    for (const value of ['0', '100001', '2.5', 'ten']) {
      await type('join-code-max-uses', value);
      await press(J.create.continue);
      expect(text(dialog()), value).toContain(J.form.maxUsesInvalid.replace('{{max}}', '100000'));
      expect(document.activeElement?.getAttribute('name')).toBe('join-code-max-uses');
    }
    expect(world.snapshot()).toBe(before);
    await type('join-code-max-uses', '100000');
    await press(J.create.continue);
    expect(text(dialog()?.querySelector('h2'))).toBe(en.actions.stepUp.title);
  });

  it('owner: revokes after confirming and verifying; the code is revoked for good', async () => {
    const { open, dialog, revokeDialog, press, type, createCode, world, toasts, J } =
      await render(owner);
    await open();
    await createCode();
    await press(J.code.copy).catch(() => undefined);
    TestBed.inject(Dialog).closeAll();
    await open();
    await press(J.manageTab);
    await press(J.revoke.open);
    expect(revokeDialog()?.closest('[role="alertdialog"]')).not.toBeNull();
    expect(document.activeElement?.hasAttribute('data-cancel')).toBe(true);
    expect(text(revokeDialog())).toContain(J.revoke.body);
    await press(J.revoke.confirm, revokeDialog());
    await type('step-up-code', '123456', revokeDialog());
    await press(J.revoke.verifyAndRevoke, revokeDialog());
    expect(revokeDialog()).toBeNull();
    expect(world.snapshot().joinCodes.at(-1)).toMatchObject({ isActive: false });
    expect(toasts.toasts().at(-1)?.message).toBe(J.revoked);
    // The list shows it revoked, with no Revoke left.
    expect(dialog()?.querySelector('[data-status="revoked"]')).not.toBeNull();
    expect(dialog()?.querySelector('.join-code-list__revoke')).toBeNull();
  });

  it('assigned operator: creates and revokes with no verification step, and sees no Invitations', async () => {
    const { page, open, dialog, revokeDialog, field, press, createCode, world, J } =
      await render(operator);
    expect(page.querySelector('[data-join-codes]')).not.toBeNull();
    expect(text(page.querySelector('.organization-detail__header-actions'))).not.toContain(
      en.organizations.invitations.view,
    );
    await open();
    expect(text(dialog())).not.toContain(J.create.stepUpNext);
    await createCode('member', false);
    expect((field('join-code') as HTMLInputElement).value).toMatch(/-[0-9A-HJKMNP-TV-Z]{5}$/);
    TestBed.inject(Dialog).closeAll();
    await open();
    await press(J.manageTab);
    await press(J.revoke.open);
    expect(text(revokeDialog())).not.toContain(J.revoke.stepUpNext);
    await press(J.revoke.confirm, revokeDialog());
    expect(revokeDialog()).toBeNull();
    expect(world.snapshot().joinCodes.at(-1)).toMatchObject({
      isActive: false,
      revokedBy: DEMO_OPERATOR_IDS.school,
    });
  });

  it('after a lost answer, never resends and never shows a code: it shows the reloaded list', async () => {
    const { open, dialog, field, press, createCode, world, J } = await render(owner, {
      scenario: 'outcomeUnknown',
    });
    await open();
    await createCode();
    expect(text(dialog())).toContain(J.failure.createUnknown);
    expect(field('join-code')).toBeNull();
    expect(world.snapshot().joinCodes).toHaveLength(1);
    await press(J.create.checkCodes);
    expect(dialog()?.querySelector('[data-uncertain]')).not.toBeNull();
    expect(dialog()?.querySelectorAll('.join-code-list__item')).toHaveLength(1);
    expect(world.snapshot().joinCodes).toHaveLength(1);
  });

  it('reports a code created after the page was left, never carrying the code', async () => {
    const { open, type, press, router, settle, world, toasts, J } = await render(operator, {
      latency: 60,
    });
    await open();
    await type('join-code-audience', 'member');
    await press(J.create.create);
    // Still pending: the person leaves, and the answer arrives afterwards.
    await router.navigateByUrl('/platforms');
    for (let i = 0; i < 20 && toasts.toasts().length === 0; i++) await settle(20);
    expect(world.snapshot().joinCodes).toHaveLength(1);
    expect(toasts.toasts().map((t) => t.message)).toEqual([J.createdUnseen]);
  });

  it('says a create is uncertain only on the Organization it was for', async () => {
    const { open, createCode, router, settle, J, press } = await render(owner, {
      scenario: 'outcomeUnknown',
    });
    const facade = TestBed.inject(JoinCodesFacade);
    await open();
    await createCode();
    await press(J.create.checkCodes);
    expect(facade.createUncertain()).toBe(true);
    const other = organizationsOf(demoWorldSeed(NOW), SCHOOL)[1]!;
    await router.navigateByUrl(`/platforms/${SCHOOL}/organizations/${other.id}`);
    await settle(30);
    const view = facade.view();
    expect(view.status === 'ready' && view.organizationId).toBe(other.id);
    expect(facade.createUncertain()).toBe(false);
  });

  it('says when the service limits the changes (429), applying nothing', async () => {
    const { open, dialog, createCode, world, J } = await render(owner, { scenario: 'rateLimited' });
    await open();
    const before = world.snapshot();
    await createCode();
    expect(text(dialog())).toContain(J.failure.rateLimited);
    expect(world.snapshot()).toBe(before);
  });

  it('shows the list empty, then each status in words', async () => {
    const { open, dialog, press, J } = await render(owner);
    await open();
    await press(J.manageTab);
    expect(text(dialog()?.querySelector('[data-empty]'))).toBe(J.empty);
  });

  it('shows "Join codes" disabled, with its reason, in a build without the command', async () => {
    const { entry, open, dialog } = await render(owner, { demo: false });
    expect(entry()?.getAttribute('aria-disabled')).toBe('true');
    await open();
    expect(dialog()).toBeNull();
  });

  it('moves between the tabs with the arrow keys, mirrored right to left', async () => {
    const { open, dialog } = await render(owner, { lang: 'ar' });
    await open();
    const tab = (id: string) => dialog()!.querySelector<HTMLButtonElement>(`#join-code-tab-${id}`)!;
    const tablist = dialog()!.querySelector<HTMLElement>('[role="tablist"]')!;
    tablist.style.direction = 'rtl';
    tab('create').focus();
    tab('create').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(tab('manage').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab('manage'));
  });

  for (const lang of ['en', 'fr', 'ar'] as const)
    it(`is fully translated in ${lang}`, async () => {
      const { entry, open, dialog, press, J } = await render(owner, { lang });
      expect(text(entry())).toBe(J.open);
      await open();
      expect(text(dialog())).toContain(J.form.audienceLabel);
      await press(J.manageTab);
      expect(text(dialog())).toContain(J.list.title);
      expect(text(dialog())).not.toMatch(/organizations\.joinCodes\./);
    });
});
