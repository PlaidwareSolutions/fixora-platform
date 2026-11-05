import type { EventEnvelope, MediaUploadedPayloadV1 } from '@fixora/event-types';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';

import { MEDIA_UPLOADED } from '../../contracts/events.js';
import { beginMediaProcessing } from './media-processing-commands.js';
import { type DiagnosisRuntime, MEDIA_UPLOADED_CONSUMER } from './runtime.js';

/**
 * `diagnosis.media-uploaded` (FIX-DIAG-006 plan D-2, D-12; Diagnosis specification section 10): when
 * `MEDIA_UPLOADED` is delivered, the asset is admitted to processing in one transaction under
 * `consumeOnce`, by `BeginMediaProcessing` as this consumer's registered system actor. The payload is
 * read through the registered schema, which the runner validated before this handler runs
 * (ADR-0011 E1); only the case and asset ids are used, and the asset's own stored row decides
 * everything else, so a forged pair is refused (`DIAGNOSIS_MEDIA_NOT_FOUND`) and changes nothing.
 * `applied` when the asset was admitted or rejected; `skipped` when there was nothing to do (a
 * duplicate of an earlier admission, an asset already final, a cancelled or closed case). The heavy
 * jobs are not run here: they resume from the recorded state, outside this transaction.
 */
export function createMediaUploadedConsumer(runtime: DiagnosisRuntime): EventConsumer {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  return defineEventConsumer({
    name: MEDIA_UPLOADED_CONSUMER,
    eventType: MEDIA_UPLOADED.eventType,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
      const payload = event.payload as unknown as MediaUploadedPayloadV1;
      const done = await beginMediaProcessing(runtime, tx, {
        actor: { type: 'system', id: systemActorId(MEDIA_UPLOADED_CONSUMER, registry) },
        // the schema accepts an upper-case uuid; the commands and the database hold lower case
        caseId: payload.diagnostic_case_id.toLowerCase(),
        assetId: payload.media_asset_id.toLowerCase(),
        operationId: event.event_id.toLowerCase(),
      });
      return done.outcome === 'unchanged' ? 'skipped' : 'applied';
    },
  });
}
