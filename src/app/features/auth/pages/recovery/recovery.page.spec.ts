import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { Subject, of } from 'rxjs';
import { vi } from 'vitest';
import ar from '../../../../../i18n/ar.json';
import en from '../../../../../i18n/en.json';
import fr from '../../../../../i18n/fr.json';
import { RecoveryStart } from '../../../../core/auth/auth.model';
import { AuthSession } from '../../../../core/auth/auth-session';
import { AppError } from '../../../../core/errors/app-error';
import { configureAuthPage, fail, settle, text, type } from '../../testing/auth-testing';
import { RecoveryPage } from './recovery.page';

const t = en.auth.recovery;
const FAILED: AppError = { kind: 'unauthenticated', code: 'recovery_failed', status: 401 };

async function render() {
  const context = configureAuthPage(RecoveryPage);
  const fixture = TestBed.createComponent(RecoveryPage);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  await settle(fixture);
  const input = (name: string) => element.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  const submit = async () => {
    element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle(fixture);
  };
  const click = async (selector: string) => {
    element.querySelector<HTMLButtonElement>(selector)?.click();
    await settle(fixture);
  };
  const fillStart = () => {
    type(input('username'), 'owner@x.invalid');
    type(input('password'), 'the-password');
    type(input('recovery-secret-key'), 'the-key');
  };
  const fillComplete = () => {
    type(input('recovery-token'), 'the-token');
    type(input('recovery-secret-key'), 'the-key');
  };
  return { ...context, fixture, element, input, submit, click, fillStart, fillComplete };
}

describe('RecoveryPage (simulated; M5)', { timeout: 15_000 }, () => {
  afterEach(() => {
    document.body.replaceChildren();
    document.documentElement.dir = 'ltr';
    vi.restoreAllMocks();
  });

  it('always says it is simulated, and tells the demo wait from Core’s', async () => {
    const { element } = await render();
    expect(text(element.querySelector('[data-simulated]'))).toContain(
      'Simulated recovery — no real account is recovered.',
    );
    expect(text(element.querySelector('[data-cooldown]'))).toBe(
      'This demo waits 2 minutes. Nawara Core normally waits 24 hours.',
    );
    expect(text(element.querySelector('[data-key-first]'))).toBe(t.keyFirst);
    expect(text(element)).toContain(t.noAlerts);
  });

  it('masks and clears the password and the key as they are sent, once', async () => {
    const { gateway, fixture, input, submit, fillStart } = await render();
    const answer = new Subject<RecoveryStart>();
    gateway.startAnswer = answer;
    fillStart();
    expect(input('password')?.type).toBe('password');
    expect(input('recovery-secret-key')?.type).toBe('password');
    await submit();
    await submit();
    expect(gateway.recoveryCalls).toEqual([
      ['start', { kind: 'email', email: 'owner@x.invalid' }, 'the-password', 'the-key'],
    ]);
    expect(input('password')?.value).toBe('');
    expect(input('recovery-secret-key')?.value).toBe('');
    answer.error(FAILED);
    await settle(fixture);
  });

  it('shows one generic refusal, and nothing that says which value was wrong', async () => {
    const { gateway, element, submit, fillStart, input } = await render();
    gateway.startAnswer = fail(FAILED);
    fillStart();
    await submit();
    expect(text(element.querySelector('[data-problem="failed"]'))).toContain(t.problems.failed);
    expect(t.problems.failed).not.toMatch(/password|key|account|token|pending/i);
    expect(input('password')?.getAttribute('aria-invalid')).toBe(
      input('recovery-secret-key')?.getAttribute('aria-invalid'),
    );
  });

  it('shows the token once; after "saved" it is gone, and never in the URL or storage', async () => {
    const { element, flow, submit, fillStart, click, input } = await render();
    fillStart();
    await submit();
    expect(input('one-time-recovery-token')?.value).toBe('recovery-token');
    expect(text(element.querySelector('[data-unchanged]'))).toBe(t.unchanged);
    expect(text(element.querySelector('[data-available-at]'))).toMatch(/\d{2}:\d{2}:\d{2}/);
    await click('[data-token-saved]');
    expect(input('one-time-recovery-token')).not.toBeNull(); // not confirmed as saved yet
    await click('nw-checkbox input');
    await click('[data-token-saved]');
    expect(flow.recoveryStarted()).toBeNull();
    expect(input('recovery-token')?.value).toBe('');
    expect(element.innerHTML).not.toContain('recovery-token"="');
    expect([...element.querySelectorAll('input')].some((i) => i.value === 'recovery-token')).toBe(
      false,
    );
    expect(location.href).not.toContain('recovery-token');
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(
      'recovery-token',
    );
  });

  it('when the copy fails, selects the token to copy it by hand', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    const { element, submit, fillStart, click, input } = await render();
    fillStart();
    await submit();
    await click('[data-copy]');
    expect(text(element)).toContain(t.copyFailed);
    expect(document.activeElement).toBe(input('one-time-recovery-token'));
    vi.unstubAllGlobals();
  });

  it('leaving drops the token, and ignores a start answered afterwards', async () => {
    const shown = await render();
    shown.fillStart();
    await shown.submit();
    shown.fixture.destroy();
    expect(shown.flow.recoveryStarted()).toBeNull();

    TestBed.resetTestingModule();
    const late = await render();
    const answer = new Subject<RecoveryStart>();
    late.gateway.startAnswer = answer;
    late.fillStart();
    await late.submit();
    late.fixture.destroy();
    answer.next({ recoveryToken: 'late', availableAt: '2026-12-01T12:02:00Z' });
    answer.complete();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(late.flow.recoveryStarted()).toBeNull();
  });

  it('completing opens no session: only the existing setup, after a clear warning', async () => {
    const { element, gateway, navigations, click, submit, fillComplete } = await render();
    const establish = vi.spyOn(TestBed.inject(AuthSession), 'establish');
    await click('[data-have-token]');
    expect(text(element.querySelector('[data-stranded]'))).toContain(t.finishSetup);
    expect(text(element.querySelector('[data-ends]'))).toBe(t.ends);
    fillComplete();
    await submit();
    expect(gateway.recoveryCalls).toEqual([['complete', 'the-token', 'the-key']]);
    expect(navigations).toEqual(['/login/enroll']);
    expect(gateway.enrollmentCalls).toEqual([{ token: 'recovery-enrollment' }]);
    expect(establish).not.toHaveBeenCalled();
  });

  it('before the wait is over, or without a clear answer, nothing follows and nothing is resent', async () => {
    const { element, gateway, navigations, click, submit, input, fillComplete } = await render();
    await click('[data-have-token]');
    for (const [error, problem] of [
      [{ kind: 'forbidden', code: 'recovery_not_available', status: 403 }, 'notYet'],
      [{ kind: 'network', status: 0 }, 'completeUnclear'],
      [FAILED, 'failed'],
    ] as const) {
      gateway.completeAnswer = fail(error);
      fillComplete();
      await submit();
      expect(element.querySelector('[data-problem]')?.getAttribute('data-problem')).toBe(problem);
      expect(input('recovery-token')?.value).toBe('');
      expect(input('recovery-secret-key')?.value).toBe('');
    }
    expect(gateway.recoveryCalls).toHaveLength(3);
    expect(navigations).toEqual([]);
    gateway.completeAnswer = of('token');
  });

  it('is complete in English, French and Arabic (right to left), with machine values left to right', async () => {
    const { element, fixture, input } = await render();
    const transloco = TestBed.inject(TranslocoService);
    transloco.setTranslation(fr, 'fr');
    transloco.setTranslation(ar, 'ar');
    for (const [lang, copy] of [
      ['en', en],
      ['fr', fr],
      ['ar', ar],
    ] as const) {
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
      expect(Object.keys(copy.auth.recovery).sort()).toEqual(Object.keys(t).sort());
      expect(copy.auth.recovery.cooldown).toMatch(/24/);
    }
    await settle(fixture);
    expect(text(element.querySelector('[data-start]'))).toContain(t.keyLabel);
    expect(input('recovery-secret-key')?.dir).toBe('ltr');
  });
});
