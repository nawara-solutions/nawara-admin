import { Injectable, Provider, inject } from '@angular/core';
import { DemoWorld } from '../../../demo/world/demo-world';
import { paymentRequestReferenceOf } from '../../../demo/world/selectors';
import { PaymentReferenceLookup, PaymentReferenceState } from './payment-reference.lookup';

/** Demo builds: the demo world's shared payment facts, read at render time. Read only. */
@Injectable()
export class DemoPaymentReferenceLookup extends PaymentReferenceLookup {
  private readonly world = inject(DemoWorld);

  stateOf(paymentRequestId: string): PaymentReferenceState {
    return paymentRequestReferenceOf(this.world.snapshot(), paymentRequestId).kind;
  }
}

export const MOCK_PAYMENT_REFERENCE_PROVIDERS: readonly Provider[] = [
  { provide: PaymentReferenceLookup, useClass: DemoPaymentReferenceLookup },
];
