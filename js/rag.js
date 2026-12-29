/**
 * CampusMate — Diagram Critic
 * Pure client-side RAG (chunking + TF-IDF cosine search), strict JSON parser,
 * default 2-page notation guide, seed study packs, and 5-step practice planner.
 * Works directly in the browser (window.CampusRAG) and in Node tests (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CampusRAG = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_CHUNK_SIZE = 800;
  const DEFAULT_CHUNK_OVERLAP = 150;
  const MAX_PLAN_STEPS = 5;
  const WEEK_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI'];
  const REFUSAL_MESSAGE =
    'That is not in your uploaded PDF, so I will not guess.';

  const STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by',
    'can', 'could', 'did', 'do', 'does', 'doing', 'done', 'for', 'from', 'get',
    'had', 'has', 'have', 'he', 'her', 'here', 'hers', 'him', 'his', 'how',
    'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'may', 'me', 'might',
    'more', 'most', 'must', 'my', 'no', 'nor', 'not', 'of', 'on', 'only', 'or',
    'other', 'our', 'ours', 'out', 'over', 'own', 'same', 'she', 'should', 'so',
    'some', 'such', 'than', 'that', 'the', 'their', 'theirs', 'them', 'then',
    'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under',
    'until', 'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which',
    'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your',
  ]);

  /**
   * Built-in 2-page notation guide fallback (automata_notation.pdf)
   * Intentionally covers notation rules only (no history/inventor trivia) so
   * off-syllabus questions trigger the strict refusal behavior.
   */
  const DEFAULT_PDF_META = {
    fileName: 'automata_notation.pdf',
    pages: 2,
    source: 'built-in',
    pagesText: [
      {
        page: 1,
        title: 'Automata (DFA / NFA) & Flowchart Notation',
        text: [
          'Section 1 — DFA and NFA Notation Rules.',
          'Every finite automaton requires a clearly marked start state indicated by an incoming floating arrow with no source state pointing into the initial circle (commonly labeled q0).',
          'Why does a final state need two circles? An accepting or final state must be drawn as concentric double circles so a grader can distinguish accepting states from ordinary non-accepting states at a glance; a single circle with a label like "end" is invalid notation.',
          'State completeness in a DFA: a deterministic finite automaton (DFA) cannot skip a transition. Every state q in Q must have exactly one outgoing transition arrow for every symbol in the input alphabet Sigma. If a symbol is forbidden or leads to failure, draw a dead state (also called a trap state) with a self-loop for every alphabet symbol so the transition function delta(q, a) remains total.',
          'Deterministic rule: a DFA must never have two outgoing edges from the same state bearing the same input symbol, and it must never contain epsilon (lambda) transitions.',
          'How is NFA notation different? A nondeterministic finite automaton (NFA) allows zero, one, or multiple outgoing transition arrows for the same symbol from a single state, and it may include empty-string epsilon transitions (labeled with the Greek letter epsilon). NFAs do not require a dead state for missing transitions.',
          'Transition labels must sit clearly alongside the directed arrow shaft, using commas to combine parallel edges (for example "0, 1") rather than drawing unlabeled arcs. Every arrow must carry a sharp arrowhead pointing to its destination state.',
          '',
          'Section 2 — Flowchart Notation Rules.',
          'Use rounded stadium or oval terminator symbols exclusively for Start and End (Stop). Start has only one outgoing arrow and End has only incoming arrows.',
          'Use rectangles for processing steps and assignments, and parallelograms strictly for Input / Output operations such as Read or Print.',
          'Use diamonds for decision branches. Every decision diamond must have one incoming flow line and at least two clearly labeled outgoing branches (such as Yes/No or True/False) with directional arrowheads.',
          'Avoid crossing flow lines whenever possible. When jumping across sections or pages, use labeled circular on-page connectors instead of unlabeled diagonal jumps. All flow lines must connect cleanly to symbol borders without dangling ends.',
        ].join('\n\n'),
      },
      {
        page: 2,
        title: 'ER Diagram & UML Notation Rules',
        text: [
          'Section 3 — Entity-Relationship (ER) Diagram Notation Rules.',
          'Strong entities are drawn as single-border rectangles with singular noun names (for example Student, Course). Weak entities depend on an owner entity for identification and must use double-border rectangles paired with a double-border identifying relationship diamond.',
          'Attributes are drawn as ovals attached directly to their entity or relationship. Primary key attributes must be underlined cleanly inside the oval. Partial keys of weak entities use a dashed underline.',
          'Multivalued attributes (for example PhoneNumbers) require double-border ovals. Derived attributes (for example Age derived from DateOfBirth) require dashed-border ovals. Composite attributes branch into sub-ovals from a parent oval.',
          'Relationships are drawn as diamonds connecting two or more entities with verbs or verb phrases (for example Enrolls). Every relationship connector must explicitly specify cardinality ratios (1:1, 1:N, or M:N) near the participating entities, and participation constraints: a single line denotes partial participation while a double line denotes total participation.',
          'Avoid connecting two entities directly with a bare line without a relationship diamond, and avoid linking two attributes directly without passing through their entity.',
          '',
          'Section 4 — UML Class and Sequence Diagram Notation Rules.',
          'A UML class box contains three horizontal compartments separated by solid lines: the top compartment holds the bold class name (abstract class names in italics), the middle holds attributes (visibility name: type), and the bottom holds operations or methods (visibility name(params): returnType).',
          'Visibility markers are mandatory where access control is specified: plus (+) for public, minus (-) for private, and hash (#) for protected.',
          'Distinguish UML relationship arrows carefully: Association is a solid line (with optional navigation arrowhead); Inheritance or Generalization uses a solid line ending in a hollow triangular arrowhead pointing toward the superclass; Interface Realization uses a dashed line with a hollow triangle; Dependency uses a dashed line with an open arrowhead.',
          'Whole-part relations: Aggregation uses a hollow diamond placed on the whole (owner) side; Composition uses a filled solid diamond on the whole side to express lifecycle ownership. Never place the diamond on the part side.',
          'Label association multiplicities at both line ends (such as 1, 0..1, 0..*, or 1..*). In Sequence Diagrams, draw vertical dashed lifelines descending from each participant header box, solid arrowheads for synchronous calls, and dashed arrows for return messages.',
        ].join('\n\n'),
      },
    ],
  };

  /**
   * 4 seeded starter Study Packs shown on 03 Study Packs before the user saves their own.
   */
  const SEED_STUDY_PACKS = [
    {
      id: 'pack-seed-dfa',
      type: 'DFA',
      diagramType: 'DFA/NFA',
      title: 'Binary strings ending in 01',
      summary: 'Two missing trap transitions and an unmarked final state double circle on q2.',
      pageRange: 'page 1',
      createdAt: '2026-12-20T09:15:00.000Z',
      sampleKey: 'dfa',
      elements: ['q0 (start)', 'q1', 'q2 (accepting)', 'edge q0→q1 (0)', 'edge q1→q2 (1)'],
      errors: [
        {
          issue: 'Accepting state q2 is drawn as a single circle instead of concentric double circles.',
          severity: 'High',
          fix: 'Draw a second concentric ring around q2 so graders recognize it as a final accepting state.',
          page: 'page 1',
        },
        {
          issue: 'Missing outgoing transition for input symbol 1 from state q0 and symbol 0 from q2.',
          severity: 'High',
          fix: 'Every DFA state must define a transition for every symbol in {0, 1}. Add a self-loop on q0 for 1 and direct q2 on 0 back to q1 (or a dead state).',
          page: 'page 1',
        },
        {
          issue: 'Transition arrow from q1 to q2 lacks a sharp arrowhead pointing into q2.',
          severity: 'Low',
          fix: 'Add a clear arrowhead on the destination side of the shaft and place the label "1" cleanly beside the arc.',
          page: 'page 1',
        },
      ],
    },
    {
      id: 'pack-seed-er',
      type: 'ER',
      diagramType: 'ER Diagram',
      title: 'University course enrollment schema',
      summary: 'Missing cardinality labels on Enrolls diamond and un-underlined primary key IDs.',
      pageRange: 'page 2',
      createdAt: '2026-12-22T14:30:00.000Z',
      sampleKey: 'er',
      elements: ['Student (entity)', 'Course (entity)', 'Enrolls (relationship)', 'RollNo', 'CourseID', 'Age'],
      errors: [
        {
          issue: 'Relationship diamond "Enrolls" is missing cardinality ratios between Student and Course.',
          severity: 'High',
          fix: 'Label the ratio as M:N near the Student and Course connectors, and double-line total participation if every enrollment requires both entities.',
          page: 'page 2',
        },
        {
          issue: 'Primary key attribute "CourseID" is not underlined inside its oval.',
          severity: 'Medium',
          fix: 'Underline key attributes clearly so primary keys stand apart from ordinary descriptive attributes.',
          page: 'page 2',
        },
        {
          issue: 'Derived attribute "Age" uses a solid oval border instead of a dashed oval.',
          severity: 'Low',
          fix: 'Redraw the Age attribute oval with a dashed stroke to show it is computed from DateOfBirth.',
          page: 'page 2',
        },
      ],
    },
    {
      id: 'pack-seed-flow',
      type: 'FLOW',
      diagramType: 'Flowchart',
      title: 'ATM withdrawal validation flow',
      summary: 'Unlabeled decision diamond branches and a rectangle used where Start/End ovals belong.',
      pageRange: 'page 1',
      createdAt: '2026-12-24T11:05:00.000Z',
      sampleKey: 'flowchart',
      elements: ['Start', 'Read PIN', 'Balance >= Amount?', 'Dispense Cash', 'End'],
      errors: [
        {
          issue: 'Decision diamond "Balance >= Amount?" has two outgoing arrows without Yes/No labels.',
          severity: 'High',
          fix: 'Label the outgoing paths "Yes" and "No" directly next to the diamond exits so branch logic is unambiguous.',
          page: 'page 1',
        },
        {
          issue: 'Start and End symbols are drawn as sharp rectangles instead of rounded terminators.',
          severity: 'Medium',
          fix: 'Use oval/stadium terminator shapes exclusively for Start and End nodes; reserve rectangles for processing steps.',
          page: 'page 1',
        },
        {
          issue: '"Read PIN" uses a process rectangle rather than an Input/Output parallelogram.',
          severity: 'Low',
          fix: 'Redraw "Read PIN" as a slanted parallelogram to distinguish user input from internal computation.',
          page: 'page 1',
        },
      ],
    },
    {
      id: 'pack-seed-uml',
      type: 'UML',
      diagramType: 'UML',
      title: 'Library loan class hierarchy',
      summary: 'Inheritance arrow uses a filled arrowhead and aggregation diamond sits on the part side.',
      pageRange: 'page 2',
      createdAt: '2026-12-26T16:40:00.000Z',
      sampleKey: 'uml',
      elements: ['Member', 'StudentMember', 'Library', 'Book', 'borrow()'],
      errors: [
        {
          issue: 'Inheritance line from StudentMember to Member uses a solid black arrowhead instead of a hollow triangle.',
          severity: 'High',
          fix: 'Replace the solid head with an unfilled hollow triangle pointing directly to the superclass Member.',
          page: 'page 2',
        },
        {
          issue: 'Aggregation diamond between Library and Book is placed on the Book (part) end.',
          severity: 'Medium',
          fix: 'Move the hollow diamond to the owner/whole side (Library) and add multiplicity labels (1 to 0..*).',
          page: 'page 2',
        },
        {
          issue: 'Attributes in Book omit visibility markers (+, -, #).',
          severity: 'Low',
          fix: 'Prefix each attribute and method with its access marker, such as "- title: String" and "+ borrow(): void".',
          page: 'page 2',
        },
      ],
    },
  ];

  /**
   * Tokenize text into lowercase meaningful terms for TF-IDF indexing.
   */
  function tokenize(text) {
    if (!text || typeof text !== 'string') return [];
    const cleaned = text
      .toLowerCase()
      .replace(/ε|epsilon/g, ' epsilon ')
      .replace(/δ|delta/g, ' delta ')
      .replace(/σ|sigma/g, ' sigma ')
      .replace(/[^a-z0-9+:#-]+/g, ' ')
      .trim();
    if (!cleaned) return [];
    return cleaned
      .split(/\s+/)
      .filter((tok) => tok.length >= 2 || tok === '0' || tok === '1' || tok === '+' || tok === '-')
      .filter((tok) => !STOP_WORDS.has(tok));
  }

  /**
   * Split an array of { page, text } documents into overlapping chunks.
   * Default: chunkSize = 800 characters, overlap = 150 characters.
   */
  function chunkPages(pagesText, options) {
    const chunkSize = Math.max(100, (options && options.chunkSize) || DEFAULT_CHUNK_SIZE);
    const overlap = Math.min(
      Math.floor(chunkSize * 0.5),
      Math.max(0, options && typeof options.overlap === 'number' ? options.overlap : DEFAULT_CHUNK_OVERLAP)
    );
    const step = Math.max(1, chunkSize - overlap);
    const chunks = [];
    let chunkIndex = 1;

    (pagesText || []).forEach((entry) => {
      const pageNum = Number(entry.page) || 1;
      const raw = String(entry.text || '').replace(/\r\n/g, '\n').trim();
      if (!raw) return;

      if (raw.length <= chunkSize) {
        chunks.push({
          id: 'chunk-' + chunkIndex++,
          page: pageNum,
          pageLabel: 'page ' + pageNum,
          section: entry.title || 'Syllabus page ' + pageNum,
          text: raw,
        });
        return;
      }

      let start = 0;
      while (start < raw.length) {
        let end = Math.min(raw.length, start + chunkSize);
        // Try to end cleanly on a sentence or whitespace boundary when not at the end
        if (end < raw.length) {
          const slice = raw.slice(start, end);
          const lastPara = slice.lastIndexOf('\n\n');
          const lastDot = slice.lastIndexOf('. ');
          const lastSpace = slice.lastIndexOf(' ');
          if (lastPara > chunkSize * 0.55) {
            end = start + lastPara + 2;
          } else if (lastDot > chunkSize * 0.55) {
            end = start + lastDot + 2;
          } else if (lastSpace > chunkSize * 0.55) {
            end = start + lastSpace + 1;
          }
        }
        const text = raw.slice(start, end).trim();
        if (text.length > 0) {
          chunks.push({
            id: 'chunk-' + chunkIndex++,
            page: pageNum,
            pageLabel: 'page ' + pageNum,
            section: entry.title || 'Syllabus page ' + pageNum,
            text,
          });
        }
        if (end >= raw.length) break;
        let nextStart = end - overlap;
        if (nextStart > start) {
          const nextSpace = raw.indexOf(' ', nextStart);
          if (nextSpace !== -1 && nextSpace < end - 20) {
            nextStart = nextSpace + 1;
          }
          start = nextStart;
        } else {
          start = start + step;
        }
      }
    });

    return chunks;
  }

  /**
   * Build a TF-IDF index over an array of chunk objects.
   */
  function buildTfidfIndex(chunks) {
    const docs = chunks || [];
    const N = docs.length;
    const df = Object.create(null);
    const docTermFreqs = docs.map((chunk) => {
      const tokens = tokenize(chunk.text + ' ' + (chunk.section || ''));
      const tf = Object.create(null);
      const seen = new Set();
      tokens.forEach((tok) => {
        tf[tok] = (tf[tok] || 0) + 1;
        seen.add(tok);
      });
      seen.forEach((tok) => {
        df[tok] = (df[tok] || 0) + 1;
      });
      return { tf, total: tokens.length || 1 };
    });

    const idf = Object.create(null);
    Object.keys(df).forEach((term) => {
      idf[term] = Math.log((N + 1) / (df[term] + 1)) + 1;
    });

    const vectors = docTermFreqs.map(({ tf, total }) => {
      const vec = Object.create(null);
      let normSq = 0;
      Object.keys(tf).forEach((term) => {
        const w = (tf[term] / total) * (idf[term] || 1);
        vec[term] = w;
        normSq += w * w;
      });
      return { vec, norm: Math.sqrt(normSq) || 1 };
    });

    return { chunks: docs, idf, vectors, vocabSize: Object.keys(df).length };
  }

  /**
   * Compute cosine similarity search returning top-k chunks for a query string.
   */
  function searchChunks(index, query, k) {
    if (!index || !index.chunks || index.chunks.length === 0) return [];
    const topK = Math.max(1, Math.min(index.chunks.length, Number(k) || 3));
    const qTokens = tokenize(query);
    if (qTokens.length === 0) {
      return index.chunks.slice(0, topK).map((c) => Object.assign({}, c, { score: 0 }));
    }

    const qTf = Object.create(null);
    qTokens.forEach((tok) => {
      qTf[tok] = (qTf[tok] || 0) + 1;
    });

    const qVec = Object.create(null);
    let qNormSq = 0;
    Object.keys(qTf).forEach((term) => {
      const idfVal = index.idf[term] || 0;
      if (idfVal <= 0) return;
      const w = (qTf[term] / qTokens.length) * idfVal;
      qVec[term] = w;
      qNormSq += w * w;
    });
    const qNorm = Math.sqrt(qNormSq);

    const scored = index.chunks.map((chunk, idx) => {
      if (qNorm === 0) {
        return Object.assign({}, chunk, { score: 0 });
      }
      const { vec, norm } = index.vectors[idx];
      let dot = 0;
      Object.keys(qVec).forEach((term) => {
        if (vec[term]) dot += qVec[term] * vec[term];
      });
      const score = dot / (qNorm * norm);
      return Object.assign({}, chunk, { score: Number(score.toFixed(4)) });
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  /**
   * Determine whether a set of retrieved chunks actually grounds the question.
   */
  function isQuestionGrounded(query, retrievedChunks, minScore) {
    const q = String(query || '').toLowerCase();
    // Explicit off-syllabus historical/trivia patterns guard
    if (/\b(who invented|when was .* invented|born|biography|history of|who created|author of)\b/i.test(q)) {
      return false;
    }
    const threshold = typeof minScore === 'number' ? minScore : 0.08;
    if (!retrievedChunks || retrievedChunks.length === 0) return false;
    return (retrievedChunks[0].score || 0) >= threshold;
  }

  /**
   * Local extractive answer synthesizer used when Puter sign-in is unavailable
   * or as a deterministic grounded verifier over retrieved PDF chunks.
   */
  function buildExtractiveAnswer(query, retrievedChunks) {
    if (!isQuestionGrounded(query, retrievedChunks)) {
      return {
        grounded: false,
        answer: REFUSAL_MESSAGE,
        citations: [],
      };
    }

    const qTokens = new Set(tokenize(query));
    const scoredSentences = [];

    retrievedChunks.forEach((chunk) => {
      const sentences = chunk.text
        .replace(/\n+/g, ' ')
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 25);

      sentences.forEach((sentence) => {
        const sTokens = tokenize(sentence);
        let overlap = 0;
        sTokens.forEach((t) => {
          if (qTokens.has(t)) overlap += 1;
        });
        if (overlap > 0) {
          scoredSentences.push({
            sentence,
            overlap,
            page: chunk.pageLabel,
            score: overlap + (chunk.score || 0) * 3,
          });
        }
      });
    });

    if (scoredSentences.length === 0) {
      return {
        grounded: false,
        answer: REFUSAL_MESSAGE,
        citations: [],
      };
    }

    scoredSentences.sort((a, b) => b.score - a.score);
    const chosen = scoredSentences.slice(0, 2);
    const citations = Array.from(new Set(chosen.map((item) => item.page)));
    const answerText = chosen.map((item) => item.sentence).join(' ');

    return {
      grounded: true,
      answer: answerText,
      citations,
    };
  }

  /**
   * Normalize severity string to "High" | "Medium" | "Low".
   */
  function normalizeSeverity(value) {
    const s = String(value || '').trim().toLowerCase();
    if (s.startsWith('h') || s.includes('crit') || s.includes('major')) return 'High';
    if (s.startsWith('m') || s.includes('warn') || s.includes('mod')) return 'Medium';
    return 'Low';
  }

  /**
   * Extract & validate strict audit JSON from an AI response string.
   */
  function parseAuditJson(rawResponse) {
    if (!rawResponse || typeof rawResponse !== 'string') {
      throw new Error('Empty response received from the model.');
    }

    // Strip markdown code fences if present
    let candidate = rawResponse.trim();
    const fenceMatch = candidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      candidate = fenceMatch[1].trim();
    }

    // Find first JSON object bounds if extra commentary leaked around it
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      candidate = candidate.slice(firstBrace, lastBrace + 1);
    }

    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Model response was not a JSON object.');
    }

    if (parsed.refused === true || parsed.error === 'non_diagram' || parsed.error === 'exam_copy') {
      return {
        refused: true,
        reason: String(
          parsed.reason ||
            parsed.summary ||
            'I can only audit hand-drawn academic diagrams (DFA/NFA, Flowchart, ER, UML), not unrelated photos or solved-exam copy requests.'
        ),
        title: String(parsed.title || 'Submission declined'),
        elements: [],
        errors: [],
        summary: String(parsed.summary || parsed.reason || ''),
      };
    }

    const rawErrors = Array.isArray(parsed.errors) ? parsed.errors : [];
    const normalizedErrors = rawErrors.map((err, idx) => {
      const pageRaw = String((err && err.page) || 'page 1').trim();
      const pageNorm = /^page\s*\d+/i.test(pageRaw)
        ? pageRaw.toLowerCase().replace(/^page\s*(\d+)/, 'page $1')
        : pageRaw.match(/\d+/)
          ? 'page ' + pageRaw.match(/\d+/)[0]
          : 'page 1';
      return {
        issue: String((err && err.issue) || 'Notation issue ' + (idx + 1)).trim(),
        severity: normalizeSeverity(err && err.severity),
        fix: String((err && err.fix) || 'Verify against your indexed syllabus PDF.').trim(),
        page: pageNorm,
      };
    });

    const elements = Array.isArray(parsed.elements)
      ? parsed.elements.map((el) => String(el).trim()).filter(Boolean)
      : [];

    return {
      refused: false,
      title: String(parsed.title || 'Diagram Audit').trim(),
      elements,
      errors: normalizedErrors,
      summary: String(
        parsed.summary ||
          (normalizedErrors.length === 0
            ? 'No notation defects detected against your indexed guide.'
            : normalizedErrors.length + ' notation fixes identified before submission.')
      ).trim(),
    };
  }

  /**
   * Collect unique prioritized weak issues from Study Packs & recent audits.
   */
  function collectWeakTopics(studyPacks) {
    const severityRank = { High: 3, Medium: 2, Low: 1 };
    const candidates = [];
    const seen = new Set();

    (studyPacks || []).forEach((pack) => {
      const typeLabel = String(pack.type || 'DIAGRAM').toUpperCase();
      (pack.errors || []).forEach((err) => {
        const cleanIssue = String(err.issue || '').trim();
        if (!cleanIssue) return;
        const shortTopic = shortenTopic(cleanIssue, typeLabel);
        const key = (typeLabel + '|' + shortTopic).toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push({
          topic: shortTopic,
          fullIssue: cleanIssue,
          diagramType: typeLabel,
          priority: normalizeSeverity(err.severity),
          rank: severityRank[normalizeSeverity(err.severity)],
          page: err.page || 'page 1',
          fix: err.fix || '',
          sourceTitle: pack.title || 'Study Pack',
        });
      });
    });

    candidates.sort((a, b) => b.rank - a.rank);
    return candidates;
  }

  const TRAILING_DANGLING = new Set([
    'a', 'an', 'the', 'as', 'at', 'by', 'for', 'from', 'has', 'have', 'in',
    'into', 'is', 'are', 'of', 'on', 'or', 'that', 'to', 'two', 'uses', 'used',
    'with', 'without', 'which', 'and', 'but',
  ]);

  function shortenTopic(issueText, typeLabel) {
    const clean = String(issueText || '').replace(/\.$/, '').trim();
    // Map common CS notation flaws to crisp revision topics
    if (/single circle|double circle/i.test(clean)) return typeLabel + ': Double-circle accepting state';
    if (/missing outgoing transition|dead state|skip a transition/i.test(clean)) return typeLabel + ': Complete transition edges';
    if (/arrowhead/i.test(clean) && typeLabel === 'DFA') return typeLabel + ': Transition arrowheads & labels';
    if (/cardinality/i.test(clean)) return typeLabel + ': Relationship cardinality labels';
    if (/underlined|primary key/i.test(clean)) return typeLabel + ': Underlined primary keys';
    if (/derived attribute|dashed oval/i.test(clean)) return typeLabel + ': Dashed derived attribute ovals';
    if (/yes\/no|decision diamond/i.test(clean)) return typeLabel + ': Decision branch Yes/No labels';
    if (/start and end|terminator/i.test(clean)) return typeLabel + ': Oval Start/End terminators';
    if (/parallelogram|read pin/i.test(clean)) return typeLabel + ': Input/Output parallelograms';
    if (/inheritance|hollow triang/i.test(clean)) return typeLabel + ': Hollow triangle inheritance';
    if (/aggregation|composition|part side/i.test(clean)) return typeLabel + ': Whole-side aggregation diamond';
    if (/visibility/i.test(clean)) return typeLabel + ': Visibility markers (+, -, #)';

    const words = clean.split(/\s+/);
    let chosen = words.slice(0, Math.min(7, words.length));
    while (chosen.length > 3 && TRAILING_DANGLING.has(chosen[chosen.length - 1].toLowerCase().replace(/[^a-z]/g, ''))) {
      chosen.pop();
    }
    const phrase = chosen.join(' ');
    return typeLabel + ': ' + phrase.charAt(0).toUpperCase() + phrase.slice(1);
  }

  /**
   * Real Plan-Act-Observe Practice Planner loop strictly capped at MAX_PLAN_STEPS (5).
   * Calls add_slot(topic, priority, day) up to 5 times.
   */
  function buildPracticePlan(studyPacks, options) {
    const maxSteps = Math.min(
      MAX_PLAN_STEPS,
      Math.max(1, (options && Number(options.maxSteps)) || MAX_PLAN_STEPS)
    );
    const topics = collectWeakTopics(studyPacks);
    const dayLoad = { MON: 0, TUE: 0, WED: 0, THU: 0, FRI: 0 };
    const slots = [];
    const steps = [];

    function add_slot(topic, priority, day) {
      const slot = {
        id: 'slot-' + (slots.length + 1),
        topic: topic.topic,
        fullIssue: topic.fullIssue,
        diagramType: topic.diagramType,
        priority: normalizeSeverity(priority),
        day,
        page: topic.page,
        fix: topic.fix,
        duration: priority === 'High' ? '25 min' : priority === 'Medium' ? '20 min' : '15 min',
      };
      slots.push(slot);
      dayLoad[day] += 1;
      return { ok: true, slotCount: slots.length, dayLoad: dayLoad[day] };
    }

    // Plan-Act-Observe loop (strictly bounded by maxSteps)
    let stepNum = 0;
    const pickedIndices = new Set();

    while (stepNum < maxSteps && pickedIndices.size < topics.length) {
      stepNum += 1;
      // PLAN: pick highest-severity topic with diagram-type diversity across the week
      const usedTypes = new Set(slots.map((s) => s.diagramType));
      let bestIdx = -1;
      let bestScore = -1;

      for (let i = 0; i < topics.length; i++) {
        if (pickedIndices.has(i)) continue;
        const diversityBonus = usedTypes.has(topics[i].diagramType) ? 0 : 0.6;
        const score = topics[i].rank + diversityBonus - i * 0.01;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }

      if (bestIdx === -1) break;
      pickedIndices.add(bestIdx);
      const chosen = topics[bestIdx];

      // Spread high-priority items toward earlier days while avoiding overload
      const targetDay = WEEK_DAYS[(stepNum - 1) % WEEK_DAYS.length];

      // ACT: execute add_slot tool call
      const actionCall =
        'add_slot("' + chosen.topic.replace(/"/g, "'") + '", "' + chosen.priority + '", "' + targetDay + '")';
      const result = add_slot(chosen, chosen.priority, targetDay);

      // OBSERVE: record structured trace
      const observation =
        result.ok
          ? 'Scheduled on ' + targetDay + ' (' + result.slotCount + '/' + maxSteps + ' slots filled).'
          : 'Slot rejected.';

      steps.push({
        step: stepNum,
        plan: 'Prioritize ' + chosen.priority + ' ' + chosen.diagramType + ' gap (' + chosen.page + ')',
        action: actionCall,
        observe: observation,
      });
    }

    return {
      dayOrder: WEEK_DAYS.slice(),
      slots,
      steps,
      stepsUsed: steps.length,
      maxSteps,
      limitReached: steps.length >= maxSteps,
      remainingPool: Math.max(0, topics.length - pickedIndices.size),
    };
  }

  /**
   * Shorten diagram type string to compact card badge (DFA, ER, FLOW, UML).
   */
  function getTypeBadge(diagramType) {
    const t = String(diagramType || '').toUpperCase();
    if (t.includes('DFA') || t.includes('NFA') || t.includes('AUTO')) return 'DFA';
    if (t.includes('ER')) return 'ER';
    if (t.includes('FLOW')) return 'FLOW';
    if (t.includes('UML')) return 'UML';
    return 'DIA';
  }

  /**
   * Compute compact page range label (e.g. "page 1" or "pages 1–2").
   */
  function computePageRange(errors) {
    const nums = [];
    (errors || []).forEach((err) => {
      const m = String((err && err.page) || '').match(/\d+/);
      if (m) nums.push(Number(m[0]));
    });
    if (nums.length === 0) return 'page 1';
    const min = Math.min.apply(null, nums);
    const max = Math.max.apply(null, nums);
    return min === max ? 'page ' + min : 'pages ' + min + '–' + max;
  }

  return {
    DEFAULT_CHUNK_SIZE,
    DEFAULT_CHUNK_OVERLAP,
    MAX_PLAN_STEPS,
    WEEK_DAYS,
    REFUSAL_MESSAGE,
    DEFAULT_PDF_META,
    SEED_STUDY_PACKS,
    tokenize,
    chunkPages,
    buildTfidfIndex,
    searchChunks,
    isQuestionGrounded,
    buildExtractiveAnswer,
    normalizeSeverity,
    parseAuditJson,
    collectWeakTopics,
    buildPracticePlan,
    getTypeBadge,
    computePageRange,
  };
});
