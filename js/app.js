/**
 * AI CampusMate: DiagramCritic
 * Pure vanilla JS client-side controller with Puter.js v2 Auth (Login / Logout / Guest),
 * PDF.js indexing, TF-IDF cosine RAG, Gemini Vision auditing, TTS Audio Brief,
 * localStorage Study Packs + Cloud KV sync, and capped 5-step Practice Planner.
 * Zero React, zero backend server, zero API keys.
 */
(function () {
  'use strict';

  const RAG = window.CampusRAG;
  if (!RAG) {
    console.error('CampusRAG engine failed to load.');
    return;
  }

  const STORAGE_PACKS_KEY = 'campusmate_study_packs_v1';
  const STORAGE_PDF_KEY = 'campusmate_indexed_pdf_v1';
  const PUTER_KV_KEY = 'campusmate_study_packs';
  const PRIMARY_MODEL = 'google/gemini-3.8-flash';
  const FALLBACK_MODEL = 'google/gemini-3.5-flash-lite';
  const MAX_IMAGE_DIM = 768;

  // Offline preview fixtures shown only when user explicitly chooses offline preview
  const SAMPLE_OFFLINE_AUDITS = {
    dfa: {
      refused: false,
      title: 'Binary strings ending in 01 (sample DFA)',
      elements: ['start arrow → q0', 'q0', 'q1', 'q2 (single circle)', 'edge q0→q1 (0)', 'edge q1→q2 (1)'],
      summary: 'Offline sample preview against automata_notation.pdf.',
      errors: [
        {
          issue: 'Accepting state q2 is drawn as a single circle instead of concentric double circles.',
          severity: 'High',
          fix: 'Draw a second concentric circle around q2 so the accepting state is visually distinct from ordinary states.',
          page: 'page 1',
        },
        {
          issue: 'Missing outgoing transition for input 1 from q0 and input 0 from q2.',
          severity: 'High',
          fix: 'A DFA cannot skip a transition. Add a self-loop labeled 1 on q0 and route q2 on 0 back to q1 (or a dead state with self-loops).',
          page: 'page 1',
        },
        {
          issue: 'Transition from q1 to q2 lacks a distinct arrowhead on the destination end.',
          severity: 'Low',
          fix: 'Finish the arrow shaft with a clear arrowhead pointing to q2 and keep the label "1" beside it.',
          page: 'page 1',
        },
      ],
    },
    er: {
      refused: false,
      title: 'Course enrollment schema (sample ER)',
      elements: ['Student (entity)', 'Course (entity)', 'Enrolls (relationship)', 'RollNo', 'CourseID', 'Age'],
      summary: 'Offline sample preview against automata_notation.pdf.',
      errors: [
        {
          issue: 'Relationship diamond "Enrolls" omits cardinality ratios on Student and Course connectors.',
          severity: 'High',
          fix: 'Add explicit cardinality labels (M:N) beside the entity links and double lines for total participation where required.',
          page: 'page 2',
        },
        {
          issue: 'Primary key attribute "CourseID" is not underlined inside its oval.',
          severity: 'Medium',
          fix: 'Draw a clean underline beneath CourseID to distinguish it as the entity primary key.',
          page: 'page 2',
        },
        {
          issue: 'Derived attribute "Age" is drawn with a solid border instead of a dashed oval.',
          severity: 'Low',
          fix: 'Switch Age to a dashed-border oval to show it is calculated from DateOfBirth.',
          page: 'page 2',
        },
      ],
    },
    scenery: {
      refused: true,
      title: 'Non-diagram photo declined',
      reason:
        'This image depicts outdoor scenery (mountains, sun, and trees) rather than a CS diagram. Upload a clear photo of a DFA/NFA, Flowchart, ER Diagram, or UML sketch.',
      elements: [],
      errors: [],
      summary: 'Declined non-diagram upload.',
    },
  };

  // Application State
  const state = {
    signedIn: false,
    guestMode: false,
    user: null,
    activeView: 'audit',
    diagramType: 'DFA/NFA',
    language: 'en',
    audioLanguage: 'en',
    sketchDataUrl: '',
    sketchLabel: '',
    sketchSampleKey: null,
    pdfMeta: null,
    chunks: [],
    tfidfIndex: null,
    topK: 3,
    currentAudit: null,
    currentDebug: { chunks: [], rawJson: '' },
    lastChatChunks: [],
    studyPacks: [],
    chatHistory: [],
    currentPlan: null,
    activeAudioEl: null,
    isRunningAudit: false,
    isSendingChat: false,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(message) {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 3200);
  }

  function hasPuter() {
    return typeof window.puter !== 'undefined' && window.puter && window.puter.auth;
  }

  function waitForPuter(maxMs) {
    return new Promise((resolve) => {
      if (hasPuter()) {
        resolve(true);
        return;
      }
      const start = Date.now();
      const timer = setInterval(() => {
        if (hasPuter()) {
          clearInterval(timer);
          resolve(true);
        } else if (Date.now() - start >= (maxMs || 2500)) {
          clearInterval(timer);
          resolve(false);
        }
      }, 100);
    });
  }

  function isPuterSignedIn() {
    try {
      return Boolean(
        hasPuter() &&
          typeof window.puter.auth.isSignedIn === 'function' &&
          window.puter.auth.isSignedIn()
      );
    } catch (_err) {
      return false;
    }
  }

  function isAuthOrNetworkError(err) {
    const msg = String((err && (err.message || err.error || err)) || '').toLowerCase();
    return (
      msg.includes('auth') ||
      msg.includes('sign') ||
      msg.includes('login') ||
      msg.includes('popup') ||
      msg.includes('token') ||
      msg.includes('network') ||
      msg.includes('fetch') ||
      msg.includes('unauthorized') ||
      msg.includes('401') ||
      msg.includes('403') ||
      msg.includes('cancelled') ||
      msg.includes('canceled')
    );
  }

  // ==========================================================================
  // Auth / Session Management (Puter.js v2)
  // ==========================================================================

  function updateAccountUi() {
    const dot = $('account-status-dot');
    const nameEl = $('account-username');
    const actionBtn = $('auth-action-btn');

    if (state.signedIn && state.user) {
      const uname = state.user.username || state.user.name || 'student';
      nameEl.textContent = '@' + uname;
      dot.classList.add('is-online');
      actionBtn.textContent = 'Logout';
    } else {
      nameEl.textContent = '@guest';
      dot.classList.remove('is-online');
      actionBtn.textContent = 'Sign in';
    }
  }

  function showLoginScreen() {
    $('login-screen').hidden = false;
    $('app-shell').hidden = true;
    $('login-error').hidden = true;
    $('login-error').textContent = '';
  }

  function showWorkspace() {
    $('login-screen').hidden = true;
    $('app-shell').hidden = false;
    updateAccountUi();
  }

  async function signInWithPuter(fromLoginScreen) {
    const ready = await waitForPuter(2500);
    if (!ready) {
      const msg = 'Puter.js could not load. Check your internet connection or use preview mode.';
      if (fromLoginScreen) {
        $('login-error').textContent = msg;
        $('login-error').hidden = false;
      } else {
        showToast(msg);
      }
      return false;
    }

    const loginBtn = $('login-puter-btn');
    const spinner = $('login-btn-spinner');
    const label = $('login-btn-label');

    if (fromLoginScreen) {
      loginBtn.disabled = true;
      spinner.hidden = false;
      label.textContent = 'Signing in…';
      $('login-error').hidden = true;
    }

    try {
      await window.puter.auth.signIn();
      const user = await window.puter.auth.getUser();
      state.signedIn = true;
      state.guestMode = false;
      state.user = user || { username: 'student' };
      showWorkspace();
      showToast('Signed in as @' + (state.user.username || 'student'));
      return true;
    } catch (err) {
      const msg = 'Sign-in was cancelled or blocked. Allow popups for Puter or preview without signing in.';
      if (fromLoginScreen) {
        $('login-error').textContent = msg;
        $('login-error').hidden = false;
      } else {
        showToast('Sign-in cancelled.');
      }
      return false;
    } finally {
      if (fromLoginScreen) {
        loginBtn.disabled = false;
        spinner.hidden = true;
        label.textContent = 'Sign in with Puter';
      }
    }
  }

  async function signOutFromPuter() {
    stopAudio();
    try {
      if (hasPuter() && typeof window.puter.auth.signOut === 'function' && state.signedIn) {
        await window.puter.auth.signOut();
      }
    } catch (_err) {
      // Clear local session state regardless
    }

    state.signedIn = false;
    state.guestMode = false;
    state.user = null;
    clearSketchPreview();
    state.currentAudit = null;
    state.currentDebug = { chunks: [], rawJson: '' };
    state.lastChatChunks = [];
    resetToAuditInput();
    seedChatWelcome();
    renderChatChunks();
    switchView('audit');
    showLoginScreen();
    showToast('Signed out.');
  }

  function enterGuestMode() {
    state.signedIn = false;
    state.guestMode = true;
    state.user = null;
    showWorkspace();
    showToast('Previewing in guest mode. Sign in anytime for live AI.');
  }

  async function bootstrapAuth() {
    const ready = await waitForPuter(2200);
    if (ready && isPuterSignedIn()) {
      try {
        const user = await window.puter.auth.getUser();
        state.signedIn = true;
        state.guestMode = false;
        state.user = user || { username: 'student' };
        showWorkspace();
        return;
      } catch (_err) {
        // Fall through to login screen
      }
    }
    showLoginScreen();
  }

  async function ensureSignedInForAi() {
    if (state.signedIn && isPuterSignedIn()) return true;
    return await signInWithPuter(false);
  }

  // ==========================================================================
  // Persistence (localStorage)
  // ==========================================================================

  function loadStudyPacks() {
    try {
      const raw = localStorage.getItem(STORAGE_PACKS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch (_err) {
      // Ignore corrupt storage
    }
    const seeded = JSON.parse(JSON.stringify(RAG.SEED_STUDY_PACKS));
    saveStudyPacks(seeded);
    return seeded;
  }

  function saveStudyPacks(packs) {
    state.studyPacks = packs;
    try {
      localStorage.setItem(STORAGE_PACKS_KEY, JSON.stringify(packs));
    } catch (_err) {
      showToast('Could not save to browser storage (quota full).');
    }
  }

  function loadPdfIndex() {
    let meta = null;
    try {
      const raw = localStorage.getItem(STORAGE_PDF_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.pagesText) && parsed.pagesText.length > 0) {
          meta = parsed;
        }
      }
    } catch (_err) {
      meta = null;
    }
    applyPdfMeta(meta || RAG.DEFAULT_PDF_META);
  }

  function applyPdfMeta(meta) {
    state.pdfMeta = meta;
    state.chunks = RAG.chunkPages(meta.pagesText, {
      chunkSize: RAG.DEFAULT_CHUNK_SIZE,
      overlap: RAG.DEFAULT_CHUNK_OVERLAP,
    });
    state.tfidfIndex = RAG.buildTfidfIndex(state.chunks);

    const fileEl = $('pdf-filename');
    const statsEl = $('pdf-stats');
    const chatNoteEl = $('chat-pdf-note');
    const pageWord = meta.pages === 1 ? 'page' : 'pages';
    if (fileEl) fileEl.textContent = meta.fileName;
    if (statsEl) {
      statsEl.textContent =
        meta.pages + ' ' + pageWord + ' · ' + state.chunks.length + ' chunks · Indexed locally';
    }
    if (chatNoteEl) {
      chatNoteEl.textContent =
        'Searching ' +
        meta.fileName +
        ' (' +
        state.chunks.length +
        ' chunks) · 800-char chunks, 150 overlap';
    }
  }

  function syncTopK(value) {
    const k = Math.max(2, Math.min(6, Number(value) || 3));
    state.topK = k;
    const auditSlider = $('audit-top-k-slider');
    const auditVal = $('audit-top-k-value');
    const chatSlider = $('top-k-slider');
    const chatVal = $('top-k-value');
    if (auditSlider) auditSlider.value = String(k);
    if (auditVal) auditVal.textContent = String(k);
    if (chatSlider) chatSlider.value = String(k);
    if (chatVal) chatVal.textContent = String(k);
  }

  // ==========================================================================
  // Canvas-drawn Sample Sketches
  // ==========================================================================

  function drawNotebookPaper(ctx, w, h) {
    ctx.fillStyle = '#fafcff';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.08)';
    ctx.lineWidth = 1;
    for (let x = 24; x < w; x += 24) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 24; y < h; y += 24) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  }

  function generateSampleDataUrl(key) {
    const canvas = document.createElement('canvas');
    const w = 680;
    const h = 380;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    drawNotebookPaper(ctx, w, h);

    ctx.strokeStyle = '#0f172a';
    ctx.fillStyle = '#0f172a';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (key === 'dfa') {
      ctx.font = '600 15px sans-serif';
      ctx.fillStyle = '#475569';
      ctx.fillText('DFA: strings ending in 01   Σ = {0, 1}', 36, 40);

      ctx.strokeStyle = '#0f172a';
      ctx.beginPath();
      ctx.moveTo(64, 195);
      ctx.lineTo(132, 195);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(122, 187);
      ctx.lineTo(134, 195);
      ctx.lineTo(122, 203);
      ctx.stroke();
      ctx.font = '13px monospace';
      ctx.fillStyle = '#0f172a';
      ctx.fillText('start', 64, 182);

      drawCircleState(ctx, 178, 195, 42, 'q0', false);
      drawCircleState(ctx, 358, 195, 42, 'q1', false);
      drawCircleState(ctx, 538, 195, 42, 'q2', false);

      ctx.font = '12px monospace';
      ctx.fillStyle = '#dc2626';
      ctx.fillText('end (missing 2nd ring)', 464, 260);

      ctx.strokeStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(358, 134, 24, 0.78 * Math.PI, 2.22 * Math.PI);
      ctx.stroke();
      ctx.font = 'bold 16px monospace';
      ctx.fillStyle = '#0f172a';
      ctx.fillText('0', 353, 102);

      ctx.beginPath();
      ctx.moveTo(222, 195);
      ctx.lineTo(314, 195);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(304, 187);
      ctx.lineTo(316, 195);
      ctx.lineTo(304, 203);
      ctx.stroke();
      ctx.fillText('0', 262, 182);

      ctx.beginPath();
      ctx.moveTo(402, 195);
      ctx.lineTo(494, 195);
      ctx.stroke();
      ctx.fillText('1', 442, 182);

      ctx.font = '13px sans-serif';
      ctx.fillStyle = '#64748b';
      ctx.fillText('? no edge for 1 from q0', 108, 304);
      ctx.fillText('? no edge for 0 from q2', 448, 304);
    } else if (key === 'er') {
      ctx.font = '600 15px sans-serif';
      ctx.fillStyle = '#475569';
      ctx.fillText('ER Schema: Student & Course Enrollment', 36, 40);

      ctx.strokeStyle = '#0f172a';
      ctx.strokeRect(66, 165, 136, 62);
      ctx.font = 'bold 17px sans-serif';
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.fillText('Student', 134, 202);

      ctx.beginPath();
      ctx.moveTo(340, 148);
      ctx.lineTo(416, 196);
      ctx.lineTo(340, 244);
      ctx.lineTo(264, 196);
      ctx.closePath();
      ctx.stroke();
      ctx.font = '600 15px sans-serif';
      ctx.fillText('Enrolls', 340, 202);

      ctx.strokeRect(478, 165, 136, 62);
      ctx.font = 'bold 17px sans-serif';
      ctx.fillText('Course', 546, 202);

      ctx.beginPath();
      ctx.moveTo(202, 196);
      ctx.lineTo(264, 196);
      ctx.moveTo(416, 196);
      ctx.lineTo(478, 196);
      ctx.stroke();

      drawOvalAttr(ctx, 134, 165, 92, 92, 'RollNo', false);
      drawOvalAttr(ctx, 134, 227, 134, 306, 'Age', false);
      drawOvalAttr(ctx, 546, 165, 546, 92, 'CourseID', false);
      ctx.textAlign = 'left';

      ctx.font = '12.5px monospace';
      ctx.fillStyle = '#dc2626';
      ctx.fillText('(cardinality missing on both sides)', 212, 286);
    } else if (key === 'flowchart') {
      ctx.font = '600 15px sans-serif';
      ctx.fillStyle = '#475569';
      ctx.fillText('Flowchart: ATM Withdrawal Check', 36, 40);

      ctx.strokeStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.strokeRect(270, 58, 140, 44);
      ctx.font = 'bold 14px sans-serif';
      ctx.fillStyle = '#0f172a';
      ctx.fillText('Start', 340, 86);

      ctx.beginPath();
      ctx.moveTo(340, 102);
      ctx.lineTo(340, 132);
      ctx.stroke();
      ctx.strokeRect(260, 132, 160, 44);
      ctx.fillText('Read PIN', 340, 160);

      ctx.beginPath();
      ctx.moveTo(340, 176);
      ctx.lineTo(340, 206);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(340, 206);
      ctx.lineTo(432, 256);
      ctx.lineTo(340, 306);
      ctx.lineTo(248, 256);
      ctx.closePath();
      ctx.stroke();
      ctx.font = '600 13px sans-serif';
      ctx.fillText('Balance >= Amt?', 340, 261);

      ctx.beginPath();
      ctx.moveTo(432, 256);
      ctx.lineTo(506, 256);
      ctx.moveTo(248, 256);
      ctx.lineTo(174, 256);
      ctx.stroke();
      ctx.strokeRect(506, 234, 130, 44);
      ctx.fillText('Dispense', 571, 261);
      ctx.strokeRect(44, 234, 130, 44);
      ctx.fillText('End', 109, 261);
      ctx.textAlign = 'left';
    } else if (key === 'uml') {
      ctx.font = '600 15px sans-serif';
      ctx.fillStyle = '#475569';
      ctx.fillText('UML Class Diagram: Library System', 36, 40);

      drawUmlBox(ctx, 90, 82, 180, 108, 'Member', ['name: String'], ['borrow()']);
      drawUmlBox(ctx, 90, 240, 180, 96, 'StudentMember', ['rollNo: String'], ['renew()']);
      ctx.beginPath();
      ctx.moveTo(180, 240);
      ctx.lineTo(180, 192);
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.moveTo(180, 190);
      ctx.lineTo(171, 206);
      ctx.lineTo(189, 206);
      ctx.closePath();
      ctx.fill();

      drawUmlBox(ctx, 410, 82, 180, 92, 'Library', ['branch: String'], ['catalog()']);
      drawUmlBox(ctx, 410, 240, 180, 96, 'Book', ['title: String'], ['issue()']);
      ctx.beginPath();
      ctx.moveTo(500, 174);
      ctx.lineTo(500, 240);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(500, 240);
      ctx.lineTo(490, 224);
      ctx.lineTo(500, 208);
      ctx.lineTo(510, 224);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = '#dbeafe';
      ctx.fillRect(0, 0, w, 250);
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(540, 90, 42, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.moveTo(40, 250);
      ctx.lineTo(190, 100);
      ctx.lineTo(340, 250);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.moveTo(220, 250);
      ctx.lineTo(400, 118);
      ctx.lineTo(580, 250);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#15803d';
      ctx.fillRect(0, 250, w, 130);
      ctx.fillStyle = '#78350f';
      ctx.fillRect(108, 220, 20, 58);
      ctx.fillStyle = '#166534';
      ctx.beginPath();
      ctx.arc(118, 202, 36, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '600 14px sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('Sunny mountains & tree photo (non-diagram refusal test)', 36, 352);
    }

    return canvas.toDataURL('image/png');
  }

  function drawCircleState(ctx, x, y, r, label, isDouble) {
    ctx.strokeStyle = '#0f172a';
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (isDouble) {
      ctx.beginPath();
      ctx.arc(x, y, r - 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  function drawOvalAttr(ctx, ex, ey, ox, oy, label, underlined) {
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ox, oy);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(ox, oy, 56, 26, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '13.5px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, ox, oy + 5);
    if (underlined) {
      ctx.beginPath();
      ctx.moveTo(ox - 26, oy + 9);
      ctx.lineTo(ox + 26, oy + 9);
      ctx.stroke();
    }
  }

  function drawUmlBox(ctx, x, y, w, h, title, attrs, methods) {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0f172a';
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.beginPath();
    ctx.moveTo(x, y + 32);
    ctx.lineTo(x + w, y + 32);
    ctx.moveTo(x, y + 66);
    ctx.lineTo(x + w, y + 66);
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(title, x + w / 2, y + 21);
    ctx.textAlign = 'left';
    ctx.font = '12px monospace';
    attrs.forEach((a, i) => ctx.fillText(a, x + 12, y + 53 + i * 16));
    methods.forEach((m, i) => ctx.fillText(m, x + 12, y + 86 + i * 16));
  }

  function resizeImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Selected file is not a valid image.'));
        img.onload = () => {
          const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(img.width, img.height));
          const targetW = Math.max(1, Math.round(img.width * scale));
          const targetH = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, targetW, targetH);
          ctx.drawImage(img, 0, 0, targetW, targetH);
          resolve(canvas.toDataURL('image/jpeg', 0.88));
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  // ==========================================================================
  // PDF.js Client-Side Extraction
  // ==========================================================================

  async function handlePdfUpload(file) {
    if (!file) return;
    if (typeof window.pdfjsLib === 'undefined') {
      showToast('PDF.js is still loading. Try again in a moment.');
      return;
    }

    showToast('Indexing ' + file.name + ' locally…');
    try {
      if (window.pdfjsLib.GlobalWorkerOptions) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }
      const buffer = await file.arrayBuffer();
      const doc = await window.pdfjsLib.getDocument({ data: buffer }).promise;
      const pagesText = [];

      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const text = content.items.map((item) => item.str || '').join(' ').replace(/\s+/g, ' ').trim();
        if (text) {
          pagesText.push({ page: p, title: file.name + ' — Page ' + p, text });
        }
      }

      if (pagesText.length === 0) {
        showToast('No selectable text found in that PDF.');
        return;
      }

      const meta = {
        fileName: file.name,
        pages: doc.numPages,
        source: 'uploaded',
        pagesText,
      };
      applyPdfMeta(meta);
      try {
        localStorage.setItem(STORAGE_PDF_KEY, JSON.stringify(meta));
      } catch (_err) {
        // Large PDFs stay indexed in memory
      }
      showToast('Indexed ' + file.name + ' (' + doc.numPages + ' pages).');
    } catch (err) {
      showToast('Could not read PDF: ' + (err && err.message ? err.message : 'invalid file'));
    }
  }

  // ==========================================================================
  // Navigation & Mobile Drawer
  // ==========================================================================

  function switchView(viewName) {
    state.activeView = viewName;
    ['audit', 'chat', 'packs', 'planner'].forEach((v) => {
      const sec = $('view-' + v);
      if (sec) sec.hidden = v !== viewName;
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      const active = btn.getAttribute('data-view') === viewName;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    closeMobileSidebar();

    if (viewName === 'packs') renderStudyPacks();
    if (viewName === 'planner' && !state.currentPlan) runPracticePlanner(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function openMobileSidebar() {
    $('sidebar').classList.add('is-open');
    $('sidebar-backdrop').hidden = false;
    $('mobile-menu-btn').setAttribute('aria-expanded', 'true');
  }

  function closeMobileSidebar() {
    $('sidebar').classList.remove('is-open');
    $('sidebar-backdrop').hidden = true;
    $('mobile-menu-btn').setAttribute('aria-expanded', 'false');
  }

  // ==========================================================================
  // VIEW 01: Audit Sketch
  // ==========================================================================

  function setDiagramType(type) {
    state.diagramType = type;
    document.querySelectorAll('.type-btn').forEach((btn) => {
      const selected = btn.getAttribute('data-diagram-type') === type;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }

  function setSketchPreview(dataUrl, label, sampleKey) {
    state.sketchDataUrl = dataUrl;
    state.sketchLabel = label;
    state.sketchSampleKey = sampleKey || null;
    $('sketch-preview-img').src = dataUrl;
    $('sketch-preview-label').textContent = label;
    $('dropzone-empty').hidden = true;
    $('dropzone-preview').hidden = false;
    hideAuditError();
  }

  function clearSketchPreview() {
    state.sketchDataUrl = '';
    state.sketchLabel = '';
    state.sketchSampleKey = null;
    $('sketch-preview-img').src = '';
    $('dropzone-preview').hidden = true;
    $('dropzone-empty').hidden = false;
    $('sketch-file-input').value = '';
    hideAuditError();
  }

  function hideAuditError() {
    const box = $('audit-error-box');
    box.hidden = true;
    box.innerHTML = '';
  }

  function showAuditError(message, options) {
    const box = $('audit-error-box');
    box.hidden = false;
    let html = '<div>' + escapeHtml(message) + '</div>';
    if (options && (options.showSignIn || options.showOfflinePreview)) {
      html += '<div class="alert-actions">';
      if (options.showSignIn) {
        html +=
          '<button type="button" id="inline-puter-signin-btn" class="btn btn-secondary btn-sm">Sign in with Puter</button>';
      }
      if (options.showOfflinePreview) {
        html +=
          '<button type="button" id="inline-offline-preview-btn" class="btn btn-ghost btn-sm">Preview offline sample</button>';
      }
      html += '</div>';
    }
    box.innerHTML = html;

    const signInBtn = $('inline-puter-signin-btn');
    if (signInBtn) {
      signInBtn.addEventListener('click', async () => {
        const ok = await signInWithPuter(false);
        if (ok) hideAuditError();
      });
    }

    const offlineBtn = $('inline-offline-preview-btn');
    if (offlineBtn && state.sketchSampleKey) {
      offlineBtn.addEventListener('click', () => {
        const fixture = SAMPLE_OFFLINE_AUDITS[state.sketchSampleKey];
        const queryText = state.diagramType + ' notation rules transitions states cardinality';
        const retrieved = RAG.searchChunks(state.tfidfIndex, queryText, state.topK);
        state.currentDebug = {
          chunks: retrieved,
          rawJson: JSON.stringify(fixture, null, 2),
        };
        renderAuditResults(fixture, state.sketchDataUrl, state.diagramType);
        showToast('Showing offline sample critique.');
      });
    }
  }

  async function callPuterChatWithFallback(args, options) {
    const baseOpts = Object.assign({}, options, { model: PRIMARY_MODEL });
    try {
      return await window.puter.ai.chat(args, baseOpts);
    } catch (err) {
      if (isAuthOrNetworkError(err)) throw err;
      return await window.puter.ai.chat(args, Object.assign({}, options, { model: FALLBACK_MODEL }));
    }
  }

  function extractPuterText(resp) {
    if (!resp) return '';
    if (typeof resp === 'string') return resp;
    if (resp.message && typeof resp.message.content === 'string') return resp.message.content;
    if (Array.isArray(resp.message && resp.message.content)) {
      return resp.message.content.map((p) => (typeof p === 'string' ? p : p.text || '')).join('');
    }
    if (typeof resp.text === 'string') return resp.text;
    return String(resp);
  }

  async function runAudit() {
    if (state.isRunningAudit) return;
    hideAuditError();

    if (!state.sketchDataUrl) {
      showAuditError('Upload a notebook photo or pick one of the 3 sample sketches first.');
      return;
    }

    // If guest clicks an AI action, smoothly prompt Puter sign-in on click
    if (!isPuterSignedIn()) {
      const signedIn = await ensureSignedInForAi();
      if (!signedIn) {
        showAuditError(
          'Sign in with Puter to run live AI analysis on your diagram.',
          {
            showSignIn: true,
            showOfflinePreview: Boolean(
              state.sketchSampleKey && SAMPLE_OFFLINE_AUDITS[state.sketchSampleKey]
            ),
          }
        );
        return;
      }
    }

    const btn = $('run-audit-btn');
    const spinner = $('audit-spinner');
    const label = $('run-audit-label');
    state.isRunningAudit = true;
    btn.disabled = true;
    spinner.hidden = false;
    label.textContent = 'Auditing…';

    const query =
      state.diagramType +
      ' notation rules final state transitions cardinality arrow symbols';
    const retrieved = RAG.searchChunks(state.tfidfIndex, query, state.topK);
    const contextText = retrieved.map((c) => '[' + c.pageLabel + '] ' + c.text).join('\n\n');

    const langInstruction =
      state.language === 'te'
        ? 'Write all human-readable fields ("title", "issue", "fix", "summary") in Telugu (తెలుగు), keeping JSON keys and "severity" values in English ("High", "Medium", "Low") and "page" as "page X".'
        : 'Write all fields in clear, concise English.';

    const prompt = [
      'You are AI CampusMate: DiagramCritic, a strict CS diagram reviewer.',
      'Expected diagram type: ' + state.diagramType + '.',
      'Use ONLY the syllabus notation rules below to critique the uploaded image.',
      'If the image is NOT an academic CS diagram (scenery, selfies, memes, receipts) OR asks to copy/solve an exam sheet, refuse by returning:',
      '{"refused":true,"title":"Submission declined","reason":"Brief reason explaining why","elements":[],"errors":[],"summary":""}',
      'Otherwise return STRICT raw JSON matching this schema:',
      '{"title":"","elements":[],"errors":[{"issue":"","severity":"High|Medium|Low","fix":"","page":"page X"}],"summary":""}',
      langInstruction,
      '',
      'Syllabus Notation Context:',
      contextText,
    ].join('\n');

    try {
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: state.sketchDataUrl } },
          ],
        },
      ];

      let rawResponse;
      try {
        rawResponse = await callPuterChatWithFallback(messages, {});
      } catch (firstErr) {
        if (isAuthOrNetworkError(firstErr)) throw firstErr;
        rawResponse = await window.puter.ai.chat(prompt, state.sketchDataUrl, {
          model: FALLBACK_MODEL,
        });
      }

      const rawText = extractPuterText(rawResponse);
      const parsed = RAG.parseAuditJson(rawText);

      state.currentDebug = {
        chunks: retrieved,
        rawJson: JSON.stringify(parsed, null, 2),
      };
      renderAuditResults(parsed, state.sketchDataUrl, state.diagramType);
    } catch (err) {
      showAuditError(
        'Could not complete AI audit (' +
          (err && err.message ? err.message : 'network or auth error') +
          ').',
        {
          showSignIn: true,
          showOfflinePreview: Boolean(
            state.sketchSampleKey && SAMPLE_OFFLINE_AUDITS[state.sketchSampleKey]
          ),
        }
      );
    } finally {
      state.isRunningAudit = false;
      btn.disabled = false;
      spinner.hidden = true;
      label.textContent = 'Run Audit';
    }
  }

  function renderAuditResults(audit, imageDataUrl, diagramType) {
    state.currentAudit = Object.assign({}, audit, {
      diagramType: diagramType || state.diagramType,
      imageDataUrl: imageDataUrl || state.sketchDataUrl,
    });

    $('audit-input-state').hidden = true;
    $('audit-results-state').hidden = false;

    const refusalCard = $('audit-refusal-card');
    const resultsBody = $('audit-results-body');
    const audioCard = $('audio-brief-card');
    const savePackBtn = $('save-pack-btn');

    if (audit.refused) {
      $('results-heading').textContent = 'Audit declined';
      $('results-summary').textContent =
        'Only hand-drawn CS diagrams are audited. Non-diagrams and exam copy requests are declined.';
      refusalCard.hidden = false;
      resultsBody.hidden = true;
      audioCard.hidden = true;
      savePackBtn.hidden = true;
      $('refusal-title').textContent = audit.title || 'Submission declined';
      $('refusal-reason').textContent = audit.reason || audit.summary || 'Not a valid academic diagram.';
    } else {
      const count = (audit.errors || []).length;
      $('results-heading').textContent =
        count === 0
          ? 'No notation fixes needed'
          : count === 1
            ? '1 fix before you submit'
            : count + ' fixes before you submit';
      $('results-summary').textContent = audit.summary || '';
      refusalCard.hidden = true;
      resultsBody.hidden = false;
      audioCard.hidden = false;
      savePackBtn.hidden = false;

      $('result-type-label').textContent = diagramType || state.diagramType;
      $('result-title-label').textContent = audit.title || 'Diagram Audit';
      $('result-sketch-img').src = imageDataUrl || '';

      const elList = $('result-elements-list');
      const elements = audit.elements || [];
      elList.textContent = elements.length > 0 ? elements.join(' · ') : 'No labeled elements listed.';

      const issuesList = $('issues-list');
      if (count === 0) {
        issuesList.innerHTML =
          '<div class="card"><p class="issue-text">Looks clean against your indexed notation guide.</p><p class="issue-fix">Double-check labels, start arrows, and edge cases before submitting.</p></div>';
      } else {
        issuesList.innerHTML = audit.errors
          .map((err, idx) => {
            const sev = RAG.normalizeSeverity(err.severity);
            const sevClass =
              sev === 'High' ? 'sev-high' : sev === 'Medium' ? 'sev-medium' : 'sev-low';
            return (
              '<article class="issue-card">' +
              '<div class="issue-top">' +
              '<div class="issue-index-group">' +
              '<span class="issue-num">' +
              String(idx + 1).padStart(2, '0') +
              '</span>' +
              '<span class="sev-label ' +
              sevClass +
              '">' +
              escapeHtml(sev.toUpperCase()) +
              '</span>' +
              '</div>' +
              '<span class="page-cite">[' +
              escapeHtml(err.page || 'page 1') +
              ']</span>' +
              '</div>' +
              '<p class="issue-text">' +
              escapeHtml(err.issue) +
              '</p>' +
              '<p class="issue-fix"><strong>Fix:</strong> ' +
              escapeHtml(err.fix) +
              '</p>' +
              '</article>'
            );
          })
          .join('');
      }
    }

    renderDebugPanel();
    switchView('audit');
  }

  function renderChunksInto(container, chunks) {
    if (!chunks || chunks.length === 0) {
      container.innerHTML = '<div class="chunk-item">No chunks retrieved yet.</div>';
      return;
    }
    container.innerHTML = chunks
      .map(
        (c) =>
          '<div class="chunk-item">' +
          '<div class="chunk-head">[' +
          escapeHtml(c.pageLabel) +
          '] · score ' +
          escapeHtml(c.score) +
          '</div>' +
          '<div>' +
          escapeHtml(c.text.slice(0, 260)) +
          (c.text.length > 260 ? '…' : '') +
          '</div>' +
          '</div>'
      )
      .join('');
  }

  function renderDebugPanel() {
    renderChunksInto($('debug-chunks'), state.currentDebug.chunks || []);
    $('debug-json').textContent = state.currentDebug.rawJson || '{}';
  }

  function renderChatChunks() {
    renderChunksInto($('chat-chunks-list'), state.lastChatChunks || []);
  }

  function resetToAuditInput() {
    stopAudio();
    $('audit-results-state').hidden = true;
    $('audit-input-state').hidden = false;
    $('debug-panel').hidden = true;
    $('debug-toggle-btn').setAttribute('aria-expanded', 'false');
    $('debug-toggle-btn').textContent = 'Show Retrieved Chunks & Raw JSON';
  }

  function saveCurrentAuditAsPack() {
    if (!state.currentAudit || state.currentAudit.refused) return;
    const audit = state.currentAudit;
    const newPack = {
      id: 'pack-' + Date.now(),
      type: RAG.getTypeBadge(audit.diagramType),
      diagramType: audit.diagramType,
      title: audit.title || 'Saved diagram audit',
      summary:
        audit.summary ||
        (audit.errors || []).length + ' fixes saved from Audit Sketch.',
      pageRange: RAG.computePageRange(audit.errors),
      createdAt: new Date().toISOString(),
      imageDataUrl: audit.imageDataUrl || '',
      elements: audit.elements || [],
      errors: audit.errors || [],
    };
    saveStudyPacks([newPack].concat(state.studyPacks));
    state.currentPlan = null;
    showToast('Saved "' + newPack.title + '" to Study Packs.');
  }

  // Audio Brief TTS
  function buildAudioBriefScript(audit, lang) {
    if (!audit || !audit.errors || audit.errors.length === 0) {
      return lang === 'te'
        ? 'ఈ డయాగ్రమ్‌లో ఎలాంటి ప్రధాన నోటేషన్ లోపాలు కనిపించలేదు.'
        : 'No notation defects were found in this diagram.';
    }
    const items = audit.errors.slice(0, 3);
    if (lang === 'te') {
      return (
        audit.title +
        '. మీరు సరిదిద్దాల్సిన ' +
        audit.errors.length +
        ' అంశాలు: ' +
        items.map((e, i) => i + 1 + '. ' + e.issue + ' పరిష్కారం: ' + e.fix).join(' ')
      );
    }
    return (
      'Audio brief for ' +
      audit.title +
      '. ' +
      audit.errors.length +
      ' fixes before you submit. ' +
      items
        .map((e, i) => 'Fix ' + (i + 1) + ', ' + e.severity + ' priority: ' + e.issue + ' ' + e.fix)
        .join(' ')
    );
  }

  function stopAudio() {
    if (state.activeAudioEl) {
      try {
        state.activeAudioEl.pause();
        state.activeAudioEl.currentTime = 0;
      } catch (_err) {
        // ignore
      }
      state.activeAudioEl = null;
    }
    if (typeof window.speechSynthesis !== 'undefined') {
      window.speechSynthesis.cancel();
    }
    const label = $('read-aloud-label');
    const spinner = $('tts-spinner');
    if (label) label.textContent = 'Read Aloud';
    if (spinner) spinner.hidden = true;
  }

  async function toggleAudioBrief() {
    const label = $('read-aloud-label');
    const spinner = $('tts-spinner');
    if (label.textContent === 'Stop Audio') {
      stopAudio();
      return;
    }
    if (!state.currentAudit) return;

    const script = buildAudioBriefScript(state.currentAudit, state.audioLanguage);
    label.textContent = 'Preparing…';
    spinner.hidden = false;

    try {
      if (isPuterSignedIn() && window.puter.ai && window.puter.ai.txt2speech) {
        const audio = await window.puter.ai.txt2speech(script, {
          provider: 'gemini',
          model: 'gemini-3.8-flash-tts',
          voice: 'Puck',
        });
        if (audio && typeof audio.play === 'function') {
          state.activeAudioEl = audio;
          spinner.hidden = true;
          label.textContent = 'Stop Audio';
          audio.onended = () => stopAudio();
          await audio.play();
          return;
        }
      }
      throw new Error('Fallback to browser speech');
    } catch (_err) {
      spinner.hidden = true;
      if (typeof window.speechSynthesis !== 'undefined') {
        const utter = new SpeechSynthesisUtterance(script);
        utter.lang = state.audioLanguage === 'te' ? 'te-IN' : 'en-US';
        utter.rate = 0.98;
        label.textContent = 'Stop Audio';
        utter.onend = () => stopAudio();
        utter.onerror = () => stopAudio();
        window.speechSynthesis.speak(utter);
        showToast('Reading aloud with browser voice.');
      } else {
        stopAudio();
        showToast('Audio playback is not available in this browser.');
      }
    }
  }

  // ==========================================================================
  // VIEW 02: Notation Chat
  // ==========================================================================

  function seedChatWelcome() {
    state.chatHistory = [
      {
        role: 'assistant',
        text: 'Ask any question about DFA/NFA, Flowchart, ER Diagram, or UML notation from your indexed PDF. I will cite the page number or decline if the answer is not in the guide.',
        citations: [],
        refusal: false,
      },
    ];
    renderChatMessages();
  }

  function renderChatMessages() {
    const container = $('chat-messages');
    container.innerHTML = state.chatHistory
      .map((msg) => {
        const cls =
          msg.role === 'user'
            ? 'chat-msg chat-msg-user'
            : msg.refusal
              ? 'chat-msg chat-msg-assistant chat-msg-refusal'
              : 'chat-msg chat-msg-assistant';

        const citesHtml =
          msg.citations && msg.citations.length > 0
            ? '<div class="chat-citations">' +
              msg.citations
                .map((c) => '<span class="page-cite">[' + escapeHtml(c) + ']</span>')
                .join('') +
              '</div>'
            : '';

        const metaHtml = msg.sourceNote
          ? '<div class="chat-meta-line">' + escapeHtml(msg.sourceNote) + '</div>'
          : '';

        return '<div class="' + cls + '"><div>' + escapeHtml(msg.text) + '</div>' + citesHtml + metaHtml + '</div>';
      })
      .join('');
    container.scrollTop = container.scrollHeight;
  }

  async function handleChatQuestion(rawQuestion) {
    const question = String(rawQuestion || '').trim();
    if (!question || state.isSendingChat) return;

    state.chatHistory.push({ role: 'user', text: question });
    renderChatMessages();
    $('chat-input').value = '';
    state.isSendingChat = true;

    const sendBtn = $('chat-send-btn');
    const spinner = $('chat-spinner');
    const label = $('chat-send-label');
    sendBtn.disabled = true;
    spinner.hidden = false;
    label.textContent = 'Searching';

    try {
      const retrieved = RAG.searchChunks(state.tfidfIndex, question, state.topK);
      state.lastChatChunks = retrieved;
      renderChatChunks();

      if (!RAG.isQuestionGrounded(question, retrieved)) {
        state.chatHistory.push({
          role: 'assistant',
          text: RAG.REFUSAL_MESSAGE,
          citations: [],
          refusal: true,
          sourceNote: 'Top chunk similarity below grounding threshold (k=' + state.topK + ').',
        });
        renderChatMessages();
        return;
      }

      const citations = Array.from(new Set(retrieved.map((c) => c.pageLabel)));

      if (isPuterSignedIn()) {
        try {
          const context = retrieved.map((c) => '[' + c.pageLabel + '] ' + c.text).join('\n\n');
          const prompt = [
            'You are AI CampusMate Notation Chat. Answer strictly using ONLY the syllabus excerpts below.',
            'Cite pages inline like [page 1].',
            'If the answer is not directly supported by the excerpts, reply EXACTLY with:',
            RAG.REFUSAL_MESSAGE,
            '',
            'Excerpts:',
            context,
            '',
            'Question: ' + question,
          ].join('\n');

          const resp = await callPuterChatWithFallback(prompt, {});
          const answerText = extractPuterText(resp).trim();
          const isRefusal = answerText.includes('That is not in your uploaded PDF');
          state.chatHistory.push({
            role: 'assistant',
            text: isRefusal ? RAG.REFUSAL_MESSAGE : answerText,
            citations: isRefusal ? [] : citations,
            refusal: isRefusal,
            sourceNote: isRefusal ? '' : 'Answered via Puter AI · k=' + state.topK + ' chunks',
          });
          renderChatMessages();
          return;
        } catch (_err) {
          // Gracefully fall back to extractive excerpt
        }
      }

      const extractive = RAG.buildExtractiveAnswer(question, retrieved);
      state.chatHistory.push({
        role: 'assistant',
        text: extractive.answer,
        citations: extractive.citations,
        refusal: !extractive.grounded,
        sourceNote: extractive.grounded
          ? 'Grounded PDF excerpt (k=' + state.topK + ') · Sign in to Puter for conversational replies'
          : '',
      });
      renderChatMessages();
    } finally {
      state.isSendingChat = false;
      sendBtn.disabled = false;
      spinner.hidden = true;
      label.textContent = 'Send';
    }
  }

  // ==========================================================================
  // VIEW 03: Study Packs
  // ==========================================================================

  function renderStudyPacks() {
    const grid = $('packs-grid');
    const cardsHtml = state.studyPacks
      .map((pack) => {
        const count = (pack.errors || []).length;
        const countLabel = count === 1 ? '1 fix' : count + ' fixes';
        const range = pack.pageRange || RAG.computePageRange(pack.errors);
        return (
          '<article class="pack-card">' +
          '<div class="pack-head">' +
          '<span class="type-tag">' +
          escapeHtml(pack.type || RAG.getTypeBadge(pack.diagramType)) +
          '</span>' +
          '<span class="pack-meta">' +
          escapeHtml(countLabel + ' · ' + range) +
          '</span>' +
          '</div>' +
          '<h2 class="pack-title">' +
          escapeHtml(pack.title) +
          '</h2>' +
          '<p class="pack-summary">' +
          escapeHtml(pack.summary) +
          '</p>' +
          '<div class="pack-actions">' +
          '<button type="button" class="btn btn-primary btn-sm" data-open-pack="' +
          escapeHtml(pack.id) +
          '">Open</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-export-pack="' +
          escapeHtml(pack.id) +
          '">Export</button>' +
          '<button type="button" class="btn btn-danger-ghost btn-sm" aria-label="Delete ' +
          escapeHtml(pack.title) +
          '" data-delete-pack="' +
          escapeHtml(pack.id) +
          '">Delete</button>' +
          '</div>' +
          '</article>'
        );
      })
      .join('');

    const dropCardHtml =
      '<div id="pack-drop-card" class="pack-drop-card" tabindex="0" role="button" aria-label="Import study pack JSON file">' +
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>' +
      '<polyline points="17 8 12 3 7 8"></polyline>' +
      '<line x1="12" y1="3" x2="12" y2="15"></line>' +
      '</svg>' +
      '<p class="pack-drop-title">Import a .json Study Pack</p>' +
      '<p class="pack-drop-sub">Drag and drop a file here or click to browse</p>' +
      '</div>';

    grid.innerHTML = cardsHtml + dropCardHtml;

    grid.querySelectorAll('[data-open-pack]').forEach((btn) => {
      btn.addEventListener('click', () => openStudyPack(btn.getAttribute('data-open-pack')));
    });

    grid.querySelectorAll('[data-export-pack]').forEach((btn) => {
      btn.addEventListener('click', () => exportStudyPack(btn.getAttribute('data-export-pack')));
    });

    grid.querySelectorAll('[data-delete-pack]').forEach((btn) => {
      btn.addEventListener('click', () => deleteStudyPack(btn.getAttribute('data-delete-pack')));
    });

    const dropCard = $('pack-drop-card');
    if (dropCard) {
      dropCard.addEventListener('click', () => $('import-pack-input').click());
      dropCard.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          $('import-pack-input').click();
        }
      });
      dropCard.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropCard.classList.add('is-dragover');
      });
      dropCard.addEventListener('dragleave', () => dropCard.classList.remove('is-dragover'));
      dropCard.addEventListener('drop', (e) => {
        e.preventDefault();
        dropCard.classList.remove('is-dragover');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) importPackFromFile(file);
      });
    }
  }

  function openStudyPack(packId) {
    const pack = state.studyPacks.find((p) => p.id === packId);
    if (!pack) return;
    const image =
      pack.imageDataUrl ||
      generateSampleDataUrl(pack.sampleKey || RAG.getTypeBadge(pack.diagramType).toLowerCase());
    const retrieved = RAG.searchChunks(
      state.tfidfIndex,
      (pack.diagramType || pack.type) + ' ' + pack.title,
      state.topK
    );
    state.currentDebug = {
      chunks: retrieved,
      rawJson: JSON.stringify(
        {
          title: pack.title,
          elements: pack.elements || [],
          errors: pack.errors || [],
          summary: pack.summary,
        },
        null,
        2
      ),
    };
    renderAuditResults(
      {
        refused: false,
        title: pack.title,
        elements: pack.elements || [],
        errors: pack.errors || [],
        summary: pack.summary,
      },
      image,
      pack.diagramType || pack.type
    );
  }

  function deleteStudyPack(packId) {
    const target = state.studyPacks.find((p) => p.id === packId);
    if (!target) return;
    const next = state.studyPacks.filter((p) => p.id !== packId);
    saveStudyPacks(next);
    state.currentPlan = null;
    renderStudyPacks();
    showToast('Deleted "' + target.title + '".');
  }

  function exportStudyPack(packId) {
    const pack = state.studyPacks.find((p) => p.id === packId);
    if (!pack) return;
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      (pack.type || 'pack').toLowerCase() +
      '-' +
      pack.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) +
      '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Exported "' + pack.title + '".');
  }

  function importPackFromFile(file) {
    const reader = new FileReader();
    reader.onerror = () => showToast('Could not read that JSON file.');
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== 'object' || !parsed.title || !Array.isArray(parsed.errors)) {
          throw new Error('File must contain a title and errors array.');
        }
        const imported = {
          id: 'pack-imp-' + Date.now(),
          type: RAG.getTypeBadge(parsed.type || parsed.diagramType),
          diagramType: String(parsed.diagramType || parsed.type || 'DFA/NFA'),
          title: String(parsed.title),
          summary: String(parsed.summary || parsed.errors.length + ' imported fixes.'),
          pageRange: parsed.pageRange || RAG.computePageRange(parsed.errors),
          createdAt: new Date().toISOString(),
          sampleKey: parsed.sampleKey || RAG.getTypeBadge(parsed.type || parsed.diagramType).toLowerCase(),
          elements: Array.isArray(parsed.elements) ? parsed.elements : [],
          errors: parsed.errors.map((e) => ({
            issue: String(e.issue || ''),
            severity: RAG.normalizeSeverity(e.severity),
            fix: String(e.fix || ''),
            page: String(e.page || 'page 1'),
          })),
        };
        saveStudyPacks([imported].concat(state.studyPacks));
        state.currentPlan = null;
        renderStudyPacks();
        showToast('Imported "' + imported.title + '".');
      } catch (err) {
        showToast('Invalid JSON pack: ' + err.message);
      }
    };
    reader.readAsText(file);
  }

  // Cloud Backup / Sync via Puter KV
  function setCloudStatus(msg, isError) {
    const el = $('cloud-status');
    el.textContent = msg;
    el.style.color = isError ? 'var(--sev-high-ink)' : 'var(--ink-secondary)';
  }

  async function savePacksToPuterKv() {
    const ok = await ensureSignedInForAi();
    if (!ok) {
      setCloudStatus('Sign in with Puter to save packs to Cloud KV.', true);
      return;
    }
    setCloudStatus('Saving to Puter Cloud KV…');
    try {
      await window.puter.kv.set(PUTER_KV_KEY, JSON.stringify(state.studyPacks));
      setCloudStatus('Saved ' + state.studyPacks.length + ' study packs to your Puter account.');
    } catch (err) {
      setCloudStatus('Could not save: ' + (err && err.message ? err.message : 'sync error'), true);
    }
  }

  async function loadPacksFromPuterKv() {
    const ok = await ensureSignedInForAi();
    if (!ok) {
      setCloudStatus('Sign in with Puter to load packs from Cloud KV.', true);
      return;
    }
    setCloudStatus('Loading from Puter Cloud KV…');
    try {
      const raw = await window.puter.kv.get(PUTER_KV_KEY);
      if (!raw) {
        setCloudStatus('No backup found yet in your Puter account.');
        return;
      }
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        setCloudStatus('Cloud backup is empty.');
        return;
      }
      saveStudyPacks(parsed);
      state.currentPlan = null;
      renderStudyPacks();
      setCloudStatus('Restored ' + parsed.length + ' study packs from Puter Cloud KV.');
    } catch (err) {
      setCloudStatus('Could not load: ' + (err && err.message ? err.message : 'sync error'), true);
    }
  }

  // ==========================================================================
  // VIEW 04: Practice Planner (5-step plan-act-observe loop)
  // ==========================================================================

  function runPracticePlanner(showNotification) {
    const plan = RAG.buildPracticePlan(state.studyPacks, { maxSteps: RAG.MAX_PLAN_STEPS });
    state.currentPlan = plan;

    const board = $('planner-board');
    board.innerHTML = plan.dayOrder
      .map((day) => {
        const daySlots = plan.slots.filter((s) => s.day === day);
        const body =
          daySlots.length === 0
            ? '<div class="day-empty">Buffer day</div>'
            : daySlots
                .map((slot) => {
                  const sev = slot.priority;
                  const sevClass =
                    sev === 'High' ? 'sev-high' : sev === 'Medium' ? 'sev-medium' : 'sev-low';
                  return (
                    '<div class="slot-card">' +
                    '<div><span class="sev-label ' +
                    sevClass +
                    '">' +
                    escapeHtml(sev.toUpperCase()) +
                    '</span></div>' +
                    '<p class="slot-topic">' +
                    escapeHtml(slot.topic) +
                    '</p>' +
                    '<span class="slot-meta">' +
                    escapeHtml(slot.duration + ' · [' + slot.page + ']') +
                    '</span>' +
                    '</div>'
                  );
                })
                .join('');

        return (
          '<div class="day-col">' +
          '<div class="day-header"><span>' +
          day +
          '</span><span>' +
          daySlots.length +
          '</span></div>' +
          body +
          '</div>'
        );
      })
      .join('');

    $('agent-step-counter').textContent =
      plan.stepsUsed + ' of ' + plan.maxSteps + ' steps used';

    const logBody = $('agent-log-body');
    if (plan.steps.length === 0) {
      logBody.innerHTML =
        '<div class="log-entry">No weak issues found yet. Save an audit or import a Study Pack first.</div>';
    } else {
      logBody.innerHTML = plan.steps
        .map(
          (st) =>
            '<div class="log-entry">' +
            '<span class="log-step-tag">STEP ' +
            st.step +
            '</span> · PLAN: ' +
            escapeHtml(st.plan) +
            '<br /><span class="log-action">ACT → ' +
            escapeHtml(st.action) +
            '</span>' +
            '<br /><span class="log-observe">OBSERVE: ' +
            escapeHtml(st.observe) +
            '</span>' +
            '</div>'
        )
        .join('');
    }

    if (showNotification) {
      showToast('Rebuilt week plan (' + plan.stepsUsed + ' of ' + plan.maxSteps + ' steps used).');
    }
  }

  // ==========================================================================
  // Event Binding & Boot
  // ==========================================================================

  function bindEvents() {
    // Login screen buttons
    $('login-puter-btn').addEventListener('click', () => signInWithPuter(true));
    $('preview-guest-btn').addEventListener('click', enterGuestMode);

    // Sidebar account action (Logout when signed in, Sign in when guest)
    $('auth-action-btn').addEventListener('click', () => {
      if (state.signedIn) {
        signOutFromPuter();
      } else {
        signInWithPuter(false);
      }
    });

    // Sidebar nav
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
    });

    // Mobile drawer
    $('mobile-menu-btn').addEventListener('click', openMobileSidebar);
    $('sidebar-backdrop').addEventListener('click', closeMobileSidebar);

    // Diagram type pills
    document.querySelectorAll('.type-btn').forEach((btn) => {
      btn.addEventListener('click', () => setDiagramType(btn.getAttribute('data-diagram-type')));
    });

    // Sketch upload & dropzone
    const sketchInput = $('sketch-file-input');
    const dropzone = $('sketch-dropzone');
    $('choose-photo-btn').addEventListener('click', () => sketchInput.click());
    $('change-photo-btn').addEventListener('click', () => sketchInput.click());
    $('clear-photo-btn').addEventListener('click', clearSketchPreview);

    sketchInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const resized = await resizeImageFile(file);
        setSketchPreview(resized, file.name + ' (resized ≤768px)', null);
      } catch (err) {
        showToast(err.message);
      }
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      try {
        const resized = await resizeImageFile(file);
        setSketchPreview(resized, file.name + ' (resized ≤768px)', null);
      } catch (err) {
        showToast(err.message);
      }
    });

    // 3 Canvas-drawn sample sketch cards
    document.querySelectorAll('.sample-card').forEach((card) => {
      card.addEventListener('click', () => {
        const key = card.getAttribute('data-sample');
        const dataUrl = generateSampleDataUrl(key);
        if (key === 'dfa') {
          setDiagramType('DFA/NFA');
          setSketchPreview(dataUrl, 'Sample: Flawed DFA (canvas-drawn)', 'dfa');
        } else if (key === 'er') {
          setDiagramType('ER Diagram');
          setSketchPreview(dataUrl, 'Sample: Flawed ER schema (canvas-drawn)', 'er');
        } else {
          setSketchPreview(dataUrl, 'Sample: Non-diagram scenery (refusal test)', 'scenery');
        }
      });
    });

    // PDF upload
    $('replace-pdf-btn').addEventListener('click', () => $('pdf-file-input').click());
    $('pdf-file-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handlePdfUpload(file);
      e.target.value = '';
    });

    // Synced Top-k sliders (Audit + Chat)
    $('audit-top-k-slider').addEventListener('input', (e) => syncTopK(e.target.value));
    $('top-k-slider').addEventListener('input', (e) => syncTopK(e.target.value));

    // Language toggle
    document.querySelectorAll('[data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.language = btn.getAttribute('data-lang');
        state.audioLanguage = state.language;
        document.querySelectorAll('[data-lang]').forEach((b) => {
          const active = b.getAttribute('data-lang') === state.language;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        document.querySelectorAll('.audio-lang-btn').forEach((b) => {
          const active = b.getAttribute('data-audio-lang') === state.audioLanguage;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });

    document.querySelectorAll('.audio-lang-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopAudio();
        state.audioLanguage = btn.getAttribute('data-audio-lang');
        document.querySelectorAll('.audio-lang-btn').forEach((b) => {
          const active = b.getAttribute('data-audio-lang') === state.audioLanguage;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });

    // Audit actions
    $('run-audit-btn').addEventListener('click', runAudit);
    $('new-audit-btn').addEventListener('click', resetToAuditInput);
    $('refusal-retry-btn').addEventListener('click', resetToAuditInput);
    $('save-pack-btn').addEventListener('click', saveCurrentAuditAsPack);
    $('read-aloud-btn').addEventListener('click', toggleAudioBrief);

    // Collapsible Debug panel (Audit)
    $('debug-toggle-btn').addEventListener('click', () => {
      const panel = $('debug-panel');
      const btn = $('debug-toggle-btn');
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open
        ? 'Hide Retrieved Chunks & Raw JSON'
        : 'Show Retrieved Chunks & Raw JSON';
    });

    // Collapsible Retrieved Chunks panel (Chat)
    $('chat-chunks-toggle').addEventListener('click', () => {
      const panel = $('chat-chunks-panel');
      const btn = $('chat-chunks-toggle');
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open ? 'Hide Retrieved Chunks' : 'Show Retrieved Chunks';
    });

    // Chat submission & starter questions
    $('chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      handleChatQuestion($('chat-input').value);
    });

    document.querySelectorAll('.prompt-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        handleChatQuestion(chip.getAttribute('data-prompt'));
      });
    });

    // Study Packs import & Cloud Backup / Sync modal
    $('import-pack-btn').addEventListener('click', () => $('import-pack-input').click());
    $('import-pack-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importPackFromFile(file);
      e.target.value = '';
    });

    const cloudModal = $('cloud-modal');
    $('cloud-backup-btn').addEventListener('click', () => {
      setCloudStatus('');
      if (typeof cloudModal.showModal === 'function') cloudModal.showModal();
      else cloudModal.setAttribute('open', 'open');
    });
    $('close-cloud-modal').addEventListener('click', () => {
      if (typeof cloudModal.close === 'function') cloudModal.close();
      else cloudModal.removeAttribute('open');
    });
    $('cloud-save-btn').addEventListener('click', savePacksToPuterKv);
    $('cloud-load-btn').addEventListener('click', loadPacksFromPuterKv);

    // Practice Planner rebuild
    $('rebuild-plan-btn').addEventListener('click', () => runPracticePlanner(true));
  }

  function init() {
    loadPdfIndex();
    state.studyPacks = loadStudyPacks();
    seedChatWelcome();
    renderStudyPacks();
    runPracticePlanner(false);
    bindEvents();
    bootstrapAuth();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
