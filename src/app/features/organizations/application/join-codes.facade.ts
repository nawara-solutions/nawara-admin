import { Injectable, computed, inject, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { canEnterPlatform } from '../../../core/access/capability-policy';
import { AuthSession } from '../../../core/auth/auth-session';
import { ScopeContext } from '../../../core/context/scope-context';
import { OrganizationId, PlatformRef } from '../../../core/context/scope.model';
import { ADAPTER_UNAVAILABLE } from '../../../core/errors/app-error';
import { JoinCodeGateway } from '../data-access/join-code.gateway';
import { JoinCode } from '../domain/join-code.model';
import { keyedLoad } from './keyed-load';
import { OrganizationDetailFacade } from './organization-detail.facade';

/** What the join-code list shows. `hidden`: the actor may not manage this Organization's codes (nothing is requested). */
export type JoinCodesView =
  | { readonly status: 'hidden' }
  | { readonly status: 'loading' }
  | { readonly status: 'notInBuild' }
  | { readonly status: 'error' }
  | {
      readonly status: 'ready';
      readonly organizationId: OrganizationId;
      readonly platform: PlatformRef;
      readonly codes: readonly JoinCode[];
    };

/**
 * View state of one Organization's join codes (M3), scoped to the detail route. Shown to whoever Core lets manage them
 * among Admin's actors (UX; Core authorizes): the owner of the Company, or an operator assigned to the Organization's
 * Platform (`canEnterPlatform`, the same check as the Organization page itself). For anyone else nothing is requested.
 *
 * It holds metadata only. A code's plaintext never passes through here: it lives in the create answer and its dialog.
 */
@Injectable()
export class JoinCodesFacade {
  private readonly session = inject(AuthSession);
  private readonly scope = inject(ScopeContext);
  private readonly detail = inject(OrganizationDetailFacade);
  private readonly gateway = inject(JoinCodeGateway);
  private readonly reloads = new Subject<void>();

  readonly available = this.gateway.available;

  private readonly target = computed(() => {
    const view = this.detail.view();
    return view.status === 'ready' && this.mayManage(view.platform.id)
      ? { organizationId: view.detail.id, platform: view.platform }
      : null;
  });
  /** Whether the actor sees "Join codes" for the Organization shown. */
  readonly shown = computed(() => this.target() !== null);
  /** Whether the actor is the owner, who must verify each command (an operator has no step-up). */
  readonly ownerActs = computed(() => this.session.actor()?.kind === 'owner');

  private readonly organizationId = computed(() => this.target()?.organizationId ?? null);
  private readonly raw = keyedLoad(this.organizationId, this.reloads, (id) =>
    this.gateway.list(id),
  );

  readonly view = computed<JoinCodesView>(() => {
    const target = this.target();
    if (target === null) return { status: 'hidden' };
    const state = this.raw();
    switch (state.status) {
      case 'success':
        // An answer about another Organization (a switch in flight) reads as loading.
        return state.data.organizationId === target.organizationId
          ? { status: 'ready', ...target, codes: state.data.codes }
          : { status: 'loading' };
      case 'error':
        return state.error.kind === 'unavailable' && state.error.code === ADAPTER_UNAVAILABLE
          ? { status: 'notInBuild' }
          : { status: 'error' };
      case 'forbidden':
        return { status: 'error' };
      default:
        return { status: 'loading' };
    }
  });

  /** After a create whose answer was lost: the list is the truth, and that code can never be shown. */
  private readonly uncertain = signal<OrganizationId | null>(null);
  readonly createUncertain = computed(
    () => this.uncertain() !== null && this.uncertain() === this.organizationId(),
  );
  /** Asks the list to move focus to its heading (after a revocation removed the focused control). */
  readonly focusRequests = signal(0);

  /** The owner of the Company, or an operator assigned to this Platform (as the shell lists the actor's Platforms). */
  mayManage(platform: PlatformRef['id']): boolean {
    const actor = this.session.actor();
    const platforms = this.scope.platforms();
    return (
      actor !== null &&
      platforms.status === 'success' &&
      canEnterPlatform(
        actor,
        platform,
        platforms.data.map((p) => p.id),
      )
    );
  }

  /** Marks the Organization whose create lost its answer (only its list says so); `null` clears it. */
  markUncertain(organization: OrganizationId | null): void {
    this.uncertain.set(organization);
  }

  requestFocus(): void {
    this.focusRequests.update((n) => n + 1);
  }

  reload(): void {
    this.reloads.next();
  }
}
