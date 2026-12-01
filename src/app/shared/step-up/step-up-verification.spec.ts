import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import ar from '../../../i18n/ar.json';
import en from '../../../i18n/en.json';
import fr from '../../../i18n/fr.json';
import { FactorProof, StepUpCredential } from '../../core/auth/auth.model';
import { StepUpChoice } from '../../core/auth/step-up-choice';
import { PasskeyPromptError } from '../../core/auth/webauthn-client';
import { StepUpFactor } from '../../core/authorization/purpose-registry';
import { APP_ENVIRONMENT } from '../../core/config/app-environment';
import { StepUpVerification } from './step-up-verification';

const PASSKEY: FactorProof = {
  method: 'passkey',
  assertion: { credential: { type: 'simulated-passkey' } },
  challengeId: 'c',
};

async function render(methods: readonly StepUpFactor[]) {
  TestBed.configureTestingModule({
    imports: [
      StepUpVerification,
      TranslocoTestingModule.forRoot({
        langs: { en, fr, ar },
        translocoConfig: {
          availableLangs: ['en', 'fr', 'ar'],
          defaultLang: 'en',
          reRenderOnLangChange: true,
        },
        preloadLangs: true,
      }),
    ],
    providers: [{ provide: APP_ENVIRONMENT, useValue: { production: false, demo: null } }],
  });
  const prompts: { resolve: (p: FactorProof) => void; reject: (e: unknown) => void }[] = [];
  const choice: StepUpChoice = {
    methods: signal(methods),
    load: () => undefined,
    promptPasskey: () =>
      new Promise((resolve, reject) => {
        prompts.push({ resolve, reject });
      }),
  };
  const fixture = TestBed.createComponent(StepUpVerification);
  const proofs: StepUpCredential[] = [];
  fixture.componentRef.setInput('choice', choice);
  fixture.componentRef.setInput('purpose', 'Only for this');
  fixture.componentInstance.proof.subscribe((p) => proofs.push(p));
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fixture.whenStable();
  };
  await settle();
  return {
    fixture,
    component: fixture.componentInstance,
    element,
    prompts,
    proofs,
    settle,
    radios: () => [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')],
    key: () => element.querySelector<HTMLInputElement>('input[name="step-up-secret-key"]'),
    pick: async (value: StepUpFactor) => {
      element.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)?.click();
      await settle();
    },
  };
}

const typeInto = (input: HTMLInputElement | null, value: string) => {
  if (!input) throw new Error('input not found');
  input.value = value;
  input.dispatchEvent(new Event('input'));
};

describe('StepUpVerification (M5)', () => {
  afterEach(() => {
    document.body.replaceChildren();
    document.documentElement.dir = 'ltr';
  });

  it('shows exactly the methods it is given, the authenticator first selected, and no choice for one', async () => {
    const all = await render(['totp', 'webauthn', 'secret_key']);
    expect(all.radios().map((r) => [r.value, r.checked])).toEqual([
      ['totp', true],
      ['webauthn', false],
      ['secret_key', false],
    ]);
    TestBed.resetTestingModule();
    const factors = await render(['totp', 'webauthn']);
    expect(factors.radios().map((r) => r.value)).toEqual(['totp', 'webauthn']);
    expect(factors.element.textContent).not.toContain(en.actions.stepUp.method.secretKey);
    TestBed.resetTestingModule();
    const one = await render(['totp']);
    expect(one.radios()).toEqual([]);
    TestBed.resetTestingModule();
    const none = await render([]);
    expect(none.element.querySelector('[data-no-method]')).not.toBeNull();
    none.component.submit();
    expect(none.proofs).toEqual([]);
  });

  it('masks the secret key, sends it once and clears it at once; changing method clears it too', async () => {
    const { component, key, pick, proofs, settle } = await render(['totp', 'secret_key']);
    await pick('secret_key');
    expect(key()?.type).toBe('password');
    component.submit();
    await settle();
    expect(proofs).toEqual([]); // empty: refused here
    typeInto(key(), 'MY-KEY');
    component.submit();
    component.submit(); // the same tick: there is nothing left to send
    await settle();
    expect(proofs).toEqual([{ method: 'secretKey', secretKey: 'MY-KEY' }]);
    expect(key()?.value).toBe('');
    typeInto(key(), 'SECOND');
    await settle();
    await pick('totp');
    await pick('secret_key');
    expect(key()?.value).toBe('');
  });

  it('a cancelled passkey submits nothing, says so, and can be tried again', async () => {
    const { component, element, pick, prompts, proofs, settle } = await render([
      'totp',
      'webauthn',
    ]);
    await pick('webauthn');
    component.submit();
    component.submit();
    expect(prompts).toHaveLength(1); // one attempt at a time
    prompts[0]?.reject(new PasskeyPromptError('cancelled'));
    await settle();
    expect(proofs).toEqual([]);
    expect(element.textContent).toContain(en.actions.stepUp.passkeyCancelled);
    component.submit();
    prompts[1]?.resolve(PASSKEY);
    await settle();
    expect(proofs).toEqual([PASSKEY]);
  });

  it('drops a passkey answered after it was cleared or went away', async () => {
    const { component, fixture, pick, prompts, proofs, settle } = await render([
      'totp',
      'webauthn',
    ]);
    await pick('webauthn');
    component.submit();
    component.clear();
    prompts[0]?.resolve(PASSKEY);
    await settle();
    component.submit();
    fixture.destroy();
    prompts[1]?.resolve(PASSKEY);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(proofs).toEqual([]);
  });

  it('sends nothing while busy or disabled', async () => {
    const { component, fixture, proofs, settle } = await render(['totp']);
    for (const name of ['busy', 'disabled']) {
      fixture.componentRef.setInput(name, true);
      await settle();
      component.submit();
      fixture.componentRef.setInput(name, false);
    }
    expect(proofs).toEqual([]);
  });

  it('names every method in English, French and Arabic (right to left)', async () => {
    const { element, settle } = await render(['totp', 'webauthn', 'secret_key']);
    for (const [lang, copy] of [
      ['en', en],
      ['fr', fr],
      ['ar', ar],
    ] as const) {
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
      TestBed.inject(TranslocoService).setActiveLang(lang);
      await settle();
      for (const name of Object.values(copy.actions.stepUp.method))
        expect(element.textContent, lang).toContain(name);
      expect(element.querySelector('legend')?.textContent, lang).toContain(
        copy.actions.stepUp.choose,
      );
    }
  });
});
