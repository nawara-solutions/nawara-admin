import { Observable, throwError } from 'rxjs';
import { OrganizationId } from '../../../core/context/scope.model';
import { adapterUnavailable } from '../../../core/errors/app-error';
import { CreateJoinCodeRequest, CreatedJoinCode, JoinCodeList } from '../domain/join-code.model';

/** What a join-code command carries besides its body: the owner's step-up (`x-step-up-token`); `null` for an operator. */
export interface JoinCodeCommandOptions {
  readonly stepUpToken: string | null;
}

/**
 * Frontend contract of Organization join codes, Auth-owned (M3; verified at nawara-core `b1baacc`,
 * `membership/organization.controller.ts`): list (`GET`, metadata only), create (`POST`, `201` with the code ONCE) and
 * revoke (`POST …/:codeId/revoke`, `204`, final). The owner, an operator assigned to the Organization's Platform, or an
 * organization admin; anyone else gets one collapsed `404`. Only the owner presents a step-up (`join_code.create`,
 * `join_code.revoke`). No idempotency key exists. No HTTP adapter is authorized yet: production builds bind the
 * unavailable adapter.
 */
export abstract class JoinCodeGateway {
  /** Whether this build can list and send at all (the UI shows the actions disabled otherwise). */
  abstract readonly available: boolean;
  abstract list(organization: OrganizationId): Observable<JoinCodeList>;
  abstract create(
    organization: OrganizationId,
    request: CreateJoinCodeRequest,
    options: JoinCodeCommandOptions,
  ): Observable<CreatedJoinCode>;
  abstract revoke(
    organization: OrganizationId,
    codeId: string,
    options: JoinCodeCommandOptions,
  ): Observable<void>;
}

/** Every non-demo build: nothing is wired, so nothing is ever listed or sent. */
export class UnavailableJoinCodeGateway extends JoinCodeGateway {
  readonly available = false;

  list(): Observable<JoinCodeList> {
    return throwError(adapterUnavailable);
  }

  create(): Observable<CreatedJoinCode> {
    return throwError(adapterUnavailable);
  }

  revoke(): Observable<void> {
    return throwError(adapterUnavailable);
  }
}
