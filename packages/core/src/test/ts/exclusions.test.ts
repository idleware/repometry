import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { mock, test } from 'node:test';
import { exclusionMatcher, sourceExclusionMatcher } from '../../main/ts/profile/exclusions.js';

test('matchers for equal patterns share their answers, and other patterns compute their own', () => {
  const glob = mock.method(posix, 'matchesGlob');
  try {
    const patterns = ['shared-test/**/generated'];
    assert.equal(exclusionMatcher(patterns)('shared-test/a/generated/b.js'), true);
    const asked = glob.mock.callCount();
    assert.ok(asked > 0);
    assert.equal(exclusionMatcher([...patterns])('shared-test/a/generated/b.js'), true, 'an equal pattern list reuses the answers');
    assert.equal(glob.mock.callCount(), asked);
    assert.equal(exclusionMatcher([...patterns])('shared-test/a/other.js'), false, 'a new path is computed');
    assert.ok(glob.mock.callCount() > asked);
    const before = glob.mock.callCount();
    assert.equal(exclusionMatcher(['shared-test/a'])('shared-test/a/generated/b.js'), true, 'changed patterns do not reuse answers');
    assert.ok(glob.mock.callCount() > before);
  } finally {
    glob.mock.restore();
  }
});

test('source exclusions keep per-snapshot generated paths out of the shared answers', () => {
  assert.equal(sourceExclusionMatcher([], ['src/out.js'])('src/out.js'), true);
  assert.equal(sourceExclusionMatcher([])('src/out.js'), false);
  assert.equal(sourceExclusionMatcher([], ['src/other.js'])('src/out.js'), false);
});
