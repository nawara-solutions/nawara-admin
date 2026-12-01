import { FactorProof, StepUpCredential } from '../../../core/auth/auth.model';

const CODE = /^\d{6}$/;

/**
 * Pure: the proof a Settings change may send, or `null` when nothing may be. Every owner credential change is factor only
 * (`PURPOSE_RULES`), so a secret key is refused here too, whatever the form offered; a code must be six digits (its
 * spaces are formatting; leading zeroes are kept).
 */
export function settingsProof(proof: StepUpCredential): FactorProof | null {
  switch (proof.method) {
    case 'passkey':
      return proof;
    case 'totp': {
      const code = proof.code.replace(/\s/g, '');
      return CODE.test(code) ? { method: 'totp', code } : null;
    }
    case 'secretKey':
      return null;
  }
}
