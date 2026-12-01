import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { NwDatePipe, NwNumberPipe } from '../../../../shared/format/format.pipes';
import { NwButton } from '../../../../shared/ui/button/button';
import { NwIcon } from '../../../../shared/ui/icon/icon';
import { NwStatusBadge, NwStatusTone } from '../../../../shared/ui/status-badge/status-badge';
import { JoinCodeTarget, RevokeJoinCodeAction } from '../../application/join-code.actions';
import { JoinCodesFacade } from '../../application/join-codes.facade';
import { JoinCode, JoinCodeStatus } from '../../domain/join-code.model';

/** Catalog keys and tones, listed in full (never built at runtime). */
const STATUS = {
  active: { tone: 'success', key: 'organizations.joinCodes.status.active' },
  exhausted: { tone: 'info', key: 'organizations.joinCodes.status.exhausted' },
  expired: { tone: 'warning', key: 'organizations.joinCodes.status.expired' },
  revoked: { tone: 'danger', key: 'organizations.joinCodes.status.revoked' },
} as const satisfies Record<JoinCodeStatus, { readonly tone: NwStatusTone; readonly key: string }>;

/**
 * An Organization's join codes (M3), as Core lists them: newest first, METADATA ONLY (a code's plaintext can never be
 * read again), each status in words as well as colour, and "Revoke" on any code not revoked yet (Core lets an expired or
 * used-up code be revoked too). After a create whose answer was lost, a note says that code can't be shown.
 */
@Component({
  selector: 'adm-join-code-list',
  imports: [TranslocoPipe, NwButton, NwDatePipe, NwIcon, NwNumberPipe, NwStatusBadge],
  templateUrl: './join-code-list.html',
  styleUrl: './join-code-list.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'join-code-list', role: 'region', 'aria-labelledby': 'join-code-list-title' },
})
export class JoinCodeList {
  protected readonly facade = inject(JoinCodesFacade);
  protected readonly revokeAction = inject(RevokeJoinCodeAction);
  private readonly injector = inject(Injector);

  /** The Organization shown by the detail page. */
  readonly target = input.required<JoinCodeTarget>();

  protected readonly status = STATUS;
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  constructor() {
    let handled = this.facade.focusRequests();
    effect(() => {
      const requests = this.facade.focusRequests();
      if (requests === handled) return;
      handled = requests;
      afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector });
    });
  }

  protected revoke(code: JoinCode): void {
    this.revokeAction.open({ target: this.target(), code });
  }
}
