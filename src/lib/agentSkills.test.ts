import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const root = new URL('../../public', import.meta.url).pathname;

// Il digest va aggiornato a ogni modifica di una SKILL.md: gli agenti scartano le skill che non corrispondono.
test('agent-skills: il digest di ogni skill corrisponde al file pubblicato', () => {
  const index = JSON.parse(readFileSync(`${root}/.well-known/agent-skills/index.json`, 'utf8'));
  for (const skill of index.skills) {
    const hash = createHash('sha256').update(readFileSync(root + skill.url)).digest('hex');
    assert.equal(skill.digest, `sha256:${hash}`, skill.name);
  }
});
