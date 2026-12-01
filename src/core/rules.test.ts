import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCommentText, isFlairExcluded, parseRule } from './rules.ts';

void test('parseRule supports documented and legacy delimiters', () => {
  assert.deepEqual(parseRule('help => Hello {{author}}'), {
    condition: 'help',
    commentText: 'Hello {{author}}',
  });
  assert.deepEqual(parseRule('bug ::: Report it'), {
    condition: 'bug',
    commentText: 'Report it',
  });
  assert.deepEqual(parseRule('title | body | Reply'), {
    condition: 'title | body',
    commentText: 'Reply',
  });
  assert.equal(parseRule('missing comment =>  '), null);
});

void test('formatCommentText substitutes author and escaped newlines', () => {
  assert.equal(
    formatCommentText('Hi {{author}}\\nRead this', 'alice'),
    'Hi alice\nRead this'
  );
});

void test('isFlairExcluded matches comma-separated flairs case-insensitively', () => {
  assert.equal(isFlairExcluded('  META ', 'No Bot, meta'), true);
  assert.equal(isFlairExcluded('Discussion', 'No Bot, meta'), false);
  assert.equal(isFlairExcluded(undefined, 'No Bot'), false);
});
