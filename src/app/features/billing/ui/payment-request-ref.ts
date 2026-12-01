import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { PaymentReferenceLookup } from '../data-access/payment-reference.lookup';

/**
 * A payment-request id held by another record (Assistance), shown short with the full id as a tooltip, and what the
 * shared payment facts say about it (M3): "Not in shared payment facts" when no such request exists (never a guessed
 * match), or a link to the financial cases of that very request when it does. Where the build cannot tell, only the id
 * is shown.
 */
@Component({
  selector: 'adm-payment-request-ref',
  imports: [RouterLink, TranslocoPipe],
  template: `
    <code dir="ltr" [attr.title]="id()">…{{ id().slice(-8) }}</code>
    @switch (state()) {
      @case ('notInSharedFacts') {
        <span class="payment-request-ref__tag" data-not-in-shared-facts>{{
          'financialCases.reference.notInSharedFacts' | transloco
        }}</span>
      }
      @case ('linked') {
        <a
          class="payment-request-ref__link"
          routerLink="/billing/cases"
          [queryParams]="{ q: id() }"
          data-linked
          >{{ 'financialCases.reference.viewCases' | transloco }}</a
        >
      }
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--nw-space-2);
    }
    .payment-request-ref__tag {
      padding: 0 var(--nw-space-2);
      border: 1px dashed var(--nw-border-default);
      border-radius: var(--nw-radius-pill);
      color: var(--nw-text-secondary);
      font-size: var(--nw-text-size-xs);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'payment-request-ref' },
})
export class PaymentRequestRef {
  private readonly lookup = inject(PaymentReferenceLookup, { optional: true });
  readonly id = input.required<string>();
  protected readonly state = computed(() => this.lookup?.stateOf(this.id()) ?? null);
}
