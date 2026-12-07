(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const db = window.zhixuSupabase;
  const categories = ['声', '光', '力', '热', '电'];
  const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  const imagePrefix = /^data:image\/(?:png|jpeg|gif|webp);base64,/;
  const maxImageBytes = 3 * 1024 * 1024;
  const pageSize = 12;
  const editor = $('editor');
  const category = $('practice-category');
  const subcategory = $('practice-subcategory');
  const fields = editor.elements;
  const collator = new Intl.Collator('zh-CN');
  const editorColumns = 'category,subcategory,statement,images,source,hint,answer,answer_aliases,solution';

  let topics = [];
  let practice = null;
  let previousId = null;
  let drawRequest = null;
  let pendingSubmission = null;
  let practiceBusy = false;

  let editingId = null;
  let editingVersion = null;
  let newQuestionId = null;
  let editorImages = [];
  let editorBusy = false;
  let bankPage = 0;
  let bankRequest = 0;

  function notice(id, message = '', tone = '') {
    $(id).textContent = message;
    $(id).classList.toggle('error', tone === 'error');
    $(id).classList.toggle('success', tone === 'success');
  }

  async function query(operation) {
    const { data, error } = await operation;
    if (error) throw error;
    return data;
  }

  function report(id, message, error) {
    console.error(message, error);
    notice(id, message + '（' + (error.message || String(error)) + '）', 'error');
  }

  function configureMarkdown() {
    if (!window.marked?.use) return;
    const formula = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\$)[^\n$]+?\$/;
    window.marked.use({ extensions: [{
      name: 'physicsFormula',
      level: 'inline',
      start(source) { return source.search(formula); },
      tokenizer(source) {
        const match = formula.exec(source);
        if (match?.index === 0) return { type: 'physicsFormula', raw: match[0] };
      },
      renderer(token) {
        const text = token.raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        return '<span>' + text + '</span>';
      }
    }] });
  }

  function showRich(id, value) {
    const target = $(id);
    const markdown = Boolean(window.marked?.parse && window.DOMPurify?.sanitize);
    target.classList.toggle('rich-plain', !markdown);
    if (markdown) {
      const raw = window.marked.parse(value);
      target.innerHTML = window.DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } });
    } else {
      target.textContent = value;
    }
    if (window.renderMathInElement) {
      window.renderMathInElement(target, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '\\[', right: '\\]', display: true },
          { left: '\\(', right: '\\)', display: false },
          { left: '$', right: '$', display: false }
        ],
        throwOnError: false
      });
    }
  }

  function makeImage(data, index) {
    const img = document.createElement('img');
    img.alt = '题图 ' + (index + 1);
    if (imagePrefix.test(data)) img.src = data;
    return img;
  }

  function topicName(question) {
    return [question.category, question.subcategory].filter(Boolean).join(' / ');
  }

  function showSection() {
    const bankActive = location.hash === '#bank';
    $('bank').hidden = !bankActive;
    $('practice').hidden = bankActive;
    const active = $(bankActive ? 'bank-link' : 'practice-link');
    const inactive = $(bankActive ? 'practice-link' : 'bank-link');
    active.setAttribute('aria-current', 'page');
    inactive.removeAttribute('aria-current');
    if (bankActive) void loadBank();
  }

  function updatePool() {
    const matching = topics.filter((topic) =>
      (!category.value || topic.category === category.value) &&
      (!subcategory.value || topic.subcategory === subcategory.value)
    );
    const total = matching.reduce((sum, topic) => sum + Number(topic.total), 0);
    $('pool-size').textContent = '当前范围有 ' + total + ' 道题';
  }

  function updateSubcategories(keepSelection = false) {
    const old = keepSelection ? subcategory.value : '';
    const names = topics.filter((topic) => topic.category === category.value && topic.subcategory)
      .map((topic) => topic.subcategory)
      .sort(collator.compare);
    subcategory.replaceChildren(new Option('全部细分', ''), ...names.map((name) => new Option(name, name)));
    subcategory.value = names.includes(old) ? old : '';
    subcategory.disabled = practiceBusy || !names.length;
    updatePool();
  }

  function editorSubcategories() {
    const names = topics.filter((topic) => topic.category === fields.category.value && topic.subcategory)
      .map((topic) => topic.subcategory)
      .sort(collator.compare);
    $('subcategory-options').replaceChildren(...names.map((name) => new Option(name, name)));
  }

  async function loadTopics() {
    try {
      topics = await query(db.rpc('physics_mistake_topics'));
      updateSubcategories(true);
      editorSubcategories();
    } catch (error) {
      report('pool-size', '读取分类统计失败', error);
    }
  }

  function setPracticeBusy(busy) {
    practiceBusy = busy;
    category.disabled = busy;
    subcategory.disabled = busy || subcategory.options.length < 2;
    $('draw').disabled = busy;
    $('next').disabled = busy;
    $('retry').disabled = busy;
    $('attempt').disabled = busy || Boolean(pendingSubmission);
    $('submit-answer').disabled = busy || Boolean(pendingSubmission);
    $('reveal').disabled = busy || Boolean(pendingSubmission);
  }

  function showQuestion(question) {
    practice = question;
    previousId = question.id;
    pendingSubmission = null;
    $('draw').textContent = '按当前分类抽题';
    $('question-topic').textContent = topicName(question);
    $('question-source').textContent = '题源：' + question.source;
    showRich('question-statement', question.statement);
    $('question-images').replaceChildren(...question.images.filter((image) => imagePrefix.test(image)).map(makeImage));
    $('hint-panel').hidden = !question.hint;
    $('hint-panel').open = false;
    showRich('question-hint', question.hint);
    $('result').hidden = true;
    $('result-answer').replaceChildren();
    $('result-solution').replaceChildren();
    $('retry').hidden = true;
    $('next').hidden = true;
    $('answer-form').reset();
    $('answer-form').hidden = false;
    notice('answer-status');
    $('question').hidden = false;
    $('question-title').focus();
  }

  async function drawQuestion() {
    if (practiceBusy) return;
    const filterCategory = category.value || null;
    const filterSubcategory = subcategory.value || null;
    if (!drawRequest || drawRequest.p_category !== filterCategory || drawRequest.p_subcategory !== filterSubcategory) {
      drawRequest = {
        p_category: filterCategory,
        p_subcategory: filterSubcategory,
        p_previous_id: previousId,
        p_round_id: crypto.randomUUID()
      };
    }

    setPracticeBusy(true);
    notice('draw-status', '正在抽题……');
    try {
      const question = await query(db.rpc('physics_practice_draw', drawRequest));
      drawRequest = null;
      if (question.status === 'empty') {
        notice('draw-status', '当前范围没有错题。可以切换分类，或先录入一道题。');
      } else if (question.status === 'changed') {
        notice('draw-status', '题目已更新，请重新抽题。');
      } else {
        showQuestion(question);
        notice('draw-status');
      }
    } catch (error) {
      report('draw-status', '抽题失败，可以重试', error);
    } finally {
      setPracticeBusy(false);
    }
  }

  async function submitAnswer(reveal, retry = false) {
    if (!practice || practiceBusy) return;
    const answer = $('attempt').value.trim();
    if (!retry && !reveal && !answer) {
      notice('answer-status', '请输入答案。', 'error');
      return;
    }
    if (!retry) {
      pendingSubmission = {
        p_round_id: practice.roundId,
        p_request_id: crypto.randomUUID(),
        p_answer: reveal ? null : answer,
        p_reveal: reveal
      };
    }

    setPracticeBusy(true);
    notice('answer-status', '正在提交……');
    try {
      const result = await query(db.rpc('physics_practice_submit', pendingSubmission));
      pendingSubmission = null;
      $('retry').hidden = true;
      if (result.status === 'open') {
        notice('answer-status', '答案有误，还可以试 ' + (5 - result.wrongAttempts) + ' 次。', 'error');
        $('attempt').value = '';
      } else {
        $('answer-form').hidden = true;
        $('next').hidden = false;
        if (result.status === 'changed') {
          notice('answer-status', '题目已更新，请抽下一题。');
        } else {
          const correct = result.status === 'correct';
          notice('answer-status', correct ? '答对了。累计错次不变。' : '本轮累计错次 +1，答案和解析见下方。', correct ? 'success' : '');
          showRich('result-answer', result.answer);
          showRich('result-solution', result.solution);
          $('result').hidden = false;
        }
      }
    } catch (error) {
      report('answer-status', '未收到提交结果，请用下方按钮重试', error);
      $('retry').hidden = false;
    } finally {
      setPracticeBusy(false);
      if (!$('retry').hidden) $('retry').focus();
      else if (!$('answer-form').hidden) $('attempt').focus();
      else if (!$('result').hidden) $('result-title').focus();
      else $('next').focus();
    }
  }

  function setEditorBusy(busy) {
    editorBusy = busy;
    for (const field of fields) field.disabled = busy;
    for (const button of $('question-list').querySelectorAll('button')) button.disabled = busy;
  }

  function renderEditorImages() {
    $('image-list').replaceChildren(...editorImages.map((data, index) => {
      const figure = document.createElement('figure');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '移除题图 ' + (index + 1);
      button.addEventListener('click', () => {
        if (editorBusy) return;
        editorImages.splice(index, 1);
        renderEditorImages();
      });
      figure.append(makeImage(data, index), button);
      return figure;
    }));
  }

  function imageBytes(url) {
    const base64 = url.slice(url.indexOf(',') + 1);
    return base64.length * 3 / 4 - (base64.endsWith('==') ? 2 : Number(base64.endsWith('=')));
  }

  function readImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => resolve(String(reader.result)));
      reader.addEventListener('error', () => reject(new Error('无法读取题图 ' + file.name)));
      reader.readAsDataURL(file);
    });
  }

  async function addImages() {
    const files = Array.from($('image-files').files);
    $('image-files').value = '';
    if (!files.length || editorBusy) return;
    if (files.some((file) => !imageTypes.has(file.type) || !file.size)) {
      notice('editor-status', '请选择可读取的 PNG、JPEG、GIF 或 WebP 图片。', 'error');
      return;
    }
    const bytes = editorImages.reduce((sum, image) => sum + imageBytes(image), 0)
      + files.reduce((sum, file) => sum + file.size, 0);
    if (editorImages.length + files.length > 6 || bytes > maxImageBytes) {
      notice('editor-status', '题图最多 6 张，合计最多 3 MiB。', 'error');
      return;
    }

    setEditorBusy(true);
    try {
      editorImages.push(...await Promise.all(files.map(readImage)));
      renderEditorImages();
      notice('editor-status');
    } catch (error) {
      report('editor-status', '加载题图失败', error);
    } finally {
      setEditorBusy(false);
    }
  }

  function resetEditor() {
    editor.reset();
    editingId = null;
    editingVersion = null;
    newQuestionId = null;
    editorImages = [];
    renderEditorImages();
    editorSubcategories();
    $('editor-title').textContent = '录入错题';
    $('save').textContent = '保存错题';
    $('cancel-edit').hidden = true;
    notice('editor-status');
  }

  async function insertQuestion(table, payload) {
    newQuestionId ??= crypto.randomUUID();
    const { error } = await table.insert({ id: newQuestionId, ...payload });
    if (!error) return;
    if (error.code !== '23505') throw error;

    // The original insert can have committed before its response was lost.
    const existing = await query(db.from('physics_mistakes').select(editorColumns)
      .eq('id', newQuestionId).maybeSingle());
    if (!existing) throw error;
    if (!Object.keys(payload).every((name) => JSON.stringify(existing[name]) === JSON.stringify(payload[name]))) {
      throw new Error('上次提交已保存。请刷新页面，从题库打开该题继续编辑。');
    }
  }

  async function saveQuestion(event) {
    event.preventDefault();
    if (editorBusy) return;
    const value = (name) => fields.namedItem(name).value.trim();
    const payload = {
      category: value('category'),
      subcategory: value('subcategory'),
      statement: value('statement'),
      images: editorImages,
      source: value('source'),
      hint: value('hint'),
      answer: value('answer'),
      answer_aliases: value('aliases').split(/\r?\n/).map((alias) => alias.trim()).filter(Boolean),
      solution: value('solution')
    };
    if (!payload.source || !payload.answer || !payload.solution || (!payload.statement && !payload.images.length)) {
      notice('editor-status', '请填写题源、答案和解析，并填写题面或上传题图。', 'error');
      return;
    }
    if (payload.answer_aliases.length > 30) {
      notice('editor-status', '可接受的其他写法最多 30 行。', 'error');
      return;
    }

    setEditorBusy(true);
    try {
      const table = db.from('physics_mistakes');
      if (editingId) {
        const updated = await query(table.update(payload).eq('id', editingId).eq('updated_at', editingVersion).select('id').maybeSingle());
        if (!updated) throw new Error('题目已在另一窗口修改。请重新打开该题后再编辑。');
      } else {
        await insertQuestion(table, payload);
      }
      resetEditor();
      notice('editor-status', '错题已保存。', 'success');
      bankPage = 0;
      await Promise.all([loadTopics(), loadBank()]);
    } catch (error) {
      report('editor-status', '保存失败', error);
    } finally {
      setEditorBusy(false);
    }
  }

  async function editQuestion(id) {
    if (editorBusy) return;
    setEditorBusy(true);
    try {
      const question = await query(db.from('physics_mistakes')
        .select('id,' + editorColumns + ',updated_at')
        .eq('id', id).single());
      for (const name of ['category', 'subcategory', 'statement', 'source', 'hint', 'answer', 'solution']) {
        fields.namedItem(name).value = question[name];
      }
      fields.aliases.value = question.answer_aliases.join('\n');
      editorImages = question.images.filter((image) => imagePrefix.test(image));
      editingId = question.id;
      editingVersion = question.updated_at;
      editorSubcategories();
      renderEditorImages();
      $('editor-title').textContent = '编辑错题';
      $('save').textContent = '保存修改';
      $('cancel-edit').hidden = false;
      notice('editor-status');
      $('editor-title').focus();
    } catch (error) {
      report('bank-summary', '读取错题失败', error);
    } finally {
      setEditorBusy(false);
    }
  }

  function bankItem(question) {
    const item = document.createElement('li');
    const description = document.createElement('div');
    const excerpt = document.createElement('p');
    const meta = document.createElement('p');
    const edit = document.createElement('button');
    const text = question.statement.replace(/\s+/g, ' ').trim();
    excerpt.textContent = text.length > 96 ? text.slice(0, 96) + '…' : text || '图片题';
    meta.className = 'muted';
    meta.textContent = topicName(question) + ' · ' + question.source + ' · 累计错次 ' + question.error_count;
    edit.type = 'button';
    edit.textContent = '编辑';
    edit.disabled = editorBusy;
    edit.addEventListener('click', () => void editQuestion(question.id));
    description.append(excerpt, meta);
    item.append(description, edit);
    return item;
  }

  async function loadBank(page = bankPage) {
    const request = ++bankRequest;
    const start = page * pageSize;
    try {
      const { data, count, error } = await db.from('physics_mistakes')
        .select('id,category,subcategory,statement,source,error_count', { count: 'exact' })
        .order('updated_at', { ascending: false }).order('id').range(start, start + pageSize - 1);
      if (request !== bankRequest) return;
      if (error) throw error;
      bankPage = page;
      $('question-list').replaceChildren(...data.map(bankItem));
      notice('bank-summary', count ? '共 ' + count + ' 题 · 第 ' + (page + 1) + ' 页' : '题库暂空。');
      $('bank-previous').hidden = page === 0;
      $('bank-next').hidden = start + pageSize >= count;
    } catch (error) {
      if (request === bankRequest) report('bank-summary', '读取题库失败', error);
    }
  }

  async function init() {
    if (!db) {
      notice('connection', '无法连接知序，请检查网络后刷新。', 'error');
      return;
    }
    try {
      const { session } = await query(db.auth.getSession());
      if (!session) {
        $('connection').hidden = true;
        $('login').hidden = false;
        return;
      }
    } catch (error) {
      report('connection', '读取登录状态失败', error);
      return;
    }

    configureMarkdown();
    category.replaceChildren(new Option('全部类型', ''), ...categories.map((name) => new Option(name, name)));
    fields.category.replaceChildren(new Option('请选择类型', ''), ...categories.map((name) => new Option(name, name)));
    category.addEventListener('change', () => updateSubcategories());
    subcategory.addEventListener('change', updatePool);
    fields.category.addEventListener('change', editorSubcategories);
    $('draw').addEventListener('click', drawQuestion);
    $('next').addEventListener('click', drawQuestion);
    $('answer-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void submitAnswer(false);
    });
    $('reveal').addEventListener('click', () => void submitAnswer(true));
    $('retry').addEventListener('click', () => void submitAnswer(false, true));
    $('image-files').addEventListener('change', addImages);
    $('cancel-edit').addEventListener('click', resetEditor);
    $('bank-previous').addEventListener('click', () => void loadBank(bankPage - 1));
    $('bank-next').addEventListener('click', () => void loadBank(bankPage + 1));
    editor.addEventListener('submit', saveQuestion);
    window.addEventListener('hashchange', showSection);

    $('connection').hidden = true;
    $('workspace').hidden = false;
    showSection();
    await loadTopics();
  }

  void init();
})();
