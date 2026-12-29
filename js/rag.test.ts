import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RAG = require('./rag.js');

test('chunkPages creates overlapping chunks with accurate page labels', () => {
  const chunks = RAG.chunkPages(RAG.DEFAULT_PDF_META.pagesText, {
    chunkSize: 800,
    overlap: 150,
  });
  assert.ok(chunks.length >= 4, '2-page notation guide should split into at least 4 chunks');
  assert.ok(chunks.some((c: { pageLabel: string }) => c.pageLabel === 'page 1'));
  assert.ok(chunks.some((c: { pageLabel: string }) => c.pageLabel === 'page 2'));
  chunks.forEach((c: { text: string }) => {
    assert.ok(c.text.length > 0 && c.text.length <= 950);
  });
});

test('TF-IDF cosine search retrieves relevant notation pages and respects k', () => {
  const chunks = RAG.chunkPages(RAG.DEFAULT_PDF_META.pagesText, { chunkSize: 800, overlap: 150 });
  const index = RAG.buildTfidfIndex(chunks);

  const dfaHits = RAG.searchChunks(index, 'Why does a final state need two circles?', 3);
  assert.equal(dfaHits.length, 3);
  assert.equal(dfaHits[0].pageLabel, 'page 1');
  assert.ok(dfaHits[0].score > 0.1);

  const erHits = RAG.searchChunks(index, 'ER diagram cardinality ratio primary key underlined', 2);
  assert.equal(erHits.length, 2);
  assert.equal(erHits[0].pageLabel, 'page 2');
});

test('Off-syllabus question triggers strict refusal message', () => {
  const chunks = RAG.chunkPages(RAG.DEFAULT_PDF_META.pagesText, { chunkSize: 800, overlap: 150 });
  const index = RAG.buildTfidfIndex(chunks);
  const retrieved = RAG.searchChunks(index, 'Who invented automata theory?', 3);

  assert.equal(RAG.isQuestionGrounded('Who invented automata theory?', retrieved), false);
  const answer = RAG.buildExtractiveAnswer('Who invented automata theory?', retrieved);
  assert.equal(answer.grounded, false);
  assert.equal(answer.answer, 'That is not in your uploaded PDF, so I will not guess.');
});

test('Grounded question returns extractive answer with page citations', () => {
  const chunks = RAG.chunkPages(RAG.DEFAULT_PDF_META.pagesText, { chunkSize: 800, overlap: 150 });
  const index = RAG.buildTfidfIndex(chunks);
  const query = 'Can a DFA skip a transition?';
  const retrieved = RAG.searchChunks(index, query, 3);

  assert.equal(RAG.isQuestionGrounded(query, retrieved), true);
  const answer = RAG.buildExtractiveAnswer(query, retrieved);
  assert.equal(answer.grounded, true);
  assert.ok(answer.citations.includes('page 1'));
  assert.match(answer.answer, /cannot skip|dead state|transition/i);
});

test('parseAuditJson parses fenced JSON, normalizes severity, and handles refusal', () => {
  const fenced = '```json\n{"title":"My DFA","elements":["q0"],"errors":[{"issue":"Missing ring","severity":"high","fix":"Add double circle","page":"Page 1"}],"summary":"1 fix"}\n```';
  const parsed = RAG.parseAuditJson(fenced);
  assert.equal(parsed.refused, false);
  assert.equal(parsed.title, 'My DFA');
  assert.equal(parsed.errors[0].severity, 'High');
  assert.equal(parsed.errors[0].page, 'page 1');

  const refused = RAG.parseAuditJson('{"refused":true,"reason":"Photo is a landscape."}');
  assert.equal(refused.refused, true);
  assert.equal(refused.reason, 'Photo is a landscape.');
});

test('buildPracticePlan caps strictly at 5 steps and logs add_slot calls', () => {
  const plan = RAG.buildPracticePlan(RAG.SEED_STUDY_PACKS, { maxSteps: 5 });
  assert.equal(plan.maxSteps, 5);
  assert.equal(plan.stepsUsed, 5);
  assert.equal(plan.limitReached, true);
  assert.equal(plan.slots.length, 5);
  assert.equal(plan.steps.length, 5);
  plan.steps.forEach((s: { action: string }) => {
    assert.match(s.action, /^add_slot\(".+", "(High|Medium|Low)", "(MON|TUE|WED|THU|FRI)"\)$/);
  });
});
