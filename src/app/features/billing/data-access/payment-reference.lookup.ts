/**
 * Whether a payment-request id held elsewhere (an Assistance record) is a request of the shared payment facts (M3).
 * `linked`: it is, exactly; `notInSharedFacts`: it is not, and no match is guessed.
 */
export type PaymentReferenceState = 'linked' | 'notInSharedFacts';

/**
 * Provided in demo builds only (`payment-reference.mock.ts`). Any other build reads no shared facts and provides none, so
 * nothing is claimed about a reference either way.
 */
export abstract class PaymentReferenceLookup {
  abstract stateOf(paymentRequestId: string): PaymentReferenceState;
}
