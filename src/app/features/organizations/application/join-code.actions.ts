import { Injectable, Injector, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { Observable, defer, throwError } from 'rxjs';
import { ActionFailure, failureKey } from '../../../core/actions/action-failure';
import { ActionRun, ActionRunOptions } from '../../../core/actions/action-run';
import { AuthSession } from '../../../core/auth/auth-session';
import { StepUpCredential } from '../../../core/auth/auth.model';
import { stepUpChoice } from '../../../core/auth/step-up-choice';
import { StepUpGateway, StepUpGrant, StepUpPurpose } from '../../../core/auth/step-up.gateway';
import { ScopeContext } from '../../../core/context/scope-context';
import { OrganizationId, PlatformId } from '../../../core/context/scope.model';
import { AppError } from '../../../core/errors/app-error';
import { NwDialogService } from '../../../shared/ui/dialog/dialog.service';
import { NwToastService } from '../../../shared/ui/toast/toast.service';
import { isolated } from '../../platforms/domain/create-platform.model';
import { JoinCodesDialog } from '../components/join-codes-dialog/join-codes-dialog';
import { RevokeJoinCodeDialog } from '../components/revoke-join-code-dialog/revoke-join-code-dialog';
import { JoinCodeGateway } from '../data-access/join-code.gateway';
import { CreateJoinCodeRequest, CreatedJoinCode, JoinCode } from '../domain/join-code.model';
import { JoinCodesFacade } from './join-codes.facade';

/** The Organization a join-code action is for, as shown on the detail page. */
export interface JoinCodeTarget {
  readonly organizationId: OrganizationId;
  readonly organizationName: string;
  readonly platformId: PlatformId;
}

/** Join-code copy where the generic one would mislead; otherwise the shared action copy. */
export function joinCodeFailureKey(failure: ActionFailure, action: 'create' | 'revoke'): string {
  if (failure.kind === 'outcomeUnknown')
    return action === 'create'
      ? 'organizations.joinCodes.failure.createUnknown'
      : 'organizations.joinCodes.failure.revokeUnknown';
  if (failure.kind === 'refused')
    return action === 'create'
      ? 'organizations.joinCodes.failure.createRefused'
      : 'organizations.joinCodes.failure.revokeRefused';
  if (failure.kind === 'rateLimited') return 'organizations.joinCodes.failure.rateLimited';
  return failureKey(failure);
}

/**
 * Shared by both actions. The actor is the owner (who verifies each command with a step-up of its own purpose) or an
 * operator assigned to the Organization's Platform (who presents none: Core has no operator step-up and requires none
 * here). The step-up is therefore chosen per actor, when the run asks for it.
 */
abstract class JoinCodeAction {
  protected readonly injector = inject(Injector);
  protected readonly session = inject(AuthSession);
  protected readonly scope = inject(ScopeContext);
  protected readonly gateway = inject(JoinCodeGateway);
  protected readonly stepUpGateway = inject(StepUpGateway);
  protected readonly facade = inject(JoinCodesFacade);
  protected readonly dialogs = inject(NwDialogService);
  protected readonly toasts = inject(NwToastService);
  protected readonly transloco = inject(TranslocoService);

  readonly available = this.gateway.available;

  /**
   * The actor and the target's Platform, never the page shown: an answer that arrives after the person left the page
   * still reaches them (a created code they never saw must be reported), and never another actor.
   */
  protected contextOf(target: JoinCodeTarget | null) {
    const actor = this.session.actor();
    return target !== null && actor !== null && this.facade.mayManage(target.platformId)
      ? { actorId: actor.userId, scope: target.platformId }
      : null;
  }

  /** The owner's step-up for `purpose`; `null` (none asked) for an operator. Read by the run when it is submitted. */
  protected stepUpFor(
    purpose: StepUpPurpose,
  ): ((proof: StepUpCredential) => Observable<StepUpGrant>) | null {
    return this.session.actor()?.kind === 'owner'
      ? (proof) => this.stepUpGateway.obtain(purpose, proof)
      : null;
  }

  /** The run's options with the step-up read live, per actor, each time the run asks for it. */
  protected withStepUp<I, R>(
    purpose: StepUpPurpose,
    options: Omit<ActionRunOptions<I, R>, 'stepUp'>,
  ): ActionRunOptions<I, R> {
    const current = () => this.stepUpFor(purpose);
    return {
      ...options,
      get stepUp() {
        return current();
      },
    };
  }

  /** Immediately before sending: the Organization's Platform is still one of the actor's; otherwise nothing is sent. */
  protected guarded<T>(platform: PlatformId, send: () => Observable<T>): Observable<T> {
    return defer(() =>
      this.facade.mayManage(platform)
        ? send()
        : throwError((): AppError => ({ kind: 'not_found', status: 404 })),
    );
  }

  protected failureText(failure: ActionFailure, action: 'create' | 'revoke'): string {
    return this.transloco.translate(joinCodeFailureKey(failure, action));
  }
}

export interface CreateJoinCodeInput {
  readonly target: JoinCodeTarget;
  readonly request: CreateJoinCodeRequest;
}

/**
 * "Create join code" (M3): the owner's step-up for `join_code.create` (an operator presents none), then Core's create,
 * which answers the one-time code. No idempotency key exists, so nothing is ever resent automatically; after a lost
 * answer the list is reloaded, and that code can never be shown. The code goes to the open dialog only (the run's
 * result); nothing here keeps, logs or toasts it.
 */
@Injectable()
export class CreateJoinCodeAction extends JoinCodeAction {
  private target: JoinCodeTarget | null = null;

  /** The methods the owner may verify this with (M5); it authorizes nothing. */
  readonly verification = stepUpChoice(this.stepUpGateway, () => 'join_code.create');
  readonly run = new ActionRun<CreateJoinCodeInput, CreatedJoinCode>(
    this.withStepUp('join_code.create', {
      context: () => this.contextOf(this.target),
      execute: (input, { stepUpToken }) =>
        this.guarded(input.target.platformId, () =>
          this.gateway.create(input.target.organizationId, input.request, { stepUpToken }),
        ),
      settled: (outcome, input, presented) => {
        if (outcome.ok) {
          this.facade.markUncertain(null);
          this.scope.organizationsChanged();
          // The dialog shows the code; with the dialog gone, it is lost for good, and the toast never carries it.
          if (!presented)
            this.toasts.show(this.transloco.translate('organizations.joinCodes.createdUnseen'), {
              tone: 'warning',
              duration: null,
            });
          return;
        }
        if (outcome.failure.kind === 'outcomeUnknown') {
          this.facade.markUncertain(input.target.organizationId);
          this.scope.organizationsChanged();
        }
        if (!presented)
          this.toasts.show(
            `${this.transloco.translate('organizations.joinCodes.notCreated', {
              name: isolated(input.target.organizationName),
            })} ${this.failureText(outcome.failure, 'create')}`,
            { tone: 'danger' },
          );
      },
    }),
  );

  /** The Organization the open dialog is for. */
  currentTarget(): JoinCodeTarget | null {
    return this.target;
  }

  open(target: JoinCodeTarget): void {
    if (!this.facade.shown() || !this.available) return;
    if (this.run.state().phase === 'pending') {
      if (this.target?.organizationId !== target.organizationId || !this.run.reattach()) return;
    } else {
      this.target = target;
      if (!this.run.open()) return;
    }
    const ref = this.dialogs.open(JoinCodesDialog, {
      data: this,
      injector: this.injector,
      sidePanel: true,
      autoFocus: 'input[name="join-code-audience"], button[aria-disabled="true"]',
    });
    ref.closed.subscribe(() => this.run.close());
  }
}

export interface RevokeJoinCodeInput {
  readonly target: JoinCodeTarget;
  readonly code: JoinCode;
}

/**
 * "Revoke" (M3): a confirmation, then the owner's step-up for `join_code.revoke` (an operator presents none), then
 * Core's revoke (`204`, final). Nothing to revoke (already revoked, unknown) is one `404`. Not idempotent and no key:
 * after a lost answer the list is reloaded, never resent.
 */
@Injectable()
export class RevokeJoinCodeAction extends JoinCodeAction {
  private input: RevokeJoinCodeInput | null = null;

  /** The methods the owner may verify this with (M5); it authorizes nothing. */
  readonly verification = stepUpChoice(this.stepUpGateway, () => 'join_code.revoke');
  readonly run = new ActionRun<RevokeJoinCodeInput, void>(
    this.withStepUp('join_code.revoke', {
      context: () => this.contextOf(this.input?.target ?? null),
      execute: (input, { stepUpToken }) =>
        this.guarded(input.target.platformId, () =>
          this.gateway.revoke(input.target.organizationId, input.code.id, { stepUpToken }),
        ),
      settled: (outcome, input, presented) => {
        if (outcome.ok) {
          this.scope.organizationsChanged();
          this.facade.requestFocus();
          this.toasts.show(this.transloco.translate('organizations.joinCodes.revoked'), {
            tone: 'success',
          });
          return;
        }
        // Whatever happened, the list shows the truth: reload it (a lost answer may have revoked it).
        if (outcome.failure.kind === 'outcomeUnknown' || outcome.failure.kind === 'refused')
          this.scope.organizationsChanged();
        if (!presented)
          this.toasts.show(
            `${this.transloco.translate('organizations.joinCodes.notRevoked', {
              name: isolated(input.target.organizationName),
            })} ${this.failureText(outcome.failure, 'revoke')}`,
            { tone: 'danger' },
          );
      },
    }),
  );

  /** The code the open dialog is about. */
  current(): RevokeJoinCodeInput | null {
    return this.input;
  }

  open(input: RevokeJoinCodeInput): void {
    if (!this.facade.shown() || !this.available || input.code.revokedAt !== null) return;
    if (this.run.state().phase === 'pending') return;
    this.input = input;
    if (!this.run.open()) return;
    // A destructive confirmation: an alertdialog, focus on Cancel.
    const ref = this.dialogs.open(RevokeJoinCodeDialog, {
      data: this,
      role: 'alertdialog',
      autoFocus: 'button[data-cancel]',
    });
    ref.closed.subscribe(() => this.run.close());
  }
}
