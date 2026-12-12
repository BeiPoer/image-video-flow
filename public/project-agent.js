import { setStableMarkup } from './stable-render.js';
import { responseLines } from './response-lines.js';
import { formatPrice, videoLimits, videoRatios } from './generation-config.js';
import { imageRatios } from './image-sizes.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const skillNames = { image: '生图方案', video: '视频方案', variations: '多图创意方案' };
const planStates = { pending: '待确认', submitted: '已提交', cancelled: '已取消', superseded: '已有新版' };
const jobStates = { queued: '排队中', running: '生成中', completed: '已完成', failed: '失败', unknown: '待核实' };
const copyIcons =
  '<svg class="agent-copy-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect>' +
  '<path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"></path></svg>' +
  '<svg class="agent-copied-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3.5 8.5 6.5 11.5 12.5 4.5"></path></svg>';

const messageGap = 12 * 60 * 60 * 1000;

function messageTime(createdAt, user = false, previousAt) {
  if (!createdAt) return { html: '', title: '' };
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return { html: '', title: '' };
  const day = (date.getMonth() + 1) + '月' + date.getDate() + '日';
  const weekday = user ? '周' + '日一二三四五六'[date.getDay()] : '';
  const clock = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
  const title = date.getFullYear() + '年' + day + ' ' + clock;
  if (user && previousAt) {
    const previous = new Date(previousAt);
    if (date.toDateString() === previous.toDateString() && date - previous < messageGap) return { html: '', title };
  }
  const html = '<time class="agent-message-time" datetime="' + date.toISOString() + '" title="' +
    title + '">' + day + weekday + ' ' + clock + '</time>';
  return { html, title };
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* Fall back to execCommand when clipboard API is unavailable or blocked. */ }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  document.body.appendChild(area);
  area.select();
  try {
    return Boolean(document.execCommand?.('copy'));
  } finally {
    area.remove();
  }
}

export function bindProjectAgent({ $, request, state, currentProject, assetsForProject, locate, onGeneration, flushMaterials, sourceUrl }) {
  const panel = $('#projectAgent'), toggle = $('#agentToggle'), timeline = $('#agentTimeline');
  const input = $('#agentInput'), menu = $('#agentMentions'), feedback = $('#agentFeedback');
  const editor = $('#agentEditor'), older = $('#agentLoadOlder');
  const streamRegion = $('#agentStream'), sentText = $('#agentSentText'), sentTime = $('#agentSentTime');
  const reply = $('#agentReply'), replyText = $('#agentReplyText');
  let isOpen = window.matchMedia('(min-width: 1021px)').matches;
  let projectId, activeEditor, matches = [], range, selected = 0;
  const projects = new Map(), drafts = new Map(), pending = new Set(), streams = new Map(), copiedTimers = new WeakMap();
  const data = () => projects.get(projectId);
  const api = project => '/api/projects/' + encodeURIComponent(project) + '/agent';
  const post = (path, value) => request(path, { method: 'POST', body: JSON.stringify(value) });
  const sameProject = target => target === projectId;

  function markCopied(button) {
    clearTimeout(copiedTimers.get(button));
    button.dataset.copied = 'true';
    copiedTimers.set(button, setTimeout(() => { delete button.dataset.copied; }, 1600));
  }

  function showFeedback(message = '') {
    feedback.hidden = !message;
    feedback.textContent = message;
  }

  function paintStream(scroll = false) {
    if (panel.hidden) return;
    const active = streams.get(projectId);
    const nearEnd = timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop < 45;
    streamRegion.hidden = !active;
    reply.hidden = !active?.reply;
    setStableMarkup(sentTime, active?.time.html || '');
    sentText.title = active?.time.title || '';
    if (sentText.textContent !== (active?.text || '')) sentText.textContent = active?.text || '';
    if (replyText.textContent !== (active?.reply || '')) replyText.textContent = active?.reply || '';
    if (scroll || nearEnd) timeline.scrollTop = timeline.scrollHeight;
  }

  async function streamMessage(target, body) {
    const active = streams.get(target);
    const result = await request(api(target) + '/message', {
      method: 'POST', body: JSON.stringify(body), readStream: true,
      headers: { accept: 'application/x-ndjson' },
    });
    if (!result?.getReader) return result;
    for await (const line of responseLines(result, 24_000_000)) {
      const event = JSON.parse(line);
      if (event.type === 'done') return event.view;
      if (event.type === 'error') throw new Error(event.message);
      if (event.type === 'delta') {
        active.reply += event.text;
        if (sameProject(target)) {
          showFeedback();
          paintStream();
        }
      }
    }
    throw new Error('回复连接中断，请稍后重试。');
  }

  function currentAssets() {
    const current = new Map(assetsForProject().map(item => [item.id, item]));
    return Object.values(data()?.assets || {}).map(item => {
      const live = current.get(item.id);
      return live ? { ...item, ...live, prompt: live.prompt || item.prompt || '' } : { ...item, available: false };
    }).concat([...current.values()].filter(item => !data()?.assets[item.id]));
  }

  function promptForMedia(id) {
    const assetPrompt = currentAssets().find(item => item.id === id)?.prompt;
    if (assetPrompt) return assetPrompt.trim();
    const result = state.results?.find(item => item.id === id);
    if (result) {
      const taskPrompt = result.taskId ? state.tasks?.find(task => task.id === result.taskId)?.prompt : '';
      const combined = String(taskPrompt || result.prompt || '').trim();
      if (combined) return combined;
    }
    for (const plan of data()?.plans || []) {
      const taskIndex = (plan.taskIds || []).findIndex(taskId => jobFor(taskId)?.resultIds?.includes(id));
      if (taskIndex >= 0 && plan.prompts?.[taskIndex]) return String(plan.prompts[taskIndex]).trim();
    }
    return '';
  }

  function refList(refs) {
    if (!refs?.length) return '';
    const byId = new Map(currentAssets().map(item => [item.id, item]));
    return '<div class="agent-ref-list">' + refs.map(ref => {
      const item = byId.get(ref.id);
      const valid = item?.available;
      const preview = valid && item.thumbnail ? '<img loading="lazy" alt="" src="' + escape(item.thumbnail) + '">' : '';
      const prompt = String(item?.prompt || ref.prompt || '').trim();
      const button = '<button class="agent-ref" type="button" data-agent-media="' + escape(ref.id) + '" ' + (valid ? '' : 'disabled') + ' title="' + escape(ref.name || item?.name) + '">' +
        preview + escape(ref.label) + (ref.use ? ' · ' + escape(ref.use) : '') + (valid ? '' : ' · 已失效') + '</button>';
      if (!preview || !prompt) return button;
      return '<span class="agent-ref-item">' + button +
        '<span class="agent-ref-popover"><button class="agent-ref-copy" type="button" data-agent-copy-prompt="' + escape(ref.id) +
        '" aria-label="复制' + escape(ref.label) + '的提示词">' + copyIcons +
        '<span class="agent-copy-label">复制提示词</span><span class="agent-copied-label">已复制</span></button></span></span>';
    }).join('') + '</div>';
  }

  function jobFor(id) {
    return state.tasks.find(task => task.id === id) || data()?.tasks.find(task => task.id === id);
  }

  function planCard(plan, createdAt = plan.createdAt) {
    const details = plan.kind === 'image'
      ? (imageRatios.find(item => item.size === plan.params.size)?.label || plan.params.size) + ' · ' + (plan.params.n * plan.prompts.length) + ' 张'
      : [plan.params.duration + ' 秒', plan.params.ratio, plan.params.resolution, plan.mode === 'frames' ? '首尾帧' : '参考图',
          typeof plan.params.generateAudio === 'boolean' ? (plan.params.generateAudio ? '有声' : '静音') : ''].filter(Boolean).join(' · ');
    const jobs = plan.taskIds?.map(jobFor) || [];
    const cost = plan.estimatedCost === null ? '费用未设置' : '预估 ¥' + formatPrice(plan.estimatedCost);
    const disabled = pending.has(projectId) ? ' disabled' : '';
    const button = (action, title, primary = false) => '<button type="button" class="' + (primary ? 'primary-button' : 'outline-button') + '" data-agent-action="' + action + '"' + disabled + '>' + title + '</button>';
    let actions = '';
    if (plan.status === 'pending') {
      actions = (plan.stale ? button('refresh', '更新方案', true) : button('confirm', '确认生成', true)) +
        button('edit', '编辑') + button('cancel', '取消');
    }
    if (plan.status === 'submitted' && jobs.some(job => job?.status === 'failed')) {
      const liveRetry = (plan.taskIds || []).some((id, index) => {
        if (jobs[index]?.status !== 'failed') return false;
        const root = plan.retryOf?.ids[index] || id;
        return !data().plans.some(other => {
          if (other.id === plan.id) return false;
          const retryIndex = other.retryOf?.ids.indexOf(root) ?? -1;
          return retryIndex >= 0 && (other.status === 'pending' ||
            (other.status === 'submitted' && jobFor(other.taskIds?.[retryIndex])?.status !== 'failed'));
        });
      });
      if (plan.canRetry || liveRetry) actions = button('retry', '拟定失败项重试');
    }
    const prompts = plan.prompts.map((prompt, index) => {
      const job = jobs[index];
      const results = (job?.resultIds || []).map(id => state.results.find(item => item.id === id)).filter(Boolean);
      const refs = results.map(item => ({ id: item.id, label: (item.kind === 'image' ? '图' : '视频') + item.mediaNumber, name: item.name, prompt: item.prompt || prompt }));
      const videos = results.filter(item => item.kind === 'video' && !item.deletedAt && item.mime !== 'image/svg+xml' && sourceUrl(item.dataUrl))
        .map(item => '<video controls playsinline preload="none" src="' + escape(sourceUrl(item.dataUrl)) + '" aria-label="预览视频' + escape(item.mediaNumber) + '"></video>').join('');
      return '<details data-agent-detail="' + escape(plan.id) + ':' + index + '"' + (plan.prompts.length === 1 ? ' open' : '') +
        '><summary>' + (plan.prompts.length === 1 ? '提示词' : '创意 ' + (index + 1)) +
        (job ? ' · ' + escape(jobStates[job.status]) : '') + '</summary><p class="agent-prompt">' + escape(prompt) + '</p>' +
        (job?.error ? '<p class="agent-job agent-plan-error">' + escape(job.error) + '</p>' : '') + '</details>' + refList(refs) + videos;
    }).join('');
    const additions = plan.references.filter(ref => plan.addToConfirmed.includes(ref.id)).map(ref => ref.label);
    return '<article class="agent-plan" data-agent-plan="' + escape(plan.id) + '"><div class="agent-plan-header"><strong>' + escape(skillNames[plan.skill]) +
      '</strong><span class="agent-plan-status">' + escape(planStates[plan.status]) + '</span></div><p class="agent-plan-description">' +
      escape([details, plan.model, plan.demo ? '演示模式' : '', cost].filter(Boolean).join(' · ')) + '</p>' + refList(plan.references) +
      (additions.length ? '<p class="agent-plan-description">确认后加入素材确认区：' + escape(additions.join('、')) + '</p>' : '') +
      (plan.stale && plan.status === 'pending' ? '<p class="agent-plan-error">生成设置有变更，请更新方案。</p>' : '') +
      prompts + (actions ? '<div class="agent-actions">' + actions + '</div>' : '') + messageTime(createdAt).html + '</article>';
  }

  function paint(scroll = false) {
    if (panel.hidden) return;
    const view = data(), base = $('#agentMessages');
    $('#agentModel').textContent = view?.model || '尚未配置文本模型';
    const loading = pending.has(projectId);
    $('#agentSubmit').disabled = loading || !view?.configured;
    $('#agentPick').disabled = loading;
    input.readOnly = loading;
    older.hidden = !view?.more;
    const displayed = new Set(), plans = new Map(view?.plans.map(plan => [plan.id, plan]));
    let html = (view?.messages || []).map((message, index, messages) => {
      if (message.planId) {
        displayed.add(message.planId);
        const plan = plans.get(message.planId);
        return plan ? planCard(plan, message.createdAt) : '';
      }
      const user = message.role === 'user';
      const previousAt = index ? messages[index - 1].createdAt : view.previousMessageAt;
      const time = messageTime(message.createdAt, user, previousAt);
      const body = '<p class="agent-message-text">' + escape(message.text) + '</p>' + refList(message.references);
      const copyAction = message.text
        ? '<button class="agent-copy-btn" type="button" data-agent-copy-message="' + escape(message.id) +
          '" aria-label="复制消息内容" title="复制">' + copyIcons + '<span class="agent-copied-label">已复制</span></button>'
        : '';
      return '<article class="agent-message' + (user ? ' agent-message-user' : '') + '">' +
        (user ? time.html + '<div class="agent-message-bubble" title="' + time.title + '">' + body + '</div>' : body) +
        '<div class="agent-message-actions">' + copyAction + (user ? '' : time.html) + '</div></article>';
    }).join('');
    for (const plan of view?.plans || []) {
      if (plan.status === 'pending' && !displayed.has(plan.id)) html += planCard(plan);
    }
    if (!html && !streams.has(projectId)) html = '<p class="agent-empty">' + (view ? view.configured
      ? '可以让我看参考图、拟提示词，或帮你准备生成方案。'
      : '请在模型设置中填写支持图片输入的文本模型。'
      : '正在读取项目对话…') + '</p>';
    const open = new Map([...base.querySelectorAll('details')].map(item => [item.dataset.agentDetail, item.open]));
    const before = timeline.scrollTop, nearEnd = timeline.scrollHeight - timeline.clientHeight - before < 45;
    if (setStableMarkup(base, html)) {
      for (const details of base.querySelectorAll('details')) {
        if (open.has(details.dataset.agentDetail)) details.open = open.get(details.dataset.agentDetail);
      }
      timeline.scrollTop = scroll || nearEnd ? timeline.scrollHeight : before;
    }
    paintStream(scroll);
  }

  function apply(target, view, prepend = false) {
    const previous = projects.get(target);
    if (previous && (prepend || previous.messages.length > view.messages.length || previous.extraHistory)) {
      const messages = new Map();
      const plans = new Map();
      for (const page of prepend ? [view, previous] : [previous, view]) {
        for (const message of page.messages) messages.set(message.id, message);
        for (const plan of page.plans) plans.set(plan.id, plan);
      }
      view.messages = [...messages.values()];
      view.plans = [...plans.values()];
      view.more = prepend ? view.more : previous.more;
      if (!prepend) view.previousMessageAt = previous.previousMessageAt;
      view.extraHistory = true;
    }
    projects.set(target, view);
  }

  async function load(target, before) {
    const path = api(target) + (before ? '?before=' + encodeURIComponent(before) : '');
    const view = await request(path);
    apply(target, view, Boolean(before));
    if (sameProject(target)) paint(!before);
  }

  function loadCurrent() {
    const target = projectId;
    if (!target) return;
    load(target).catch(err => {
      if (sameProject(target)) showFeedback(err.message);
    });
  }

  function closeMentions() {
    range = undefined;
    menu.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function updateMentions() {
    const before = input.value.slice(0, input.selectionStart);
    const found = /(?<![\w@])@([^@\s，。！？、；：…（）()[\]{}]*)$/.exec(before);
    if (!found || input.selectionStart !== input.selectionEnd) return closeMentions();
    const query = found[1].toLowerCase();
    range = { start: found.index, end: before.length };
    matches = currentAssets().filter(item => item.available &&
      (item.label.includes(query) || (item.name || '').toLowerCase().includes(query))).slice(0, 20);
    selected = Math.min(selected, Math.max(0, matches.length - 1));
    const items = matches.map((item, index) => '<button class="agent-mention" type="button" id="agentOption' + index +
      '" role="option" aria-selected="' + (index === selected) + '" data-agent-option="' + index + '">' +
      (item.thumbnail ? '<img loading="lazy" src="' + escape(item.thumbnail) + '" alt="">' : '') +
      '<b>' + escape(item.label) + '</b><span>' + escape(item.name) + '</span></button>');
    setStableMarkup(menu, items.join('') || '<p class="agent-empty">没有可引用的素材</p>');
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (matches.length) input.setAttribute('aria-activedescendant', 'agentOption' + selected);
    else input.removeAttribute('aria-activedescendant');
  }

  function insertToken(token, start = input.selectionStart, end = input.selectionEnd) {
    const prefix = /[\w@]/.test(input.value[start - 1] || '') ? ' ' : '';
    const suffix = /\s/.test(input.value[end] || '') ? '' : ' ';
    const next = prefix + token + suffix;
    if (input.value.length + next.length - (end - start) > input.maxLength) return;
    input.setRangeText(next, start, end, 'end');
    drafts.set(projectId, input.value);
    input.focus();
    closeMentions();
  }

  function pick(index) {
    const item = matches[index];
    if (range && item) insertToken('@' + item.label, range.start, range.end);
  }

  function closeEditor() {
    activeEditor = undefined;
    editor.hidden = true;
    setStableMarkup(editor, '');
  }

  function showEditor(plan) {
    activeEditor = plan.id;
    const select = (name, label, current, options) => '<label>' + label + '<select name="' + name + '">' +
      (name === 'size' && !options.some(([value]) => value === current) ? '<option value="" disabled selected hidden>保留当前尺寸</option>' : '') +
      options.map(([value, title]) => '<option value="' + escape(value) + '"' + (value === current ? ' selected' : '') + '>' + escape(title) + '</option>').join('') + '</select></label>';
    const number = (name, label, value, min, max) => '<label>' + label + '<input name="' + name +
      '" required type="number" min="' + min + '" max="' + max + '" value="' + escape(value) + '"></label>';
    const limits = videoLimits(state.generation);
    const references = plan.references.map(ref => ref.label).join(' ');
    const fields = plan.kind === 'image'
      ? select('size', '画面比例', plan.params.size, [...imageRatios.map(({ size, label }) => [size, label]), ['auto', 'auto']]) +
        (plan.skill === 'image' ? number('count', '数量', plan.params.n, 1, state.imageMaxCount) : '')
      : number('duration', '时长（秒）', plan.params.duration, limits.min, limits.max) +
        select('ratio', '画幅比例', plan.params.ratio, videoRatios().map(value => [value, value])) +
        select('resolution', '分辨率', plan.params.resolution, limits.resolutions.map(value => [value, value])) +
        select('mode', '素材模式', plan.mode, state.videoApiType === 'volcengine' ? [['reference', '参考图']] : [['reference', '参考图'], ['frames', '首尾帧']]) +
        (state.videoApiType === 'volcengine' ? '<label><input type="checkbox" name="generateAudio"' + (plan.params.generateAudio === false ? '' : ' checked') + '> 生成声音</label>' : '');
    setStableMarkup(editor, '<form><strong>编辑方案</strong>' +
      plan.prompts.map((prompt, index) => '<label>提示词 ' + (index + 1) + '<textarea name="prompt" rows="3" maxlength="32000" required>' + escape(prompt) + '</textarea></label>').join('') +
      '<label>参考图编号<input name="references" value="' + escape(references) + '" placeholder="例如 图1 图3"></label>' +
      '<div class="agent-editor-grid">' + fields + '</div><div class="agent-actions"><button type="submit" class="primary-button">保存新版</button><button type="button" class="outline-button" data-agent-close-editor>返回</button></div></form>');
    editor.hidden = false;
    editor.querySelector('textarea')?.focus();
  }

  async function submit(path, body, generates = false) {
    const target = projectId;
    if (!target || pending.has(target)) return false;
    const streaming = path === '/message' && !generates;
    pending.add(target);
    if (streaming) {
      const time = messageTime(new Date(), true, data()?.messages.at(-1)?.createdAt);
      streams.set(target, { text: body.text, reply: '', time });
    }
    showFeedback(generates ? '正在确认和提交…' : '助手正在处理…');
    paint(streaming);
    try {
      if (generates) await flushMaterials();
      const view = streaming ? await streamMessage(target, body) : await post(api(target) + path, body);
      apply(target, view);
      if (generates) await onGeneration(target);
      if (sameProject(target)) showFeedback();
      return true;
    } catch (err) {
      if (sameProject(target)) showFeedback(err.message);
      return false;
    } finally {
      pending.delete(target);
      streams.delete(target);
      if (sameProject(target)) paint(true);
    }
  }

  function setOpen(value) {
    isOpen = value;
    panel.hidden = !projectId || !value;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) {
      paint(true);
      loadCurrent();
    } else closeMentions();
  }
  toggle.addEventListener('click', () => setOpen(!isOpen));
  $('#agentClose').addEventListener('click', () => { setOpen(false); toggle.focus(); });
  older.addEventListener('click', async () => {
    const first = data()?.messages[0];
    if (!first) return;
    older.disabled = true;
    const target = projectId, height = timeline.scrollHeight, offset = timeline.scrollTop;
    try {
      await load(target, first.id);
      if (sameProject(target)) timeline.scrollTop = timeline.scrollHeight - height + offset;
    } catch (err) {
      if (sameProject(target)) showFeedback(err.message);
    } finally { older.disabled = false; }
  });
  input.addEventListener('input', () => {
    drafts.set(projectId, input.value);
    selected = 0;
    updateMentions();
  });
  input.addEventListener('click', updateMentions);
  input.addEventListener('blur', closeMentions);
  input.addEventListener('compositionend', updateMentions);
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); closeMentions(); return; }
    if (!menu.hidden && matches.length) {
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
        updateMentions();
        $('#agentOption' + selected)?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        pick(selected);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      $('#agentForm').requestSubmit();
    }
  });
  $('#agentPick').addEventListener('click', () => {
    const start = input.selectionStart, end = input.selectionEnd;
    const prefix = /[\w@]/.test(input.value[start - 1] || '') ? ' ' : '';
    input.setRangeText(prefix + '@', start, end, 'end');
    input.focus();
    drafts.set(projectId, input.value);
    updateMentions();
  });
  menu.addEventListener('pointerdown', event => event.preventDefault());
  menu.addEventListener('click', event => {
    const option = event.target.closest('[data-agent-option]');
    if (option) pick(Number(option.dataset.agentOption));
  });
  $('#agentForm').addEventListener('submit', async event => {
    event.preventDefault();
    const content = input.value.trim(), target = projectId;
    if (!content) return;
    closeMentions();
    const generates = /^(?:确认(?:生成)?|按(?:这个|这份)方案生成|就按这个生成)[。！？!\s]*$/.test(content);
    const active = generates ? data()?.plans.filter(plan => plan.status === 'pending') : [];
    const planId = active?.length === 1 ? active[0].id : undefined;
    if (await submit('/message', { text: content, planId }, generates)) {
      drafts.delete(target);
      if (sameProject(target)) { input.value = ''; input.focus(); }
    }
  });
  timeline.addEventListener('click', async event => {
    const copyMessage = event.target.closest('[data-agent-copy-message]');
    if (copyMessage) {
      const message = data()?.messages.find(item => item.id === copyMessage.dataset.agentCopyMessage);
      if (!message?.text) return;
      if (await copyText(message.text)) markCopied(copyMessage);
      else showFeedback('复制失败，请手动选择复制。');
      return;
    }
    const copyPrompt = event.target.closest('[data-agent-copy-prompt]');
    if (copyPrompt) {
      const prompt = promptForMedia(copyPrompt.dataset.agentCopyPrompt);
      if (!prompt) return showFeedback('该图片暂无可复制的提示词。');
      if (await copyText(prompt)) markCopied(copyPrompt);
      else showFeedback('复制失败，请手动选择复制。');
      return;
    }
    const mediaButton = event.target.closest('[data-agent-media]');
    if (mediaButton) return locate(mediaButton.dataset.agentMedia);
    const button = event.target.closest('[data-agent-action]');
    if (!button) return;
    const planId = button.closest('[data-agent-plan]').dataset.agentPlan;
    const plan = data()?.plans.find(item => item.id === planId);
    if (!plan) return;
    if (button.dataset.agentAction === 'edit') return showEditor(plan);
    await submit('/plan/' + planId, { action: button.dataset.agentAction }, button.dataset.agentAction === 'confirm');
  });
  editor.addEventListener('click', event => { if (event.target.closest('[data-agent-close-editor]')) closeEditor(); });
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    const plan = data()?.plans.find(item => item.id === activeEditor);
    if (!plan) return;
    const values = new FormData(event.target);
    const labels = String(values.get('references') || '').trim().split(/[\s,，、]+/).filter(Boolean);
    const changes = {
      prompts: values.getAll('prompt'),
      references: labels.map(value => {
        const label = value.replace(/^@/, '');
        return { label, use: plan.references.find(item => item.label === label)?.use || '' };
      }),
    };
    for (const field of ['size', 'count', 'duration', 'ratio', 'resolution', 'mode']) {
      if (values.has(field)) changes[field] = ['count', 'duration'].includes(field) ? Number(values.get(field)) : values.get(field);
    }
    if (event.target.elements.generateAudio) changes.generateAudio = values.has('generateAudio');
    if (await submit('/plan/' + plan.id, { action: 'edit', changes }) && activeEditor === plan.id) closeEditor();
  });

  return {
    render() {
      const next = currentProject()?.id;
      if (next !== projectId) {
        projectId = next;
        input.value = drafts.get(next) || '';
        closeEditor();
        showFeedback();
        setOpen(isOpen);
      }
      toggle.hidden = !next;
      paint();
    },
    refresh: loadCurrent,
    drop(recordId) {
      const item = currentAssets().find(record => record.id === recordId && record.available);
      if (item && !pending.has(projectId)) insertToken('@' + item.label);
    },
  };
}
