import { TestBed } from '@angular/core/testing';
import ar from '../../../../i18n/ar.json';
import en from '../../../../i18n/en.json';
import fr from '../../../../i18n/fr.json';
import {
  OWN,
  PRODUCTION,
  caseReady,
  operator,
  setUp,
  text,
} from '../../assistance/testing/assistance-routed-testing';

const f = en.financialCases;
const listReady = (root: () => HTMLElement) => () =>
  root().querySelector(
    'adm-financial-cases-page [data-case], adm-financial-cases-page [data-no-match], adm-financial-cases-page [data-empty], adm-financial-cases-page nw-data-state:not([state="loading"])',
  ) !== null;
const detailReady = (root: () => HTMLElement) => () =>
  root().querySelector(
    'adm-financial-case-page [data-identity], adm-financial-case-page nw-data-state:not([state="loading"])',
  ) !== null;
const ids = (root: () => HTMLElement) =>
  [...root().querySelectorAll('adm-financial-cases-page tr[data-case]')].map((r) =>
    r.getAttribute('data-case'),
  );

describe('Financial cases directory (M3, owner, demo build)', () => {
  it('lists the cases with their type, own status, Organization, Platform and request, and no action', async () => {
    const { go, root } = await setUp();
    await go('/billing/cases', listReady(root));
    expect(text(root().querySelector('h1'))).toBe(f.title);
    expect(ids(root)).toEqual([
      'reconciliation-case-1',
      'reconciliation-case-2',
      'payment-dispute-1',
      'payment-dispute-2',
      'refund-case-1',
      'refund-case-2',
    ]);
    const lost = root().querySelector('tr[data-case="payment-dispute-2"]')!;
    expect(text(lost)).toContain(f.kind.dispute);
    expect(text(lost)).toContain(f.status.lost);
    expect(lost.querySelector('a[href^="/platforms/"]')).not.toBeNull();
    expect(lost.querySelector('a[href="/billing/cases/dispute/payment-dispute-2"]')).not.toBeNull();
    expect(text(root().querySelector('tr[data-case="reconciliation-case-2"]'))).toContain(
      'refund_fact_unallocated',
    );
    // Read only: no command anywhere on the page (the filters are selects and a search field).
    const page = root().querySelector('adm-financial-cases-page')!;
    expect(page.querySelectorAll('button')).toHaveLength(0);
    expect(text(page)).toContain(f.readOnly);
    // Each row is labelled for the narrow-screen card layout.
    expect(lost.querySelectorAll('[data-label]')).toHaveLength(6);
  });

  it('restores the filters from the URL and writes each change back, dropping a status the kind does not have', async () => {
    const { go, root, router, until } = await setUp();
    await go('/billing/cases?kind=dispute&status=lost', listReady(root));
    expect(ids(root)).toEqual(['payment-dispute-2']);
    const select = (name: string) =>
      root().querySelector<HTMLSelectElement>(`adm-financial-cases-page select[name="${name}"]`)!;
    expect(select('kind').value).toBe('dispute');
    expect(select('status').value).toBe('lost');
    expect([...select('status').options].map((o) => o.value)).toEqual(['', 'open', 'won', 'lost']);
    select('kind').value = 'refund';
    select('kind').dispatchEvent(new Event('change'));
    await until(() => router.url.includes('kind=refund'));
    expect(router.url).not.toContain('status=');
    expect(ids(root)).toEqual(['refund-case-1', 'refund-case-2']);
    // Any kind: only "open", the one status every kind has.
    await go('/billing/cases?status=open', listReady(root));
    expect([...select('status').options].map((o) => o.value)).toEqual(['', 'open']);
    expect(ids(root)).not.toContain('payment-dispute-2');
    // A status of another kind is never re-interpreted: it is ignored.
    await go('/billing/cases?kind=refund&status=won', listReady(root));
    expect(select('status').value).toBe('');
  });

  it('searches by case, payment request or Organization, and offers a way out of an empty result', async () => {
    const { go, root, click } = await setUp();
    await go('/billing/cases?q=payment-request-7', listReady(root));
    expect(ids(root)).toEqual(['reconciliation-case-2', 'refund-case-2']);
    await go('/billing/cases?q=nothing-matches', listReady(root));
    expect(text(root().querySelector('[data-no-match]'))).toContain(f.list.noMatch);
    await click('[data-no-match] button', () => ids(root).length === 6);
  });

  it('keeps the filters when a case is opened and its "All financial cases" link is followed', async () => {
    const { go, root, router, click } = await setUp();
    await go('/billing/cases?kind=dispute&status=lost', listReady(root));
    await click('tr[data-case="payment-dispute-2"] th a', detailReady(root));
    expect(text(root().querySelector('adm-financial-case-page h1'))).toBe('payment-dispute-2');
    await click('.financial-case__back', listReady(root));
    expect(router.url).toBe('/billing/cases?kind=dispute&status=lost');
    expect(ids(root)).toEqual(['payment-dispute-2']);
  });

  it('filters by Organization, as the Organization page links to it', async () => {
    const { go, root } = await setUp();
    await go('/billing/cases?kind=refund&status=open', listReady(root));
    const organization = root()
      .querySelector('tr[data-case="refund-case-1"] a[href*="/organizations/"]')!
      .getAttribute('href')!
      .split('/')
      .at(-1)!;
    await go(
      `/billing/cases?organization=${organization}&kind=refund&status=open`,
      listReady(root),
    );
    expect(ids(root)).toEqual(['refund-case-1']);
  });

  it('sends an operator away from the directory and from a case, showing nothing', async () => {
    const { go, root, router } = await setUp({ actor: operator });
    for (const url of ['/billing/cases', '/billing/cases/refund/refund-case-1']) {
      await go(url, () => router.url === '/forbidden');
      expect(root().querySelector('[data-case], [data-identity]'), url).toBeNull();
      await router.navigateByUrl('/');
    }
  });

  it('shows nothing of the fixtures in a production build', async () => {
    const { go, root } = await setUp({ environment: PRODUCTION });
    await go('/billing/cases', listReady(root));
    expect(root().querySelector('tr[data-case]')).toBeNull();
    expect(text(root().querySelector('adm-financial-cases-page'))).toContain(
      f.states.notInBuildTitle,
    );
    await go('/billing/cases/dispute/payment-dispute-2', detailReady(root));
    expect(root().querySelector('[data-identity]')).toBeNull();
    expect(text(root().querySelector('adm-financial-case-page'))).toContain(
      f.states.notInBuildTitle,
    );
  });

  for (const [lang, copy] of [
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ] as const)
    it(`is translated in ${lang}`, async () => {
      const { go, root } = await setUp({ lang });
      await go('/billing/cases', listReady(root));
      expect(text(root().querySelector('h1'))).toBe(copy.financialCases.title);
      expect(text(root().querySelector('adm-financial-cases-page'))).not.toMatch(
        /financialCases\./,
      );
      await go('/billing/cases/refund/refund-case-1', detailReady(root));
      expect(text(root().querySelector('adm-financial-case-page'))).toContain(
        copy.financialCases.detail.allocationNotRepresented,
      );
      expect(text(root().querySelector('adm-financial-case-page'))).not.toMatch(/financialCases\./);
    });
});

describe('Financial case detail (M3, owner, demo build)', () => {
  it('opens from the directory and shows the case’s facts, each in its own layer, with no action', async () => {
    const { go, root, click } = await setUp();
    await go('/billing/cases', listReady(root));
    await click('a[href="/billing/cases/reconciliation/reconciliation-case-1"]', detailReady(root));
    const page = root().querySelector('adm-financial-case-page')!;
    expect(text(page.querySelector('h1'))).toBe('reconciliation-case-1');
    expect(text(page.querySelector('[data-request]'))).toBe('payment-request-4');
    // A late success never rewrites the expired request.
    expect(text(page.querySelector('[data-payment]'))).toContain('expired');
    expect(text(page.querySelector('[data-late-success]'))).toContain('provider-fact-2');
    expect(text(page)).toContain(f.detail.lateSuccessNote);
    expect(text(page.querySelector('[data-resolution]'))).toBe(f.detail.noResolution);
    // Observations and verified facts apart.
    expect(page.querySelector('[data-provider] [data-observations]')).not.toBeNull();
    expect(page.querySelector('[data-provider] [data-verified]')).not.toBeNull();
    expect(text(page.querySelector('[data-verified]'))).toContain('provider-fact-2');
    expect(text(page.querySelector('[data-observations]'))).not.toContain('provider-fact-2');
    // Amounts, dates and history are unavailable, never invented.
    expect(text(page.querySelector('[data-identity]'))).toContain(f.notInDemo);
    expect(text(page.querySelector('[data-history]'))).toContain(f.detail.historyUnavailable);
    expect(page.querySelectorAll('button')).toHaveLength(0);
  });

  it('says collection is unknown, never "not collected", when no capture is verified', async () => {
    const { go, root } = await setUp();
    for (const id of ['refund-case-1', 'refund-case-2']) {
      await go(`/billing/cases/refund/${id}`, detailReady(root));
      const collection = root().querySelector('[data-collection]')!;
      const state = collection.getAttribute('data-state');
      expect(text(collection)).toContain(
        state === 'unknown' ? f.detail.collectionUnknown : f.detail.captureVerified,
      );
      expect(text(collection).toLowerCase()).not.toContain('not collected');
    }
  });

  it('shows a lost dispute’s chargeback as its own fact, with no refund or recovery claimed', async () => {
    const { go, root } = await setUp();
    await go('/billing/cases/dispute/payment-dispute-2', detailReady(root));
    const page = root().querySelector('adm-financial-case-page')!;
    expect(text(page.querySelector('[data-chargeback]'))).toContain('provider-fact-5');
    expect(text(page)).toContain(f.detail.disputeNote);
    expect(page.querySelector('[data-refund]')).toBeNull();
    await go('/billing/cases/dispute/payment-dispute-1', detailReady(root));
    expect(text(root().querySelector('[data-chargeback]'))).toBe(f.detail.noChargeback);
  });

  it('shows refund attempts and verified refund facts apart, and no allocation', async () => {
    const { go, root } = await setUp();
    await go('/billing/cases/refund/refund-case-2', detailReady(root));
    const page = root().querySelector('adm-financial-case-page')!;
    expect(text(page.querySelector('[data-refund]'))).toContain('refund-attempt-2');
    expect(text(page.querySelector('[data-allocation]'))).toBe(f.detail.allocationNotRepresented);
    expect(text(page)).toContain(f.detail.refundNote);
  });

  it('says "not found" for an unknown case, a case of another kind or an unknown kind', async () => {
    const { go, root } = await setUp();
    for (const url of [
      '/billing/cases/dispute/nope',
      '/billing/cases/dispute/refund-case-1',
      '/billing/cases/bogus/refund-case-1',
    ]) {
      await go(url, detailReady(root));
      expect(root().querySelector('[data-not-found]'), url).not.toBeNull();
    }
  });
});

describe('Assistance payment references (M3)', () => {
  it('tags every reference as not in the shared payment facts, and links none', async () => {
    const withReferences = OWN.filter((c) => c.lateSettlements.length > 0 || c.recovery !== null);
    expect(withReferences.length).toBeGreaterThan(0);
    const { go, root } = await setUp();
    let tagged = 0;
    for (const c of withReferences) {
      await go(`/billing/assistance/${c.request.id}`, caseReady(root));
      tagged += root().querySelectorAll('[data-not-in-shared-facts]').length;
      expect(root().querySelector('adm-payment-request-ref [data-linked]')).toBeNull();
    }
    expect(tagged).toBeGreaterThan(0);
    TestBed.resetTestingModule();
  });
});
