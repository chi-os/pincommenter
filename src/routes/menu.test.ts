import assert from 'node:assert/strict';
import test from 'node:test';
import { menu } from './menu.ts';

void test('comment menu opens the registered comment-mop form', async () => {
  const response = await menu.request('/mop-comment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetId: 't1_123' }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    showForm?: {
      name?: string;
      form?: { fields?: { name: string; defaultValue?: string }[] };
    };
  };
  assert.ok(body.showForm);
  assert.equal(body.showForm.name, 'mopComment');
  const targetField = body.showForm.form?.fields?.find(
    (field) => field.name === 'targetId'
  );
  assert.equal(targetField?.defaultValue, 't1_123');
});
