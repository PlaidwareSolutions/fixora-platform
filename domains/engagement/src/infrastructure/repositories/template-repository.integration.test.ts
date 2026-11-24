import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  createTemplateWithVersion,
  freshKey,
  newId,
  refusal,
  useTestDatabase,
} from './engagement.test-support.js';
import { templateRepository as repo } from './template-repository.js';

/**
 * AC-2 of FIX-ENG-001 against a real PostgreSQL: the MessageTemplate aggregate (decisions D-5, D-16;
 * invariant 4). A template is one key per channel with its identity fixed; its versions are append
 * only, numbered linearly under the template's compare-and-set, copy the template's channel and
 * hold Fixora wording within the storage bounds.
 */
describe('FIX-ENG-001: the MessageTemplate aggregate', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));

  test('a template is created at version 1, loaded, found by key and channel', async () => {
    const templateKey = freshKey();
    const template = await inTx((tx) => repo.createTemplate(tx, { templateKey, channel: 'EMAIL' }));
    expect(template).toMatchObject({ templateKey, channel: 'EMAIL', version: 1 });
    expect(Object.isFrozen(template)).toBe(true);
    expect(await inTx((tx) => repo.loadTemplate(tx, template.id))).toEqual(template);
    expect(await inTx((tx) => repo.findTemplate(tx, templateKey, 'EMAIL'))).toEqual(template);
    expect(await inTx((tx) => repo.findTemplate(tx, templateKey, 'IN_APP'))).toBeUndefined();
    expect(await inTx((tx) => repo.loadTemplate(tx, newId()))).toBeUndefined();
  });

  test('one template per key and channel; the same key on the other channel is a different template', async () => {
    const templateKey = freshKey();
    await inTx((tx) => repo.createTemplate(tx, { templateKey, channel: 'IN_APP' }));
    const second = await refusal(
      inTx((tx) => repo.createTemplate(tx, { templateKey, channel: 'IN_APP' })),
    );
    expect(second).toEqual({
      code: 'ENGAGEMENT_WRITE_CONFLICT',
      constraint: 'message_templates_key_channel_key',
    });
    const email = await inTx((tx) => repo.createTemplate(tx, { templateKey, channel: 'EMAIL' }));
    expect(email.channel).toBe('EMAIL');
  });

  test('a channel outside IN_APP and EMAIL is refused by the database (OD-W7-03)', async () => {
    for (const channel of ['SMS', 'PUSH']) {
      const refused = await direct(
        `INSERT INTO engagement.message_templates (template_key, channel) VALUES ($1, $2)`,
        [freshKey(), channel],
      );
      expect(refused.constraint, channel).toBe('message_templates_channel_check');
    }
  });

  test('versions are numbered 1, 2, 3 under the template version, copy its channel and bump it', async () => {
    const { template, templateVersion } = await inTx((tx) =>
      createTemplateWithVersion(tx, 'EMAIL'),
    );
    expect(template.version).toBe(2);
    expect(templateVersion).toMatchObject({
      messageTemplateId: template.id,
      channel: 'EMAIL',
      versionNumber: 1,
      subjectText: 'You have an update in Fixora',
    });
    const second = await inTx((tx) =>
      repo.appendTemplateVersion(tx, template.id, template.version, {
        bodyText: 'Second wording.',
      }),
    );
    expect(second.messageTemplateVersion).toBe(3);
    expect(second.templateVersion).toMatchObject({ versionNumber: 2, subjectText: null });
    const third = await inTx((tx) =>
      repo.appendTemplateVersion(tx, template.id, 3, { bodyText: 'Third wording.' }),
    );
    expect(third.templateVersion.versionNumber).toBe(3);
    expect(
      (await inTx((tx) => repo.listTemplateVersions(tx, template.id))).map((v) => v.versionNumber),
    ).toEqual([1, 2, 3]);
    expect(await inTx((tx) => repo.loadTemplateVersion(tx, second.templateVersion.id))).toEqual(
      second.templateVersion,
    );
    expect((await inTx((tx) => repo.loadTemplate(tx, template.id)))?.version).toBe(4);
  });

  test('an append at a stale template version is VERSION_CONFLICT and writes nothing; an unknown template is not found', async () => {
    const { template } = await inTx((tx) => createTemplateWithVersion(tx));
    const stale = await refusal(
      inTx((tx) => repo.appendTemplateVersion(tx, template.id, 1, { bodyText: 'Stale.' })),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.listTemplateVersions(tx, template.id))).toHaveLength(1);
    const unknown = await refusal(
      inTx((tx) => repo.appendTemplateVersion(tx, newId(), 1, { bodyText: 'Nobody.' })),
    );
    expect(unknown.code).toBe('ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND');
  });

  test('two appends racing at the same template version: exactly one wins', async () => {
    const { template } = await inTx((tx) => createTemplateWithVersion(tx));
    const results = await Promise.allSettled(
      ['A.', 'B.'].map((bodyText) =>
        inTx((tx) => repo.appendTemplateVersion(tx, template.id, template.version, { bodyText })),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await inTx((tx) => repo.listTemplateVersions(tx, template.id))).toHaveLength(2);
  });

  test('a version is append only: UPDATE and DELETE are refused (invariant 4)', async () => {
    const { templateVersion } = await inTx((tx) => createTemplateWithVersion(tx));
    const updated = await direct(
      `UPDATE engagement.template_versions SET body_text = 'Changed.' WHERE id = $1`,
      [templateVersion.id],
    );
    expect(updated).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'template_versions_append_only',
    });
    const deleted = await direct(`DELETE FROM engagement.template_versions WHERE id = $1`, [
      templateVersion.id,
    ]);
    expect(deleted.constraint).toBe('template_versions_append_only');
  });

  test("a version's channel is held to its template's channel; a version number is taken once", async () => {
    const { template } = await inTx((tx) => createTemplateWithVersion(tx, 'IN_APP'));
    const otherChannel = await direct(
      `INSERT INTO engagement.template_versions
         (message_template_id, channel, version_number, body_text)
       VALUES ($1, 'EMAIL', 9, 'Wrong channel.')`,
      [template.id],
    );
    expect(otherChannel.constraint).toBe('template_versions_template_channel_fkey');
    const taken = await direct(
      `INSERT INTO engagement.template_versions
         (message_template_id, channel, version_number, body_text)
       VALUES ($1, 'IN_APP', 1, 'Same number.')`,
      [template.id],
    );
    expect(taken.constraint).toBe('template_versions_number_key');
    const zero = await direct(
      `INSERT INTO engagement.template_versions
         (message_template_id, channel, version_number, body_text)
       VALUES ($1, 'IN_APP', 0, 'Zero.')`,
      [template.id],
    );
    expect(zero.constraint).toBe('template_versions_version_number_check');
  });

  test('wording bounds: a body of 1 to 4000 with a non-space character; a one-line subject of 1 to 200', async () => {
    const { template } = await inTx((tx) => createTemplateWithVersion(tx));
    const insert = (subject: string | null, body: string, number: number) =>
      direct(
        `INSERT INTO engagement.template_versions
           (message_template_id, channel, version_number, subject_text, body_text)
         VALUES ($1, 'IN_APP', $2, $3, $4)`,
        [template.id, number, subject, body],
      );
    expect((await insert(null, ' \n\t ', 10)).constraint).toBe('template_versions_body_text_check');
    expect((await insert(null, 'a'.repeat(4001), 11)).constraint).toBe(
      'template_versions_body_text_check',
    );
    expect((await insert(null, 'bell\u0007', 12)).constraint).toBe(
      'template_versions_body_text_check',
    );
    expect((await insert('two\nlines', 'Body.', 13)).constraint).toBe(
      'template_versions_subject_text_check',
    );
    expect((await insert('   ', 'Body.', 14)).constraint).toBe(
      'template_versions_subject_text_check',
    );
    expect((await insert('a'.repeat(201), 'Body.', 15)).constraint).toBe(
      'template_versions_subject_text_check',
    );
    const fits = await inTx((tx) =>
      repo.appendTemplateVersion(tx, template.id, template.version, {
        subjectText: 'a'.repeat(200),
        bodyText: `${'a'.repeat(3998)}\r\n`,
      }),
    );
    expect(fits.templateVersion.bodyText).toHaveLength(4000);
  });

  test('the repository refuses malformed input before any statement, naming the field only', async () => {
    const { template } = await inTx((tx) => createTemplateWithVersion(tx));
    await expect(
      inTx((tx) => repo.createTemplate(tx, { templateKey: 'lower', channel: 'IN_APP' })),
    ).rejects.toThrow(new TypeError('createTemplate: templateKey must be an upper-case code'));
    await expect(
      inTx((tx) => repo.createTemplate(tx, { templateKey: freshKey(), channel: 'SMS' as never })),
    ).rejects.toThrow(/channel must be IN_APP or EMAIL/);
    await expect(
      inTx((tx) =>
        repo.appendTemplateVersion(tx, template.id, template.version, {
          subjectText: 'two\nlines',
          bodyText: 'Body.',
        }),
      ),
    ).rejects.toThrow(/subjectText must be one line/);
    await expect(
      inTx((tx) =>
        repo.appendTemplateVersion(tx, template.id, template.version, { bodyText: ' ' }),
      ),
    ).rejects.toThrow(/bodyText must be text/);
  });

  test('a template keeps its key and channel and is never deleted', async () => {
    const { template } = await inTx((tx) => createTemplateWithVersion(tx));
    const rekeyed = await direct(
      `UPDATE engagement.message_templates SET template_key = $2 WHERE id = $1`,
      [template.id, freshKey()],
    );
    expect(rekeyed.constraint).toBe('message_templates_identity_fixed');
    const rechanneled = await direct(
      `UPDATE engagement.message_templates SET channel = 'EMAIL' WHERE id = $1`,
      [template.id],
    );
    // the BEFORE UPDATE guard fires before the versions' composite key is checked
    expect(rechanneled.constraint).toBe('message_templates_identity_fixed');
    const deleted = await direct(`DELETE FROM engagement.message_templates WHERE id = $1`, [
      template.id,
    ]);
    expect(deleted.constraint).toBe('message_templates_no_delete');
  });

  test('the template key CHECK and the version CHECK fire by name (review m4)', async () => {
    const lower = await direct(
      `INSERT INTO engagement.message_templates (template_key, channel) VALUES ('lower', 'IN_APP')`,
    );
    expect(lower.constraint).toBe('message_templates_template_key_check');
    const { template } = await inTx((tx) => createTemplateWithVersion(tx));
    const zero = await direct(`UPDATE engagement.message_templates SET version = 0 WHERE id = $1`, [
      template.id,
    ]);
    expect(zero.constraint).toBe('message_templates_version_check');
  });
});
