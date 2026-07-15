(() => {
  'use strict';

  const $ = (selector, parent = document) => parent.querySelector(selector);
  const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
  const pageTitles = {
    models: ['模型引擎', 'LLM CONTROL PLANE'],
    employees: ['数字员工', 'DIGITAL WORKFORCE'],
    outlook: ['瞭望采集', 'OUTLOOK COLLECTION'],
    warehouse: ['数据仓库', 'KNOWLEDGE WAREHOUSE'],
    deep: ['深度采集任务', 'DEEP COLLECTION PIPELINE']
  };

  const state = {
    csrfToken: '',
    activeTab: 'models',
    dialogSubmit: null,
    searchTimers: {},
    models: { items: [], options: [], optionsLoaded: false, query: '', status: '', category: '', page: 1, pageSize: 6, total: 0, stats: {}, loaded: false },
    employees: { items: [], query: '', type: '', page: 1, pageSize: 20, total: 0, loaded: false },
    outlook: {
      sources: [], sourceQuery: '', sourcePage: 1, sourcePageSize: 20, sourceTotal: 0,
      results: [], resultPage: 1, resultPageSize: 12,
      selectedSources: new Set(), selectedResults: new Set(), keyword: ''
    },
    warehouse: { items: [], selected: new Set(), page: 1, pageSize: 20, total: 0, keyword: '', loaded: false },
    deep: { tasks: [], polling: new Map(), loaded: false }
  };

  class RequestError extends Error {
    constructor(message, status = 0, payload = null) {
      super(message);
      this.status = status;
      this.payload = payload;
    }
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[character]));
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function itemList(payload, keys = []) {
    const candidates = [...keys, 'items', 'data', 'results', 'rows', 'list', 'models', 'employees', 'sources', 'tasks'];
    for (const key of candidates) {
      if (Array.isArray(payload?.[key])) return payload[key];
      if (Array.isArray(payload?.data?.[key])) return payload.data[key];
    }
    return [];
  }

  function objectValue(payload, keys = []) {
    for (const key of keys) {
      if (payload && payload[key] !== undefined) return payload[key];
      if (payload?.data && payload.data[key] !== undefined) return payload.data[key];
    }
    return null;
  }

  function totalFrom(payload, fallback = 0) {
    const pagination = payload?.pagination || payload?.page || payload?.data?.pagination || {};
    const values = [payload?.total, payload?.count, payload?.data?.total, payload?.data?.count, pagination.total, pagination.count];
    const total = values.find((value) => Number.isFinite(Number(value)));
    return total === undefined ? fallback : Number(total);
  }

  function text(value, fallback = '—') {
    const result = String(value ?? '').trim();
    return result || fallback;
  }

  function number(value, fallback = 0) {
    const result = Number(value);
    return Number.isFinite(result) ? result : fallback;
  }

  function formatNumber(value) {
    return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(number(value));
  }

  function formatTokens(value) {
    const amount = number(value);
    if (amount >= 1000000) return `${(amount / 1000000).toFixed(amount >= 10000000 ? 0 : 1)}M`;
    if (amount >= 1000) return `${(amount / 1000).toFixed(amount >= 10000 ? 0 : 1)}K`;
    return String(Math.round(amount));
  }

  function dateText(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).replace('T', ' ').slice(0, 19);
    return date.toLocaleString('zh-CN', { hour12: false }).replaceAll('/', '-');
  }

  function elapsedText(value) {
    if (!value) return '未记录';
    const milliseconds = Date.now() - new Date(value).getTime();
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return dateText(value);
    const minutes = Math.floor(milliseconds / 60000);
    if (minutes < 1) return '刚刚更新';
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} 小时前`;
    return `${Math.floor(hours / 24)} 天前`;
  }

  function statusOf(item, defaultStatus = 'active') {
    const source = item?.status ?? item?.state ?? item?.enabled ?? item?.is_active;
    if (source === false || source === 0 || source === '0') return 'disabled';
    if (!source) return defaultStatus;
    const normalized = String(source).toLowerCase();
    if (['inactive', 'disable', 'disabled', 'stopped', 'off'].includes(normalized)) return 'disabled';
    if (['complete', 'completed', 'success', 'done'].includes(normalized)) return 'completed';
    if (['fail', 'failed', 'error'].includes(normalized)) return 'failed';
    if (['run', 'running', 'processing'].includes(normalized)) return 'running';
    if (['pending', 'queued', 'wait'].includes(normalized)) return 'pending';
    return normalized;
  }

  function responseMessage(payload, fallback = '操作完成') {
    return payload?.message || payload?.msg || payload?.data?.message || fallback;
  }

  function toast(message, type = 'success') {
    const region = $('#toastRegion');
    if (!region) return;
    const node = document.createElement('div');
    node.className = `toast${type === 'error' ? ' is-error' : ''}`;
    node.innerHTML = `<i data-lucide="${type === 'error' ? 'circle-alert' : 'circle-check'}" aria-hidden="true"></i><span>${escapeHtml(message)}</span>`;
    region.append(node);
    refreshIcons();
    window.setTimeout(() => {
      node.style.opacity = '0';
      node.style.transform = 'translateY(7px)';
      window.setTimeout(() => node.remove(), 180);
    }, 4400);
  }

  function loadingState(label = '正在加载数据…') {
    return `<div class="loading-state"><i data-lucide="loader-circle" aria-hidden="true"></i><p>${escapeHtml(label)}</p></div>`;
  }

  function emptyState(label, icon = 'inbox') {
    return `<div class="empty-state"><i data-lucide="${icon}" aria-hidden="true"></i><p>${escapeHtml(label)}</p></div>`;
  }

  function errorState(error, retryAction) {
    const button = retryAction ? `<button class="button button-secondary button-small" type="button" data-action="${escapeHtml(retryAction)}">重新加载</button>` : '';
    return `<div class="empty-state error-state"><i data-lucide="circle-alert" aria-hidden="true"></i><p>${escapeHtml(error?.message || '加载失败，请稍后重试')}</p>${button}</div>`;
  }

  function queryString(values = {}) {
    const query = new URLSearchParams();
    Object.entries(values).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    });
    const textValue = query.toString();
    return textValue ? `?${textValue}` : '';
  }

  function endpoint(url, options = {}) {
    return { url, ...options };
  }

  async function fetchCsrf() {
    const response = await fetch('/api/csrf', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.token) throw new RequestError(payload.message || '无法取得安全令牌', response.status, payload);
    state.csrfToken = payload.token;
  }

  async function apiRequest(candidates, options = {}) {
    const requests = asArray(candidates).map((candidate) => typeof candidate === 'string' ? endpoint(candidate) : candidate);
    let unavailable = null;
    for (const candidate of requests) {
      const method = (candidate.method || options.method || 'GET').toUpperCase();
      const body = candidate.body !== undefined ? candidate.body : options.body;
      const headers = { Accept: 'application/json', ...(options.headers || {}), ...(candidate.headers || {}) };
      const init = { method, credentials: 'same-origin', headers };
      if (!['GET', 'HEAD'].includes(method)) {
        headers['x-csrf-token'] = state.csrfToken;
        headers['X-XSRFToken'] = state.csrfToken;
      }
      if (body !== undefined && body !== null) {
        if (body instanceof FormData || typeof body === 'string') init.body = body;
        else {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify(body);
        }
      }
      let response;
      try {
        response = await fetch(candidate.url, init);
      } catch (error) {
        unavailable = new RequestError('网络连接失败，请检查服务是否启动', 0);
        continue;
      }
      const contentType = response.headers.get('content-type') || '';
      const raw = await response.text();
      let payload = {};
      if (raw) {
        try { payload = JSON.parse(raw); } catch { payload = { message: raw }; }
      }
      if (response.status === 401) {
        window.location.assign('/login');
        throw new RequestError('登录状态已失效', 401, payload);
      }
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        unavailable = new RequestError(responseMessage(payload, '接口暂不可用'), response.status, payload);
        continue;
      }
      if (!response.ok || payload?.success === false || (payload?.code !== undefined && Number(payload.code) !== 0)) {
        throw new RequestError(responseMessage(payload, `请求失败（${response.status}）`), response.status, payload);
      }
      return { payload, url: candidate.url, response, contentType };
    }
    throw unavailable || new RequestError('没有可用的服务接口');
  }

  async function streamRequest(candidates, onEvent) {
    const requests = asArray(candidates).map((candidate) => typeof candidate === 'string' ? endpoint(candidate) : candidate);
    let unavailable = null;
    for (const candidate of requests) {
      const headers = {
        Accept: 'text/event-stream, application/json',
        'Content-Type': 'application/json',
        'x-csrf-token': state.csrfToken,
        'X-XSRFToken': state.csrfToken,
        ...(candidate.headers || {})
      };
      let response;
      try {
        response = await fetch(candidate.url, {
          method: candidate.method || 'POST', credentials: 'same-origin', headers,
          body: JSON.stringify(candidate.body || {})
        });
      } catch {
        unavailable = new RequestError('网络连接失败，请检查服务是否启动', 0);
        continue;
      }
      if (response.status === 401) {
        window.location.assign('/login');
        throw new RequestError('登录状态已失效', 401);
      }
      if ([404, 405, 501].includes(response.status)) {
        unavailable = new RequestError('流式接口暂不可用', response.status);
        continue;
      }
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new RequestError(responseMessage(payload, '流式请求失败'), response.status, payload);
      }
      const contentType = response.headers.get('content-type') || '';
      if (!response.body || !contentType.includes('text/event-stream')) {
        const payload = await response.json().catch(() => ({}));
        const data = objectValue(payload, ['data', 'result']) || payload;
        onEvent({ type: 'content', content: data.content || data.response || data.message || JSON.stringify(data) });
        onEvent({ type: 'done', content: data });
        return { url: candidate.url, payload };
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\n\n/);
        buffer = blocks.pop() || '';
        blocks.forEach((block) => parseSseBlock(block, onEvent));
      }
      if (buffer.trim()) parseSseBlock(buffer, onEvent);
      return { url: candidate.url };
    }
    throw unavailable || new RequestError('没有可用的流式接口');
  }

  function parseSseBlock(block, onEvent) {
    const dataLines = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
    if (!dataLines.length) return;
    const raw = dataLines.join('\n');
    if (raw === '[DONE]') {
      onEvent({ type: 'done' });
      return;
    }
    try { onEvent(JSON.parse(raw)); } catch { onEvent({ type: 'content', content: raw }); }
  }

  const modelUrls = (suffix = '', query = '') => [
    `/api/admin/advanced/models${suffix}${query}`,
    `/api/admin/models${suffix}${query}`,
    `/admin/api/model${query}`
  ];
  const employeeUrls = (suffix = '', query = '') => [
    `/api/admin/advanced/employees${suffix}${query}`,
    `/api/admin/employees${suffix}${query}`,
    `/admin/api/employees${query}`
  ];
  const sourceUrls = (suffix = '', query = '') => [
    `/api/admin/advanced/outlook/sources${suffix}${query}`,
    `/api/admin/advanced/outlook-sources${suffix}${query}`,
    `/admin/api/outlook/sources${query}`
  ];
  const warehouseUrls = (suffix = '', query = '') => [
    `/api/admin/advanced/warehouse${suffix}${query}`,
    `/api/admin/warehouse${suffix}${query}`,
    `/admin/api/data/warehouse${query}`
  ];

  function normalModel(item) {
    return {
      ...item,
      id: item.id ?? item.model_id,
      name: item.name || item.displayName || item.model_name || item.modelName || item.code,
      provider: item.provider || item.vendor || item.platform || '自定义服务',
      modelName: item.modelName || item.model_name || item.model || item.code || item.name,
      apiBase: item.apiBase || item.api_base || item.base_url || item.endpoint || '',
      category: item.category || item.type || 'text',
      status: statusOf(item),
      isDefault: Boolean(item.isDefault ?? item.is_default ?? item.default),
      temperature: item.temperature ?? .7,
      topP: item.topP ?? item.top_p ?? 1,
      maxTokens: item.maxTokens ?? item.max_tokens ?? 2048,
      totalTokens: item.totalTokens ?? item.total_tokens ?? 0,
      todayTokens: item.todayTokens ?? item.today_tokens ?? 0,
      systemPrompt: item.systemPrompt || item.system_prompt || '',
      hasKey: Boolean(item.hasKey ?? item.has_key ?? item.apiKeyConfigured ?? item.api_key_configured ?? item.api_key ?? item.apiKey),
      updatedAt: item.updatedAt || item.updated_at || item.createdAt || item.created_at
    };
  }

  function normalEmployee(item) {
    const jsonText = (value) => typeof value === 'string' ? value : JSON.stringify(value || {});
    const modelId = item.modelId ?? item.model_id ?? '';
    const configuredModel = state.models.options.find((model) => String(model.id) === String(modelId));
    return {
      ...item,
      id: item.id ?? item.employee_id,
      name: item.name || item.employee_name || item.code,
      description: item.description || item.desc || '',
      type: String(item.type || item.employeeType || item.employee_type || 'llm').toLowerCase(),
      icon: item.icon || 'bot',
      modelId,
      modelName: item.modelName || item.model_name || item.model || configuredModel?.name || configuredModel?.modelName || '',
      systemPrompt: item.systemPrompt || item.system_prompt || '',
      apiUrl: item.apiUrl || item.api_url || '',
      apiMethod: item.apiMethod || item.api_method || 'GET',
      apiHeaders: jsonText(item.apiHeaders ?? item.api_headers ?? {}),
      apiParams: jsonText(item.apiParams ?? item.api_params ?? {}),
      responseTemplate: jsonText(item.responseTemplate ?? item.response_template ?? {}),
      status: statusOf(item),
      updatedAt: item.updatedAt || item.updated_at || item.createdAt || item.created_at
    };
  }

  function normalSource(item) {
    return {
      ...item,
      id: item.id ?? item.source_id,
      name: item.name || item.source_name || item.code,
      description: item.description || item.desc || '',
      urlTemplate: item.urlTemplate || item.url_template || item.url || '',
      method: item.method || item.request_method || 'GET',
      headers: item.headers || item.request_headers || '{}',
      status: statusOf(item),
      updatedAt: item.updatedAt || item.updated_at || item.createdAt || item.created_at
    };
  }

  function normalWarehouse(item) {
    const deepCollected = Boolean(item.deepCollected ?? item.deep_collected ?? item.deep_collected_at ?? item.deep_collection);
    return {
      ...item,
      id: item.id ?? item.dw_id ?? item.item_id,
      title: item.title || item.name || item.headline || item.code,
      url: item.url || item.link || '',
      source: item.sourceName || item.source_name || item.source || '',
      keyword: item.keyword || item.topic || '',
      time: item.time || item.published_at || item.createdAt || item.created_at || item.updatedAt || item.updated_at,
      createdAt: item.createdAt || item.created_at || item.insertedAt || item.inserted_at,
      brief: item.brief || item.summary || item.description || '',
      deepCollected,
      deepStatus: statusOf({ status: item.deepStatus || item.deep_status || (deepCollected ? 'completed' : 'pending') }, deepCollected ? 'completed' : 'pending')
    };
  }

  function normalTask(item) {
    const result = parseJson(item.result ?? item.result_json ?? item.output, null);
    const steps = parseJson(item.steps ?? item.logs ?? item.progress_logs, []);
    return {
      ...item,
      id: item.id ?? item.task_id,
      dwId: item.dwId ?? item.dw_id ?? item.warehouse_id ?? item.item_id,
      title: item.title || item.item_title || item.warehouse_title || `采集任务 #${item.id ?? item.task_id ?? '—'}`,
      employeeName: item.employeeName || item.employee_name || item.employee || '',
      status: statusOf(item, 'pending'),
      progress: Math.max(0, Math.min(100, number(item.progress ?? item.percent ?? (statusOf(item) === 'completed' ? 100 : 0)))),
      result,
      steps: asArray(steps),
      error: item.error || item.error_msg || item.message || '',
      createdAt: item.createdAt || item.created_at || item.started_at,
      updatedAt: item.updatedAt || item.updated_at || item.finished_at || item.created_at
    };
  }

  function parseJson(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'object') return value;
    try { return JSON.parse(value); } catch { return fallback; }
  }

  function invalidateModelOptions() {
    state.models.optionsLoaded = false;
  }

  async function loadAllModelOptions(force = false) {
    if (state.models.optionsLoaded && !force) return state.models.options;
    const query = queryString({ page: 1, pageSize: 100, limit: 100 });
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/models${query}`),
      endpoint(`/api/admin/models${query}`),
      endpoint('/api/chat/models')
    ]);
    state.models.options = itemList(result.payload, ['models']).map(normalModel);
    state.models.optionsLoaded = true;
    return state.models.options;
  }

  async function markdownPrompt(files) {
    const documents = await Promise.all(asArray(files).slice(0, 10).map(async (file) => ({
      name: file.name || '能力文档.md',
      content: await file.text()
    })));
    return documents
      .filter((document) => document.content.trim())
      .map((document) => `## 能力文档：${document.name}\n${document.content.trim()}`)
      .join('\n\n');
  }

  async function loadModels() {
    const target = $('#modelsList');
    target.innerHTML = loadingState('正在读取模型引擎…');
    refreshIcons();
    try {
      const query = queryString({ keyword: state.models.query, search: state.models.query, status: state.models.status, category: state.models.category, page: state.models.page, pageSize: state.models.pageSize, limit: state.models.pageSize });
      const result = await apiRequest(modelUrls('', query));
      const items = itemList(result.payload, ['models']).map(normalModel);
      state.models.items = items;
      state.models.total = totalFrom(result.payload, items.length);
      state.models.stats = result.payload?.stats || result.payload?.data?.stats || {};
      state.models.loaded = true;
      renderModels();
      updateNavCount('navModelsCount', state.models.stats.total ?? state.models.total);
      setLastSync();
    } catch (error) {
      target.innerHTML = errorState(error, 'models-reload');
      refreshIcons();
    }
  }

  function renderModels() {
    const items = state.models.items;
    const target = $('#modelsList');
    const stats = state.models.stats || {};
    const total = number(stats.total, state.models.total);
    const active = number(stats.active, items.filter((item) => item.status === 'active').length);
    const defaultCount = number(stats.defaultCount ?? stats.default_count, items.filter((item) => item.isDefault).length);
    const withKey = number(stats.withKey ?? stats.with_key, items.filter((item) => item.hasKey).length);
    const todayTokens = number(stats.todayTokens ?? stats.today_tokens, items.reduce((sum, item) => sum + number(item.todayTokens ?? item.today_tokens), 0));
    $('#modelMetrics').innerHTML = metricCards([
      ['已配置模型', total, '全部服务', 'blue'],
      ['启用中', active, '可接收调度', 'green'],
      ['今日 Token', todayTokens, '模型调用累计', 'violet'],
      ['已配置密钥', withKey, defaultCount ? '默认模型已就绪' : '尚未指定默认模型', 'orange']
    ]);
    const totalPages = Math.max(1, Math.ceil(state.models.total / state.models.pageSize));
    $('#modelResultNote').textContent = `共 ${state.models.total} 个模型 · 第 ${state.models.page}/${totalPages} 页`;
    if (!items.length) {
      target.innerHTML = emptyState('没有符合条件的模型引擎', 'bot');
      renderModelPagination();
      refreshIcons();
      return;
    }
    const maxTotalTokens = Math.max(1, ...items.map((item) => number(item.totalTokens)));
    const maxTodayTokens = Math.max(1, ...items.map((item) => number(item.todayTokens)));
    target.innerHTML = items.map((item) => `
      <article class="model-card${item.isDefault ? ' is-default' : ''}${item.status !== 'active' ? ' is-disabled' : ''}">
        <div class="entity-card-head">
          <span class="entity-icon"><i data-lucide="bot" aria-hidden="true"></i></span>
          <div class="entity-card-name"><h3 title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3><p title="${escapeHtml(item.modelName)}">${escapeHtml(item.provider)} · ${escapeHtml(item.modelName)}</p></div>
          <button class="card-menu-button" type="button" data-action="model-edit" data-id="${escapeHtml(item.id)}" aria-label="编辑 ${escapeHtml(item.name)}"><i data-lucide="settings-2" aria-hidden="true"></i></button>
        </div>
        <div class="entity-tags">
          ${item.isDefault ? '<span class="tag is-cyan">默认引擎</span>' : ''}
          <span class="tag">${escapeHtml(categoryLabel(item.category))}</span>
          <span class="tag ${item.hasKey ? 'is-cyan' : 'is-orange'}">${item.hasKey ? '🔑 已配置 Key' : '⚠ 未配置 Key'}</span>
          <span class="status-pill ${statusClass(item.status)}">${escapeHtml(statusLabel(item.status))}</span>
        </div>
        <div class="model-details"><div><b>${escapeHtml(String(item.temperature))}</b><span>温度</span></div><div><b>${escapeHtml(String(item.topP))}</b><span>Top P</span></div><div><b>${escapeHtml(formatNumber(item.maxTokens))}</b><span>Max Tokens</span></div></div>
        <div class="model-token-usage" aria-label="Token 使用统计">
          <div class="token-usage-row"><span>累计</span><div class="token-usage-track"><b style="width:${Math.round(number(item.totalTokens) / maxTotalTokens * 100)}%"></b></div><strong>${escapeHtml(formatTokens(item.totalTokens))}</strong></div>
          <div class="token-usage-row"><span>今日</span><div class="token-usage-track"><b class="is-today" style="width:${Math.round(number(item.todayTokens) / maxTodayTokens * 100)}%"></b></div><strong>${escapeHtml(formatTokens(item.todayTokens))}</strong></div>
        </div>
        <p class="entity-description">${escapeHtml(item.systemPrompt || item.apiBase || '尚未配置系统提示词或服务地址')}</p>
        <div class="card-action-row">
          <button class="button button-secondary button-small" type="button" data-action="model-chat" data-id="${escapeHtml(item.id)}"><i data-lucide="messages-square" aria-hidden="true"></i>对话</button>
          <button class="button button-secondary button-small" type="button" data-action="model-test" data-id="${escapeHtml(item.id)}"><i data-lucide="plug-zap" aria-hidden="true"></i>测试</button>
          <button class="button button-ghost" type="button" data-action="model-toggle" data-id="${escapeHtml(item.id)}" title="${item.status === 'active' ? '停用' : '启用'}"><i data-lucide="${item.status === 'active' ? 'pause-circle' : 'play-circle'}" aria-hidden="true"></i></button>
          ${item.isDefault ? '' : `<button class="button button-ghost" type="button" data-action="model-default" data-id="${escapeHtml(item.id)}" title="设为默认"><i data-lucide="star" aria-hidden="true"></i></button>`}
          <button class="button button-ghost" type="button" data-action="model-delete" data-id="${escapeHtml(item.id)}" title="删除"><i data-lucide="trash-2" aria-hidden="true"></i></button>
        </div>
      </article>`).join('');
    renderModelPagination();
    refreshIcons();
  }

  function renderModelPagination() {
    const target = $('#modelPagination');
    const totalPages = Math.max(1, Math.ceil(state.models.total / state.models.pageSize));
    if (totalPages <= 1) { target.innerHTML = ''; return; }
    const page = state.models.page;
    const positions = new Set([1, totalPages, page - 1, page, page + 1].filter((item) => item >= 1 && item <= totalPages));
    let previous = 0;
    const buttons = [...positions].sort((a, b) => a - b).map((index) => {
      const spacer = index - previous > 1 ? '<span class="result-note">…</span>' : '';
      previous = index;
      return `${spacer}<button type="button" class="${index === page ? 'is-current' : ''}" data-model-page="${index}">${index}</button>`;
    }).join('');
    target.innerHTML = `<button type="button" data-model-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>上一页</button>${buttons}<button type="button" data-model-page="${page + 1}" ${page === totalPages ? 'disabled' : ''}>下一页</button>`;
  }

  function metricCards(items) {
    return items.map(([label, value, hint, tone]) => `<div class="metric-card is-${tone}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(formatNumber(value))}</strong><small>${escapeHtml(hint)}</small></div>`).join('');
  }

  function categoryLabel(value) {
    return ({ text: '文本', image: '图像', audio: '音频', video: '视频', multimodal: '多模态', embedding: '向量嵌入' }[String(value || '').toLowerCase()] || text(value));
  }

  function statusLabel(value) {
    return ({ active: '已启用', disabled: '已停用', completed: '已完成', failed: '失败', running: '执行中', pending: '排队中' }[value] || text(value));
  }

  function statusClass(value) {
    return `is-${['active', 'disabled', 'completed', 'failed', 'running', 'pending'].includes(value) ? value : 'pending'}`;
  }

  function updateNavCount(id, value) {
    const target = document.getElementById(id);
    if (target) target.textContent = Number.isFinite(Number(value)) ? String(value) : '–';
  }

  async function modelDetail(id) {
    const existing = state.models.items.find((item) => String(item.id) === String(id));
    if (existing) return existing;
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/models/${id}`),
      endpoint(`/api/admin/models/${id}`),
      endpoint(`/admin/api/model?id=${encodeURIComponent(id)}`)
    ]);
    return normalModel(objectValue(result.payload, ['model', 'item', 'data']) || result.payload);
  }

  function modelPayload(values) {
    return {
      name: values.name.trim(), provider: values.provider.trim(), modelName: values.modelName.trim(), model_name: values.modelName.trim(),
      apiBase: values.apiBase.trim(), api_base: values.apiBase.trim(), apiKey: values.apiKey.trim(), api_key: values.apiKey.trim(),
      category: values.category, temperature: number(values.temperature, .7), topP: number(values.topP, 1), top_p: number(values.topP, 1),
      maxTokens: number(values.maxTokens, 2048), max_tokens: number(values.maxTokens, 2048), systemPrompt: values.systemPrompt.trim(), system_prompt: values.systemPrompt.trim(),
      status: values.status, isDefault: Boolean(values.isDefault), is_default: Boolean(values.isDefault)
    };
  }

  async function showModelForm(id = null) {
    const model = id ? await modelDetail(id) : {
      name: '', provider: '', modelName: '', apiBase: '', apiKey: '', category: 'text', temperature: .7, topP: 1, maxTokens: 2048, systemPrompt: '', status: 'active', isDefault: false
    };
    openDialog({
      kicker: id ? 'MODEL ENGINE' : 'NEW MODEL ENGINE', title: id ? `编辑模型 · ${model.name}` : '新建模型引擎',
      description: 'API Key 仅会随提交请求发送，列表中不会回显密钥。',
      content: `<form class="dialog-form" id="modelForm">
        <label>显示名称<input name="name" required maxlength="100" value="${escapeHtml(model.name)}" placeholder="例如：DeepSeek 主引擎"></label>
        <label>服务商<input name="provider" maxlength="100" value="${escapeHtml(model.provider)}" placeholder="例如：DeepSeek / OpenAI"></label>
        <label>模型标识<input name="modelName" required maxlength="120" value="${escapeHtml(model.modelName)}" placeholder="例如：deepseek-chat"></label>
        <label>能力类型<select name="category"><option value="text" ${selectIf(model.category, 'text')}>文本</option><option value="image" ${selectIf(model.category, 'image')}>图像</option><option value="audio" ${selectIf(model.category, 'audio')}>音频</option><option value="video" ${selectIf(model.category, 'video')}>视频</option><option value="multimodal" ${selectIf(model.category, 'multimodal')}>多模态</option><option value="embedding" ${selectIf(model.category, 'embedding')}>向量嵌入</option></select></label>
        <label class="full-width">API Base<input name="apiBase" maxlength="500" value="${escapeHtml(model.apiBase)}" placeholder="https://api.example.com/v1"></label>
        <label>API Key<input name="apiKey" type="password" autocomplete="new-password" value="" placeholder="${id ? '留空则保持原密钥不变' : '可留空使用本地预览'}"></label>
        <label>状态<select name="status"><option value="active" ${selectIf(model.status, 'active')}>启用</option><option value="disabled" ${selectIf(model.status, 'disabled')}>停用</option></select></label>
        <label>温度<input name="temperature" type="number" min="0" max="2" step="0.1" value="${escapeHtml(model.temperature)}"></label>
        <label>Top P<input name="topP" type="number" min="0" max="1" step="0.01" value="${escapeHtml(model.topP)}"></label>
        <label class="full-width">最大输出 Token<input name="maxTokens" type="number" min="1" max="32768" step="1" value="${escapeHtml(model.maxTokens)}"></label>
        <label class="full-width">系统提示词<textarea name="systemPrompt" maxlength="8000" placeholder="可选：为该模型设置默认系统提示词">${escapeHtml(model.systemPrompt)}</textarea></label>
        <label class="checkbox-field full-width"><input name="isDefault" type="checkbox" ${model.isDefault ? 'checked' : ''}>设为默认模型引擎</label>
        <div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">取消</button><button class="button button-primary" type="submit"><i data-lucide="save" aria-hidden="true"></i>保存模型</button></div>
      </form>`,
      onSubmit: async (form) => {
        const values = formValues(form);
        const payload = modelPayload(values);
        if (!payload.name || !payload.modelName) throw new RequestError('请填写模型名称和模型标识');
        if (payload.isDefault && payload.status !== 'active') throw new RequestError('默认模型必须保持启用状态');
        const legacy = { action: id ? 'update' : 'create', id: id ? Number(id) : undefined, ...payload };
        const candidates = id ? [
          endpoint(`/api/admin/advanced/models/${id}`, { method: 'PATCH', body: payload }),
          endpoint(`/api/admin/models/${id}`, { method: 'PATCH', body: payload }),
          endpoint('/admin/api/model', { method: 'POST', body: legacy })
        ] : [
          endpoint('/api/admin/advanced/models', { method: 'POST', body: payload }),
          endpoint('/api/admin/models', { method: 'POST', body: payload }),
          endpoint('/admin/api/model', { method: 'POST', body: legacy })
        ];
        const result = await apiRequest(candidates);
        const savedId = Number(id || objectValue(result.payload, ['id', 'modelId', 'model_id']) || result.payload?.item?.id || result.payload?.data?.id);
        let successMessage = responseMessage(result.payload, id ? '模型已更新' : '模型已创建');
        if (payload.isDefault && savedId) {
          const defaultResult = await apiRequest([
            endpoint(`/api/admin/advanced/models/${savedId}/default`, { method: 'POST', body: {} }),
            endpoint(`/api/admin/models/${savedId}/default`, { method: 'POST', body: {} }),
            endpoint('/admin/api/model', { method: 'POST', body: { action: 'default', id: savedId } })
          ]);
          successMessage += `；${responseMessage(defaultResult.payload, '已设为默认模型')}`;
        }
        invalidateModelOptions();
        toast(successMessage);
        closeDialog();
        await loadModels();
      }
    });
  }

  async function setModelDefault(id) {
    const model = await modelDetail(id);
    const description = model.hasKey
      ? `确认将「${model.name}」设为当前默认模型引擎？`
      : `⚠「${model.name}」尚未配置 API Key，设为默认后将使用本地预览响应。是否继续？`;
    if (!await confirmDialog('设为默认模型', description, !model.hasKey)) return;
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/models/${id}/default`, { method: 'POST', body: {} }),
      endpoint(`/api/admin/models/${id}/default`, { method: 'POST', body: {} }),
      endpoint('/admin/api/model', { method: 'POST', body: { action: 'default', id: Number(id) } })
    ]);
    toast(responseMessage(result.payload, '已设为默认模型'));
    invalidateModelOptions();
    await loadModels();
  }

  async function toggleModel(id) {
    const model = state.models.items.find((item) => String(item.id) === String(id));
    if (!model) return;
    const status = model.status === 'active' ? 'disabled' : 'active';
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/models/${id}`, { method: 'PATCH', body: { status } }),
      endpoint('/admin/api/model', { method: 'POST', body: { action: 'toggle', id: Number(id), status } })
    ]);
    toast(responseMessage(result.payload, status === 'active' ? '模型已启用' : '模型已停用'));
    invalidateModelOptions();
    await loadModels();
  }

  async function testModel(id) {
    const model = await modelDetail(id);
    openDialog({
      kicker: 'CONNECTION TEST', title: `测试模型 · ${model.name}`, description: '执行一次安全的连通性测试，不会写入会话历史。',
      content: `<form class="dialog-form" id="modelTestForm"><label class="full-width">测试消息<textarea name="message" maxlength="1000">请用一句话确认模型服务连接正常。</textarea></label><div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">取消</button><button class="button button-primary" type="submit"><i data-lucide="plug-zap" aria-hidden="true"></i>开始测试</button></div></form>`,
      onSubmit: async (form) => {
        const message = String(new FormData(form).get('message') || '').trim();
        const result = await apiRequest([
          endpoint(`/api/admin/advanced/models/${id}/test`, { method: 'POST', body: { message } }),
          endpoint(`/api/admin/models/${id}/test`, { method: 'POST', body: { message } }),
          endpoint('/admin/api/model', { method: 'POST', body: { action: 'test', id: Number(id), message } })
        ]);
        const data = objectValue(result.payload, ['data', 'result', 'test']) || result.payload;
        const availableModels = asArray(data.models || data.availableModels || data.available_models);
        const modelList = availableModels.length ? `<div class="available-models"><p class="section-kicker">AVAILABLE MODELS</p><div>${availableModels.map((entry) => `<span class="tag">${escapeHtml(typeof entry === 'string' ? entry : entry.id || entry.name || JSON.stringify(entry))}</span>`).join('')}</div></div>` : '';
        $('#dialogContent').innerHTML = `<div class="deep-detail-layout"><span class="status-pill is-active">测试已完成</span><dl class="detail-grid"><dt>模型</dt><dd>${escapeHtml(model.name)}</dd><dt>测试结果</dt><dd>${escapeHtml(responseMessage(result.payload, data.response || data.content || '连接成功'))}</dd><dt>响应时间</dt><dd>${escapeHtml(String(data.responseTime || data.response_time || data.latency || '—'))}</dd></dl>${modelList}<pre class="result-json">${escapeHtml(JSON.stringify(data, null, 2))}</pre><div class="dialog-footer"><button class="button button-primary" type="button" data-action="dialog-close">完成</button></div></div>`;
        refreshIcons();
      }
    });
  }

  async function showModelChat(id) {
    const model = await modelDetail(id);
    openDialog({
      wide: true, kicker: 'STREAM CHAT', title: `模型对话 · ${model.name}`, description: `将通过 ${model.modelName} 建立一次流式预览会话。`,
      content: `<div class="dialog-chat"><div class="chat-transcript" id="modelTranscript"><div class="chat-message assistant">你好，我是「${escapeHtml(model.name)}」。请输入测试消息以开始流式对话。</div></div><form id="modelChatForm"><details class="chat-parameter-panel"><summary>调整对话参数</summary><div class="dialog-form"><label class="full-width">系统提示词<textarea name="systemPrompt" maxlength="8000">${escapeHtml(model.systemPrompt || '')}</textarea></label><label>Temperature<input name="temperature" type="number" min="0" max="2" step="0.1" value="${escapeHtml(model.temperature)}"></label><label>Top P<input name="topP" type="number" min="0" max="1" step="0.05" value="${escapeHtml(model.topP)}"></label><label>Max Tokens<input name="maxTokens" type="number" min="1" max="32768" step="1" value="${escapeHtml(model.maxTokens)}"></label></div></details><div class="chat-compose"><textarea name="message" maxlength="5000" required placeholder="输入测试消息，按 Enter 发送；Shift + Enter 换行"></textarea><button class="button button-primary" type="submit"><i data-lucide="send" aria-hidden="true"></i>发送</button></div></form><span class="chat-stream-status" id="modelChatStatus">待发送</span></div>`,
      onSubmit: async (form) => {
        const messageField = $('[name="message"]', form);
        const message = messageField.value.trim();
        if (!message) return;
        const settings = new FormData(form);
        const streamBody = {
          message,
          stream: true,
          systemPrompt: String(settings.get('systemPrompt') || ''),
          temperature: Number(settings.get('temperature')),
          topP: Number(settings.get('topP')),
          maxTokens: Number(settings.get('maxTokens'))
        };
        appendChat('user', message);
        messageField.value = '';
        const submit = $('[type="submit"]', form);
        submit.disabled = true;
        $('#modelChatStatus').textContent = '正在建立流式连接…';
        let reply = '';
        const replyNode = appendChat('assistant', '');
        try {
          await streamRequest([
            endpoint(`/api/admin/advanced/models/${id}/chat`, { body: streamBody }),
            endpoint('/api/admin/advanced/models/chat', { body: { ...streamBody, modelId: Number(id), model_id: Number(id) } }),
            endpoint('/admin/api/model/chat', { body: { ...streamBody, model_id: Number(id) } })
          ], (event) => {
            const type = event.type || event.event || 'content';
            if (type === 'content' || type === 'token' || type === 'message' || type === 'delta' || type === 'card') {
              const chunk = event.content ?? event.delta ?? event.text ?? '';
              reply += typeof chunk === 'string' ? chunk : JSON.stringify(chunk, null, 2);
              replyNode.textContent = reply;
              replyNode.scrollIntoView({ block: 'end' });
              $('#modelChatStatus').textContent = '正在接收模型输出…';
            }
            if (type === 'thinking') $('#modelChatStatus').textContent = event.content || '模型正在思考…';
            if (type === 'error') {
              replyNode.classList.add('error');
              replyNode.textContent = event.content || event.message || '模型调用失败';
              $('#modelChatStatus').textContent = '调用失败';
            }
            if (type === 'done') $('#modelChatStatus').textContent = '本轮对话完成';
          });
          if (!reply && !replyNode.textContent) replyNode.textContent = '模型已完成响应。';
        } catch (error) {
          replyNode.classList.add('error');
          replyNode.textContent = error.message;
          $('#modelChatStatus').textContent = '流式连接失败';
        } finally { submit.disabled = false; }
      }
    });
    const input = $('#modelChatForm textarea');
    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('#modelChatForm').requestSubmit(); }
    });
  }

  function appendChat(role, content) {
    const node = document.createElement('div');
    node.className = `chat-message ${role}`;
    node.textContent = content;
    $('#modelTranscript').append(node);
    node.scrollIntoView({ block: 'end' });
    return node;
  }

  async function deleteModel(id) {
    const model = await modelDetail(id);
    if (!await confirmDialog('删除模型引擎', `确认删除「${model.name}」？已有关联员工时，服务端可能会阻止该操作。`, true)) return;
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/models/${id}`, { method: 'DELETE' }),
      endpoint(`/api/admin/models/${id}`, { method: 'DELETE' }),
      endpoint('/admin/api/model', { method: 'POST', body: { action: 'delete', id: Number(id) } })
    ]);
    toast(responseMessage(result.payload, '模型已删除'));
    invalidateModelOptions();
    await loadModels();
  }

  async function loadEmployees() {
    const target = $('#employeesList');
    target.innerHTML = loadingState('正在读取数字员工…');
    refreshIcons();
    try {
      await loadAllModelOptions().catch(() => []);
      const query = queryString({ keyword: state.employees.query, search: state.employees.query, employee_type: state.employees.type, type: state.employees.type, page: state.employees.page, pageSize: state.employees.pageSize, limit: state.employees.pageSize });
      const result = await apiRequest(employeeUrls('', query));
      const items = itemList(result.payload, ['employees']).map(normalEmployee);
      state.employees.items = items;
      state.employees.total = totalFrom(result.payload, items.length);
      state.employees.loaded = true;
      renderEmployees();
      updateNavCount('navEmployeesCount', state.employees.total);
      setLastSync();
    } catch (error) {
      target.innerHTML = errorState(error, 'employees-reload');
      refreshIcons();
    }
  }

  function renderEmployees() {
    const items = state.employees.items;
    const active = items.filter((item) => item.status === 'active').length;
    const llm = items.filter((item) => item.type === 'llm').length;
    const api = items.filter((item) => item.type === 'api').length;
    $('#employeeMetrics').innerHTML = metricCards([
      ['员工总数', state.employees.total, '符合当前筛选', 'blue'],
      ['运行中', active, '当前可调度', 'green'],
      ['LLM 员工', llm, '由模型驱动', 'violet'],
      ['API 员工', api, '外部服务编排', 'orange']
    ]);
    const totalPages = Math.max(1, Math.ceil(state.employees.total / state.employees.pageSize));
    $('#employeeResultNote').textContent = `共 ${state.employees.total} 位员工 · 第 ${state.employees.page}/${totalPages} 页`;
    const target = $('#employeesList');
    if (!items.length) {
      target.innerHTML = emptyState('暂未创建数字员工', 'users-round');
      renderEmployeePagination();
      refreshIcons();
      return;
    }
    target.innerHTML = items.map((item) => `
      <article class="employee-card${item.status !== 'active' ? ' is-disabled' : ''}">
        <div class="entity-card-head"><span class="entity-icon"><i data-lucide="${escapeHtml(employeeIcon(item.icon))}" aria-hidden="true"></i></span><div class="entity-card-name"><h3>${escapeHtml(item.name)}</h3><p>${item.type === 'api' ? '外部 API 型员工' : `LLM 型 · ${escapeHtml(item.modelName || '自动选择模型')}`}</p></div><button class="card-menu-button" type="button" data-action="employee-edit" data-id="${escapeHtml(item.id)}" aria-label="编辑 ${escapeHtml(item.name)}"><i data-lucide="settings-2" aria-hidden="true"></i></button></div>
        <div class="entity-tags"><span class="tag ${item.type === 'api' ? 'is-orange' : 'is-violet'}">${item.type === 'api' ? 'API 员工' : 'LLM 员工'}</span><span class="status-pill ${statusClass(item.status)}">${escapeHtml(statusLabel(item.status))}</span></div>
        <p class="entity-description">${escapeHtml(item.description || item.systemPrompt || item.apiUrl || '尚未填写岗位说明')}</p>
        <div class="employee-details"><div><b>${escapeHtml(item.type === 'api' ? item.apiMethod : text(item.modelName, '默认'))}</b><span>${item.type === 'api' ? '请求方式' : '绑定模型'}</span></div><div><b>${item.systemPrompt ? '已配置' : '未配置'}</b><span>提示词</span></div><div><b>${escapeHtml(elapsedText(item.updatedAt))}</b><span>最近更新</span></div></div>
        <div class="card-action-row"><button class="button button-secondary button-small" type="button" data-action="employee-test" data-id="${escapeHtml(item.id)}"><i data-lucide="flask-conical" aria-hidden="true"></i>测试</button><button class="button button-secondary button-small" type="button" data-action="employee-edit" data-id="${escapeHtml(item.id)}"><i data-lucide="pencil" aria-hidden="true"></i>编辑</button><button class="button button-ghost" type="button" data-action="employee-toggle" data-id="${escapeHtml(item.id)}" title="${item.status === 'active' ? '停用' : '启用'}"><i data-lucide="${item.status === 'active' ? 'pause-circle' : 'play-circle'}" aria-hidden="true"></i></button><button class="button button-ghost" type="button" data-action="employee-delete" data-id="${escapeHtml(item.id)}" title="删除"><i data-lucide="trash-2" aria-hidden="true"></i></button></div>
      </article>`).join('');
    renderEmployeePagination();
    refreshIcons();
  }

  function renderEmployeePagination() {
    const target = $('#employeePagination');
    const totalPages = Math.max(1, Math.ceil(state.employees.total / state.employees.pageSize));
    if (totalPages <= 1) { target.innerHTML = ''; return; }
    const page = state.employees.page;
    const positions = new Set([1, totalPages, page - 1, page, page + 1].filter((item) => item >= 1 && item <= totalPages));
    let previous = 0;
    const buttons = [...positions].sort((a, b) => a - b).map((index) => {
      const spacer = index - previous > 1 ? '<span class="result-note">…</span>' : '';
      previous = index;
      return `${spacer}<button type="button" class="${index === page ? 'is-current' : ''}" data-employee-page="${index}">${index}</button>`;
    }).join('');
    target.innerHTML = `<button type="button" data-employee-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>上一页</button>${buttons}<button type="button" data-employee-page="${page + 1}" ${page === totalPages ? 'disabled' : ''}>下一页</button>`;
  }

  function employeeIcon(icon) {
    const normalized = String(icon || '').replace(/^layui-icon-/, '').replace(/_/g, '-');
    const iconMap = { group: 'users-round', fire: 'bot', survey: 'scan-search', dialogue: 'messages-square', weather: 'cloud-sun', database: 'database' };
    return iconMap[normalized] || (/^[a-z0-9-]+$/.test(normalized) ? normalized : 'bot');
  }

  async function employeeDetail(id) {
    const existing = state.employees.items.find((item) => String(item.id) === String(id));
    if (existing) return existing;
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/employees/${id}`), endpoint(`/api/admin/employees/${id}`), endpoint(`/admin/api/employees?id=${encodeURIComponent(id)}`)
    ]);
    return normalEmployee(objectValue(result.payload, ['employee', 'item', 'data']) || result.payload);
  }

  async function showEmployeeForm(id = null) {
    const availableModels = await loadAllModelOptions().catch(() => []);
    const item = id ? await employeeDetail(id) : { name: '', description: '', type: 'llm', icon: 'bot', modelId: '', systemPrompt: '', apiUrl: '', apiMethod: 'GET', apiHeaders: '{}', apiParams: '{}', responseTemplate: '{}', status: 'active' };
    const modelOptions = ['<option value="">使用系统默认模型</option>', ...availableModels.map((model) => `<option value="${escapeHtml(model.id)}" ${String(item.modelId) === String(model.id) ? 'selected' : ''} ${model.status !== 'active' && String(item.modelId) !== String(model.id) ? 'disabled' : ''}>${escapeHtml(model.name)} · ${escapeHtml(model.modelName)}${model.status !== 'active' ? '（已停用）' : ''}</option>`)].join('');
    openDialog({
      kicker: id ? 'DIGITAL EMPLOYEE' : 'NEW DIGITAL EMPLOYEE', title: id ? `编辑员工 · ${item.name}` : '新建数字员工', description: 'LLM 员工使用模型与提示词，API 员工会按配置调用外部服务。',
      content: `<form class="dialog-form" id="employeeForm">
        <label>员工名称<input name="name" required maxlength="100" value="${escapeHtml(item.name)}" placeholder="例如：数据采集专员"></label>
        <label>员工类型<select name="type" id="employeeType"><option value="llm" ${selectIf(item.type, 'llm')}>LLM 型员工</option><option value="api" ${selectIf(item.type, 'api')}>API 型员工</option></select></label>
        <label>图标标识<input name="icon" maxlength="80" value="${escapeHtml(item.icon)}" placeholder="bot / cloud-sun"></label>
        <label>状态<select name="status"><option value="active" ${selectIf(item.status, 'active')}>启用</option><option value="disabled" ${selectIf(item.status, 'disabled')}>停用</option></select></label>
        <label class="full-width">职责说明<textarea name="description" maxlength="2000" placeholder="简述员工职责与服务边界">${escapeHtml(item.description)}</textarea></label>
        <div class="employee-llm-fields full-width"><div class="dialog-form"><label class="full-width">绑定模型<select name="modelId">${modelOptions}</select></label><label class="full-width">系统提示词<textarea name="systemPrompt" maxlength="8000" placeholder="定义角色、任务和输出格式">${escapeHtml(item.systemPrompt)}</textarea></label><label class="full-width">能力文档（Markdown）<input id="employeeMdFiles" type="file" accept=".md,text/markdown" multiple><small>可上传 role、constraint、template 等 .md 文件，单次最多 10 个。</small></label></div></div>
        <div class="employee-api-fields full-width" ${item.type === 'api' ? '' : 'hidden'}><div class="dialog-form"><label class="full-width">API URL<input name="apiUrl" maxlength="1000" value="${escapeHtml(item.apiUrl)}" placeholder="https://api.example.com/query"></label><label>请求方式<select name="apiMethod"><option value="GET" ${selectIf(item.apiMethod, 'GET')}>GET</option><option value="POST" ${selectIf(item.apiMethod, 'POST')}>POST</option></select></label><label>请求头（JSON）<input name="apiHeaders" maxlength="5000" value="${escapeHtml(item.apiHeaders)}" placeholder='{"Authorization":"Bearer ..."}'></label><label class="full-width">参数模板（JSON）<textarea name="apiParams" maxlength="8000" placeholder='{"query":"{{message}}"}'>${escapeHtml(item.apiParams)}</textarea></label><label class="full-width">响应映射（JSON）<textarea name="responseTemplate" maxlength="8000" placeholder='{"text":"$.data.answer"}'>${escapeHtml(item.responseTemplate)}</textarea></label></div></div>
        <div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">取消</button><button class="button button-primary" type="submit"><i data-lucide="save" aria-hidden="true"></i>保存员工</button></div>
      </form>`,
      onSubmit: async (form) => {
        const markdownFiles = [...($('#employeeMdFiles')?.files || [])];
        const values = formValues(form);
        const uploadedPrompt = values.type === 'llm' && markdownFiles.length ? await markdownPrompt(markdownFiles) : '';
        const mergedPrompt = [values.systemPrompt.trim(), uploadedPrompt].filter(Boolean).join('\n\n').slice(0, 12000);
        const payload = {
          name: values.name.trim(), description: values.description.trim(), employeeType: values.type, employee_type: values.type, type: values.type, icon: values.icon.trim(),
          modelId: values.modelId ? Number(values.modelId) : null, model_id: values.modelId ? Number(values.modelId) : null, systemPrompt: mergedPrompt, system_prompt: mergedPrompt,
          apiUrl: values.apiUrl.trim(), api_url: values.apiUrl.trim(), apiMethod: values.apiMethod, api_method: values.apiMethod, apiHeaders: values.apiHeaders.trim(), api_headers: values.apiHeaders.trim(), apiParams: values.apiParams.trim(), api_params: values.apiParams.trim(), responseTemplate: values.responseTemplate.trim(), response_template: values.responseTemplate.trim(), status: values.status
        };
        if (!payload.name) throw new RequestError('请输入员工名称');
        if (payload.type === 'api' && !payload.apiUrl) throw new RequestError('API 型员工需要填写 API URL');
        const legacy = { action: id ? 'update' : 'create', id: id ? Number(id) : undefined, ...payload };
        const candidates = id ? [endpoint(`/api/admin/advanced/employees/${id}`, { method: 'PATCH', body: payload }), endpoint(`/api/admin/employees/${id}`, { method: 'PATCH', body: payload }), endpoint('/admin/api/employees', { method: 'POST', body: legacy })] : [endpoint('/api/admin/advanced/employees', { method: 'POST', body: payload }), endpoint('/api/admin/employees', { method: 'POST', body: payload }), endpoint('/admin/api/employees', { method: 'POST', body: legacy })];
        const result = await apiRequest(candidates);
        let successMessage = responseMessage(result.payload, id ? '员工已更新' : '员工已创建');
        if (markdownFiles.length) {
          const uploadCandidates = [
            '/api/admin/advanced/employees/upload-md',
            '/api/admin/employees/upload-md',
            '/admin/api/employees/upload-md'
          ].map((url) => {
            const body = new FormData();
            body.append('employee_name', payload.name);
            markdownFiles.slice(0, 10).forEach((file) => body.append('md_files', file, file.name));
            return endpoint(url, { method: 'POST', body });
          });
          const upload = await apiRequest(uploadCandidates);
          successMessage += `；${responseMessage(upload.payload, '能力文档已上传')}`;
        }
        toast(successMessage);
        closeDialog();
        await loadEmployees();
      }
    });
    $('#employeeType')?.addEventListener('change', (event) => {
      const api = event.target.value === 'api';
      $('.employee-api-fields')?.toggleAttribute('hidden', !api);
      $('.employee-llm-fields')?.toggleAttribute('hidden', api);
    });
  }

  async function testEmployee(id) {
    const employee = await employeeDetail(id);
    openDialog({
      kicker: 'EMPLOYEE TEST', title: `测试员工 · ${employee.name}`, description: `将以 ${employee.type === 'api' ? 'API 调用' : '模型推理'}方式执行一次测试。`,
      content: `<form class="dialog-form" id="employeeTestForm">${employee.type === 'api' ? `<label class="full-width">API URL<input value="${escapeHtml(employee.apiUrl)}" readonly aria-readonly="true"></label>` : ''}<label class="full-width">测试输入<textarea name="message" maxlength="2000">请说明你能完成哪些工作。</textarea></label><div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">取消</button><button class="button button-primary" type="submit"><i data-lucide="flask-conical" aria-hidden="true"></i>运行测试</button></div></form>`,
      onSubmit: async (form) => {
        const message = String(new FormData(form).get('message') || '').trim();
        const result = await apiRequest([
          endpoint(`/api/admin/advanced/employees/${id}/test`, { method: 'POST', body: { message, params: { message } } }),
          endpoint(`/api/admin/employees/${id}/test`, { method: 'POST', body: { message, params: { message } } }),
          endpoint('/admin/api/employees', { method: 'POST', body: { action: 'test', id: Number(id), message, params: { message } } })
        ]);
        const data = objectValue(result.payload, ['data', 'result', 'test']) || result.payload;
        const requestData = data.request || data.input || { message };
        const responseData = data.response || data.output || data;
        const formatted = responseData.rawText || responseData.raw_text || responseData.rawBody || responseData.raw_body || responseData.text || responseData.content || data.content || data.message || responseMessage(result.payload, '测试完成');
        const mock = Boolean(responseData.mock ?? data.mock);
        $('#dialogContent').innerHTML = `<div class="deep-detail-layout"><div class="inline-actions"><span class="status-pill is-active">测试完成</span>${mock ? '<span class="test-warning">⚠ 当前为本地模拟响应</span>' : '<span class="result-note">真实服务响应</span>'}</div><div class="test-result-grid"><section class="test-zone"><p class="section-kicker">REQUEST</p><h3>请求区</h3><pre class="result-json">${escapeHtml(JSON.stringify(requestData, null, 2))}</pre></section><section class="test-zone"><p class="section-kicker">RAW JSON</p><h3>原始 JSON</h3><pre class="result-json">${escapeHtml(JSON.stringify(responseData, null, 2))}</pre></section><section class="test-zone"><p class="section-kicker">FORMATTED RESULT</p><h3>格式化结果</h3><div class="formatted-test-result">${escapeHtml(typeof formatted === 'string' ? formatted : JSON.stringify(formatted, null, 2))}</div></section></div><div class="dialog-footer"><button class="button button-primary" type="button" data-action="dialog-close">完成</button></div></div>`;
        refreshIcons();
      }
    });
  }

  async function deleteEmployee(id) {
    const employee = await employeeDetail(id);
    if (!await confirmDialog('删除数字员工', `确认删除「${employee.name}」？此操作不会影响已完成的采集结果。`, true)) return;
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/employees/${id}`, { method: 'DELETE' }), endpoint(`/api/admin/employees/${id}`, { method: 'DELETE' }), endpoint('/admin/api/employees', { method: 'POST', body: { action: 'delete', id: Number(id) } })
    ]);
    toast(responseMessage(result.payload, '员工已删除'));
    await loadEmployees();
  }

  async function toggleEmployee(id) {
    const employee = state.employees.items.find((item) => String(item.id) === String(id));
    if (!employee) return;
    const status = employee.status === 'active' ? 'disabled' : 'active';
    const result = await apiRequest([
      endpoint('/api/admin/advanced/employees', { method: 'POST', body: { action: 'toggle', id: Number(id), status } }),
      endpoint('/admin/api/employees', { method: 'POST', body: { action: 'toggle', id: Number(id), status } })
    ]);
    toast(responseMessage(result.payload, status === 'active' ? '员工已启用' : '员工已停用'));
    await loadEmployees();
  }

  function selectIf(actual, expected) { return String(actual) === String(expected) ? 'selected' : ''; }

  function formValues(form) {
    const data = Object.fromEntries(new FormData(form).entries());
    $$('input[type="checkbox"]', form).forEach((input) => { data[input.name] = input.checked; });
    return data;
  }

  async function loadSources() {
    const target = $('#sourcesList');
    target.innerHTML = loadingState('正在读取瞭望源…');
    refreshIcons();
    try {
      const query = queryString({ keyword: state.outlook.sourceQuery, search: state.outlook.sourceQuery, page: state.outlook.sourcePage, pageSize: state.outlook.sourcePageSize, limit: state.outlook.sourcePageSize });
      const result = await apiRequest(sourceUrls('', query));
      const items = itemList(result.payload, ['sources']).map(normalSource);
      state.outlook.sources = items;
      state.outlook.sourceTotal = totalFrom(result.payload, items.length);
      items.filter((item) => item.status !== 'active').forEach((item) => state.outlook.selectedSources.delete(String(item.id)));
      if (!state.outlook.selectedSources.size && state.outlook.sourcePage === 1 && !state.outlook.sourceQuery) {
        items.filter((item) => item.status === 'active').forEach((item) => state.outlook.selectedSources.add(String(item.id)));
      }
      renderSources();
      updateNavCount('navSourcesCount', state.outlook.sourceTotal);
      setLastSync();
    } catch (error) {
      target.innerHTML = errorState(error, 'outlook-reload');
      refreshIcons();
    }
  }

  function renderSources() {
    const target = $('#sourcesList');
    const items = state.outlook.sources;
    const selected = state.outlook.selectedSources;
    $('#sourceSelectedCount').textContent = `${selected.size} 已选`;
    if (!items.length) {
      target.innerHTML = emptyState('暂未配置瞭望数据源', 'radio-tower');
      renderSourcePagination();
      refreshIcons();
      return;
    }
    target.innerHTML = items.map((item) => `<div class="source-row${selected.has(String(item.id)) ? ' is-selected' : ''}"><input type="checkbox" data-source-select="${escapeHtml(item.id)}" ${selected.has(String(item.id)) ? 'checked' : ''} ${item.status !== 'active' ? 'disabled' : ''} aria-label="选择 ${escapeHtml(item.name)}"><div class="source-row-main"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.description || item.urlTemplate || '暂无描述')}</span></div><span class="status-pill ${statusClass(item.status)}">${escapeHtml(statusLabel(item.status))}</span><div class="source-row-actions"><button type="button" data-action="source-toggle" data-id="${escapeHtml(item.id)}" title="${item.status === 'active' ? '停用' : '启用'}"><i data-lucide="${item.status === 'active' ? 'pause-circle' : 'play-circle'}" aria-hidden="true"></i></button><button type="button" data-action="source-edit" data-id="${escapeHtml(item.id)}" title="编辑"><i data-lucide="pencil" aria-hidden="true"></i></button><button type="button" data-action="source-delete" data-id="${escapeHtml(item.id)}" title="删除"><i data-lucide="trash-2" aria-hidden="true"></i></button></div></div>`).join('');
    renderSourcePagination();
    refreshIcons();
  }

  function renderSourcePagination() {
    const target = $('#sourcePagination');
    const totalPages = Math.max(1, Math.ceil(state.outlook.sourceTotal / state.outlook.sourcePageSize));
    if (totalPages <= 1) { target.innerHTML = ''; return; }
    const page = state.outlook.sourcePage;
    target.innerHTML = `<button type="button" data-source-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>上一页</button><span class="result-note">第 ${page} / ${totalPages} 页</span><button type="button" data-source-page="${page + 1}" ${page === totalPages ? 'disabled' : ''}>下一页</button>`;
  }

  async function sourceDetail(id) {
    const existing = state.outlook.sources.find((item) => String(item.id) === String(id));
    if (existing) return existing;
    const result = await apiRequest([endpoint(`/api/admin/advanced/outlook/sources/${id}`), endpoint(`/api/admin/advanced/outlook-sources/${id}`), endpoint(`/admin/api/outlook/sources?id=${encodeURIComponent(id)}`)]);
    return normalSource(objectValue(result.payload, ['source', 'item', 'data']) || result.payload);
  }

  async function showSourceForm(id = null) {
    const item = id ? await sourceDetail(id) : { name: '', description: '', urlTemplate: '', method: 'GET', headers: '{}', status: 'active' };
    openDialog({
      kicker: id ? 'OUTLOOK SOURCE' : 'NEW OUTLOOK SOURCE', title: id ? `编辑瞭望源 · ${item.name}` : '新增瞭望数据源', description: 'URL 模板中可使用 {keyword} 作为关键词占位符。',
      content: `<form class="dialog-form" id="sourceForm"><label>来源名称<input name="name" required maxlength="100" value="${escapeHtml(item.name)}" placeholder="例如：Google News"></label><label>请求方式<select name="method"><option value="GET" ${selectIf(item.method, 'GET')}>GET</option><option value="POST" ${selectIf(item.method, 'POST')}>POST</option></select></label><label class="full-width">来源说明<textarea name="description" maxlength="2000" placeholder="描述该来源可检索的内容">${escapeHtml(item.description)}</textarea></label><label class="full-width">URL 模板<input name="urlTemplate" required maxlength="1000" value="${escapeHtml(item.urlTemplate)}" placeholder="https://news.example.com/search?q={keyword}"></label><label>请求头（JSON）<textarea name="headers" maxlength="5000" placeholder='{"User-Agent":"..."}'>${escapeHtml(typeof item.headers === 'string' ? item.headers : JSON.stringify(item.headers || {}))}</textarea></label><label>状态<select name="status"><option value="active" ${selectIf(item.status, 'active')}>启用</option><option value="disabled" ${selectIf(item.status, 'disabled')}>停用</option></select></label><div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">取消</button><button class="button button-primary" type="submit"><i data-lucide="save" aria-hidden="true"></i>保存来源</button></div></form>`,
      onSubmit: async (form) => {
        const values = formValues(form);
        const payload = { name: values.name.trim(), description: values.description.trim(), urlTemplate: values.urlTemplate.trim(), url_template: values.urlTemplate.trim(), method: values.method, headers: values.headers.trim() || '{}', status: values.status };
        if (!payload.name || !payload.urlTemplate) throw new RequestError('请填写来源名称和 URL 模板');
        const legacy = { action: id ? 'update' : 'create', id: id ? Number(id) : undefined, ...payload };
        const candidates = id ? [endpoint(`/api/admin/advanced/outlook/sources/${id}`, { method: 'PATCH', body: payload }), endpoint(`/api/admin/advanced/outlook-sources/${id}`, { method: 'PATCH', body: payload }), endpoint('/admin/api/outlook/sources', { method: 'POST', body: legacy })] : [endpoint('/api/admin/advanced/outlook/sources', { method: 'POST', body: payload }), endpoint('/api/admin/advanced/outlook-sources', { method: 'POST', body: payload }), endpoint('/admin/api/outlook/sources', { method: 'POST', body: legacy })];
        const result = await apiRequest(candidates);
        toast(responseMessage(result.payload, id ? '来源已更新' : '来源已新增'));
        closeDialog();
        await loadSources();
      }
    });
  }

  async function deleteSource(id) {
    const source = await sourceDetail(id);
    if (!await confirmDialog('删除瞭望源', `确认删除「${source.name}」？该来源将不能再用于采集。`, true)) return;
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/outlook/sources/${id}`, { method: 'DELETE' }), endpoint(`/api/admin/advanced/outlook-sources/${id}`, { method: 'DELETE' }), endpoint('/admin/api/outlook/sources', { method: 'POST', body: { action: 'delete', id: Number(id) } })
    ]);
    state.outlook.selectedSources.delete(String(id));
    toast(responseMessage(result.payload, '瞭望源已删除'));
    await loadSources();
  }

  async function toggleSource(id) {
    const source = state.outlook.sources.find((item) => String(item.id) === String(id)) || await sourceDetail(id);
    const status = source.status === 'active' ? 'disabled' : 'active';
    const result = await apiRequest([
      endpoint('/api/admin/advanced/outlook/sources', { method: 'POST', body: { action: 'toggle', id: Number(id), status } }),
      endpoint('/admin/api/outlook/sources', { method: 'POST', body: { action: 'toggle', id: Number(id), status } })
    ]);
    if (status !== 'active') state.outlook.selectedSources.delete(String(id));
    toast(responseMessage(result.payload, status === 'active' ? '瞭望源已启用' : '瞭望源已停用'));
    await loadSources();
  }

  async function collectOutlook(form) {
    const values = formValues(form);
    const keyword = values.keyword.trim();
    const sourceIds = [...state.outlook.selectedSources].map(Number).filter(Number.isFinite);
    if (!keyword) throw new RequestError('请输入采集主题或关键词');
    if (!sourceIds.length) throw new RequestError('请至少选择一个启用的数据源');
    const submit = $('[type="submit"]', form);
    submit.disabled = true;
    $('#outlookResults').innerHTML = loadingState('正在连接瞭望源并采集结果…');
    refreshIcons();
    try {
      const payload = { keyword, sourceIds, source_ids: sourceIds, page: number(values.page, 1), limit: number(values.limit, 20) };
      const result = await apiRequest([
        endpoint('/api/admin/advanced/outlook/collect', { method: 'POST', body: payload }),
        endpoint('/api/admin/advanced/outlook/search', { method: 'POST', body: payload }),
        endpoint('/admin/api/outlook-collect', { method: 'POST', body: { action: 'collect', ...payload } })
      ]);
      const items = itemList(result.payload, ['items', 'results', 'data']).map((item, index) => ({
        ...item, id: item.id ?? item.key ?? `${Date.now()}-${index}`, title: item.title || item.name || item.headline || '未命名条目', source: item.source_name || item.source || item.sourceName || '', brief: item.brief || item.summary || item.description || '', time: item.time || item.published_at || item.created_at || '', url: item.url || item.link || ''
      }));
      state.outlook.results = items;
      state.outlook.selectedResults = new Set(items.map((item) => String(item.id)));
      state.outlook.keyword = keyword;
      state.outlook.resultPage = 1;
      renderOutlookResults();
      toast(responseMessage(result.payload, `已获取 ${items.length} 条采集结果`));
    } finally { submit.disabled = false; }
  }

  function renderOutlookResults() {
    const items = state.outlook.results;
    const selected = state.outlook.selectedResults;
    const target = $('#outlookResults');
    $('#outlookResultsSelected').textContent = `${selected.size} 已选`;
    $('#saveOutlookResults').disabled = selected.size === 0;
    const selectAll = $('#outlookSelectAll');
    const pageSize = state.outlook.resultPageSize;
    const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
    state.outlook.resultPage = Math.min(Math.max(1, state.outlook.resultPage), totalPages);
    const pageItems = items.slice((state.outlook.resultPage - 1) * pageSize, state.outlook.resultPage * pageSize);
    if (selectAll) {
      selectAll.checked = items.length > 0 && items.every((item) => selected.has(String(item.id)));
      selectAll.indeterminate = !selectAll.checked && items.some((item) => selected.has(String(item.id)));
    }
    $('#outlookResultStatus').textContent = items.length ? `本轮「${state.outlook.keyword}」共返回 ${items.length} 条，可勾选后入仓。` : '选择来源并发起采集后，结果会在这里出现。';
    if (!items.length) { target.innerHTML = emptyState('暂无采集结果', 'search'); $('#outlookPagination').innerHTML = ''; refreshIcons(); return; }
    target.innerHTML = pageItems.map((item) => `<article class="collection-result"><input type="checkbox" data-outlook-result-select="${escapeHtml(item.id)}" ${selected.has(String(item.id)) ? 'checked' : ''} aria-label="选择 ${escapeHtml(item.title)}"><div><h4 title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h4><p>${escapeHtml(item.brief || '未提供摘要')}</p></div><div class="collection-result-meta"><span>${escapeHtml(item.source || '未知来源')}</span><span>${escapeHtml(dateText(item.time))}</span>${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener">打开原文</a>` : ''}</div></article>`).join('');
    $('#outlookPagination').innerHTML = totalPages > 1 ? `<button type="button" data-outlook-page="${state.outlook.resultPage - 1}" ${state.outlook.resultPage === 1 ? 'disabled' : ''}>上一页</button><span class="result-note">第 ${state.outlook.resultPage} / ${totalPages} 页</span><button type="button" data-outlook-page="${state.outlook.resultPage + 1}" ${state.outlook.resultPage === totalPages ? 'disabled' : ''}>下一页</button>` : '';
    refreshIcons();
  }

  async function saveOutlookResults() {
    const selected = state.outlook.results.filter((item) => state.outlook.selectedResults.has(String(item.id)));
    if (!selected.length) return;
    const button = $('#saveOutlookResults');
    button.disabled = true;
    try {
      const payload = { keyword: state.outlook.keyword, items: selected, results: selected, ids: selected.map((item) => item.id) };
      const result = await apiRequest([
        endpoint('/api/admin/advanced/outlook/save', { method: 'POST', body: payload }),
        endpoint('/api/admin/advanced/outlook/collect/save', { method: 'POST', body: payload }),
        endpoint('/admin/api/outlook-collect', { method: 'POST', body: { action: 'save', ...payload } })
      ]);
      toast(responseMessage(result.payload, `已保存 ${selected.length} 条数据到仓库`));
      state.outlook.results = state.outlook.results.filter((item) => !state.outlook.selectedResults.has(String(item.id)));
      state.outlook.selectedResults.clear();
      renderOutlookResults();
    } finally { button.disabled = false; }
  }

  async function loadWarehouse() {
    const target = $('#warehouseList');
    target.innerHTML = `<tr><td colspan="7">${loadingState('正在读取仓库条目…')}</td></tr>`;
    refreshIcons();
    try {
      const query = queryString({ keyword: state.warehouse.keyword, search: state.warehouse.keyword, page: state.warehouse.page, pageSize: state.warehouse.pageSize, limit: state.warehouse.pageSize });
      const result = await apiRequest(warehouseUrls('', query));
      const items = itemList(result.payload, ['items', 'data', 'warehouse']).map(normalWarehouse);
      state.warehouse.items = items;
      state.warehouse.total = totalFrom(result.payload, items.length);
      state.warehouse.loaded = true;
      renderWarehouse();
      updateNavCount('navWarehouseCount', state.warehouse.total);
      setLastSync();
    } catch (error) {
      target.innerHTML = `<tr><td colspan="7">${errorState(error, 'warehouse-reload')}</td></tr>`;
      refreshIcons();
    }
  }

  function renderWarehouse() {
    const items = state.warehouse.items;
    const target = $('#warehouseList');
    const selected = state.warehouse.selected;
    const complete = items.filter((item) => item.deepCollected).length;
    $('#warehouseMetrics').innerHTML = metricCards([
      ['仓库条目', state.warehouse.total || items.length, '已入库数据', 'blue'],
      ['本页条目', items.length, `第 ${state.warehouse.page} 页`, 'violet'],
      ['已深度采集', complete, '当前页统计', 'green'],
      ['已选择', selected.size, '可批量处理', 'orange']
    ]);
    updateWarehouseSelection();
    if (!items.length) {
      target.innerHTML = `<tr><td colspan="7">${emptyState('暂无匹配的数据仓库条目', 'database')}</td></tr>`;
      $('#warehousePagination').innerHTML = '';
      refreshIcons();
      return;
    }
    target.innerHTML = items.map((item) => `<tr><td><input type="checkbox" data-warehouse-select="${escapeHtml(item.id)}" ${selected.has(String(item.id)) ? 'checked' : ''} aria-label="选择 ${escapeHtml(item.title)}"></td><td class="item-title-cell"><strong title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</strong><span>${escapeHtml(item.brief || '无摘要')}</span></td><td class="item-source-cell"><b>${escapeHtml(item.source || '未知来源')}</b><span>${escapeHtml(item.keyword || '未标记关键词')}</span></td><td>${escapeHtml(dateText(item.time))}</td><td>${escapeHtml(dateText(item.createdAt))}</td><td><span class="status-pill ${statusClass(item.deepStatus)}">${escapeHtml(item.deepCollected ? '已完成' : statusLabel(item.deepStatus))}</span></td><td><div class="table-actions"><button class="button button-ghost" type="button" data-action="warehouse-detail" data-id="${escapeHtml(item.id)}">详情</button>${item.deepCollected ? `<button class="button button-secondary" type="button" data-action="warehouse-deep-view" data-id="${escapeHtml(item.id)}">查看采集</button><button class="button button-secondary" type="button" data-action="warehouse-deep" data-id="${escapeHtml(item.id)}">更新采集</button>` : `<button class="button button-secondary" type="button" data-action="warehouse-deep" data-id="${escapeHtml(item.id)}">深度采集</button>`}<button class="button button-ghost" type="button" data-action="warehouse-delete" data-id="${escapeHtml(item.id)}" title="删除"><i data-lucide="trash-2" aria-hidden="true"></i></button></div></td></tr>`).join('');
    renderPagination();
    refreshIcons();
  }

  function updateWarehouseSelection() {
    const selected = state.warehouse.selected;
    $('#warehouseSelectionCopy').textContent = selected.size ? `已选择 ${selected.size} 项，可批量发起深度采集` : '尚未选择条目';
    $('#warehouseBatchDeep').disabled = selected.size === 0;
    const currentItems = state.warehouse.items;
    $('#warehouseSelectToggle').checked = currentItems.length > 0 && currentItems.every((item) => selected.has(String(item.id)));
  }

  function renderPagination() {
    const target = $('#warehousePagination');
    const pageSize = state.warehouse.pageSize;
    const totalPages = Math.max(1, Math.ceil(state.warehouse.total / pageSize));
    if (totalPages <= 1) { target.innerHTML = ''; return; }
    const page = state.warehouse.page;
    const positions = new Set([1, totalPages, page - 1, page, page + 1].filter((item) => item >= 1 && item <= totalPages));
    const pages = [...positions].sort((a, b) => a - b);
    let previous = 0;
    const buttons = pages.map((index) => {
      const spacer = index - previous > 1 ? '<span class="result-note">…</span>' : '';
      previous = index;
      return `${spacer}<button type="button" class="${index === page ? 'is-current' : ''}" data-warehouse-page="${index}">${index}</button>`;
    }).join('');
    target.innerHTML = `<button type="button" data-warehouse-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>上一页</button>${buttons}<button type="button" data-warehouse-page="${page + 1}" ${page === totalPages ? 'disabled' : ''}>下一页</button>`;
  }

  async function getWarehouseRecord(id, force = false) {
    const cached = state.warehouse.items.find((item) => String(item.id) === String(id));
    if (cached && !force) return { item: cached, latestTask: null };
    const result = await apiRequest([endpoint(`/api/admin/advanced/warehouse/${id}`), endpoint(`/api/admin/warehouse/${id}`), endpoint('/admin/api/data/warehouse', { method: 'POST', body: { action: 'view', id: Number(id) } })]);
    return {
      item: normalWarehouse(objectValue(result.payload, ['item', 'data', 'warehouse']) || result.payload),
      latestTask: objectValue(result.payload, ['latestTask', 'latest_task'])
    };
  }

  async function warehouseDetail(id) {
    const { item } = await getWarehouseRecord(id, true);
    openDialog({ kicker: 'WAREHOUSE ITEM', title: item.title, description: '查看原始条目；可从此处启动、查看或重新执行深度采集。', content: `<div class="deep-detail-layout"><dl class="detail-grid"><dt>来源</dt><dd>${escapeHtml(item.source)}</dd><dt>关键词</dt><dd>${escapeHtml(item.keyword)}</dd><dt>采集时间</dt><dd>${escapeHtml(dateText(item.time))}</dd><dt>入库时间</dt><dd>${escapeHtml(dateText(item.createdAt))}</dd><dt>原文地址</dt><dd>${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.url)}</a>` : '—'}</dd><dt>摘要</dt><dd>${escapeHtml(item.brief)}</dd><dt>深度状态</dt><dd><span class="status-pill ${statusClass(item.deepStatus)}">${escapeHtml(item.deepCollected ? '已完成' : statusLabel(item.deepStatus))}</span></dd></dl><div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">关闭</button>${item.deepCollected ? `<button class="button button-secondary" type="button" data-action="warehouse-deep-view" data-id="${escapeHtml(item.id)}"><i data-lucide="file-search" aria-hidden="true"></i>查看采集</button>` : ''}<button class="button button-primary" type="button" data-action="warehouse-deep" data-id="${escapeHtml(item.id)}"><i data-lucide="scan-search" aria-hidden="true"></i>${item.deepCollected ? '更新采集' : '启动深度采集'}</button></div></div>` });
  }

  async function warehouseDeepDetail(id) {
    const record = await getWarehouseRecord(id, true);
    let latestTask = record.latestTask;
    if (!latestTask) {
      const result = await apiRequest([
        endpoint(`/api/admin/advanced/deep-collect?warehouseItemId=${encodeURIComponent(id)}&page=1&pageSize=1`),
        endpoint(`/api/admin/deep-collect?warehouseItemId=${encodeURIComponent(id)}&page=1&pageSize=1`)
      ]);
      latestTask = itemList(result.payload, ['tasks'])[0];
    }
    if (!latestTask?.id) throw new RequestError('暂未找到该条目的深度采集记录');
    return taskDetail(latestTask.id);
  }

  async function deleteWarehouse(id) {
    const item = state.warehouse.items.find((entry) => String(entry.id) === String(id)) || { title: `条目 #${id}` };
    if (!await confirmDialog('删除仓库条目', `确认删除「${item.title}」？这不会删除外部来源中的原文。`, true)) return;
    const result = await apiRequest([
      endpoint(`/api/admin/advanced/warehouse/${id}`, { method: 'DELETE' }), endpoint(`/api/admin/warehouse/${id}`, { method: 'DELETE' }), endpoint('/admin/api/data/warehouse', { method: 'POST', body: { action: 'delete', id: Number(id) } })
    ]);
    state.warehouse.selected.delete(String(id));
    toast(responseMessage(result.payload, '仓库条目已删除'));
    await loadWarehouse();
  }

  async function deepEmployees() {
    try {
      const result = await apiRequest([
        endpoint('/api/admin/advanced/deep-collect/employees'), endpoint('/api/admin/advanced/employees?status=active'), endpoint('/admin/api/deep-collect/employees')
      ]);
      const list = itemList(result.payload, ['employees', 'items', 'data']).map(normalEmployee);
      return list.length ? list : state.employees.items.filter((item) => item.status === 'active');
    } catch { return []; }
  }

  async function showDeepStart(ids, recollect = false) {
    const idList = [...new Set(ids.map(Number).filter(Number.isFinite))];
    if (!idList.length) { toast('请选择要深度采集的仓库条目', 'error'); return; }
    const [employees, records] = await Promise.all([
      deepEmployees(),
      Promise.all(idList.slice(0, 5).map((id) => getWarehouseRecord(id).then((record) => record.item).catch(() => ({ id, title: `条目 #${id}`, source: '—', keyword: '—' }))))
    ]);
    const options = ['<option value="">使用默认采集员工</option>', ...employees.map((employee) => `<option value="${escapeHtml(employee.id)}">${escapeHtml(employee.name)}（${employee.type.toUpperCase()}）</option>`)].join('');
    const itemSummary = `<div class="deep-target-summary full-width">${records.map((item) => `<article><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.source || '未知来源')} · ${escapeHtml(item.keyword || '未标记关键词')}</span></article>`).join('')}${idList.length > records.length ? `<p>另有 ${idList.length - records.length} 条已选择数据将一并处理。</p>` : ''}</div>`;
    openDialog({
      kicker: recollect ? 'RECOLLECT' : 'DEEP COLLECTION', title: idList.length > 1 ? `批量深度采集 · ${idList.length} 项` : (recollect ? '重新执行深度采集' : '启动深度采集'), description: '默认使用 SSE 实时展示 AI 输出；若服务端未提供流式接口，系统会自动改用任务轮询。',
      content: `<form class="dialog-form" id="deepStartForm">${itemSummary}<label class="full-width">调度员工<select name="employeeId">${options}</select></label><label class="checkbox-field full-width"><input type="checkbox" name="stream" checked>使用 SSE 实时流（推荐）</label><p class="form-help full-width">任务将从原文中提取主题、摘要、实体、关键观点、情感和标签。选择多项时将批量进入任务队列。</p><div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">取消</button><button class="button button-primary" type="submit"><i data-lucide="rocket" aria-hidden="true"></i>${recollect ? '开始重新采集' : '启动任务'}</button></div></form>`,
      onSubmit: async (form) => {
        const values = formValues(form);
        const employeeId = values.employeeId ? Number(values.employeeId) : null;
        closeDialog();
        if (values.stream && idList.length === 1) {
          await startDeepStream(idList[0], employeeId, recollect);
        } else {
          await startDeepTasks(idList, employeeId, recollect);
        }
      }
    });
  }

  async function startDeepTasks(ids, employeeId, recollect = false) {
    const action = ids.length > 1 ? 'batch' : (recollect ? 'recollect' : 'start');
    const body = { action, itemIds: ids, warehouseIds: ids, dwIds: ids, dw_ids: ids, dwId: ids[0], dw_id: ids[0], employeeId, employee_id: employeeId, recollect };
    const result = await apiRequest([
      endpoint('/api/admin/advanced/deep-collect', { method: 'POST', body }),
      endpoint('/api/admin/deep-collect', { method: 'POST', body }),
      endpoint('/admin/api/deep-collect', { method: 'POST', body })
    ]);
    const taskIds = [...new Set(
      asArray(objectValue(result.payload, ['taskIds', 'task_ids', 'ids'])).concat(
        itemList(result.payload, ['tasks']).map((task) => typeof task === 'object' ? (task.id ?? task.taskId ?? task.task_id) : task),
        [objectValue(result.payload, ['taskId', 'task_id'])]
      ).filter(Boolean).map(String)
    )];
    toast(responseMessage(result.payload, ids.length > 1 ? '批量采集任务已启动' : '深度采集任务已启动'));
    await loadDeepTasks();
    taskIds.forEach((taskId) => pollTask(taskId));
    if (state.activeTab !== 'deep') openTab('deep');
  }

  async function startDeepStream(id, employeeId, recollect = false) {
    openDialog({ wide: true, kicker: 'LIVE DEEP COLLECTION', title: 'AI 深度采集实时流', description: '正在接收采集步骤与 AI 生成内容；完成后自动刷新任务队列和仓库状态。', content: `<div class="deep-detail-layout"><span class="status-pill is-running" id="streamDeepStatus">正在连接…</span><div class="stream-log" id="deepStreamSteps">等待服务端输出…</div><div><p class="section-kicker">AI 实时生成</p><div class="stream-log" id="deepStreamTokens"></div></div><div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">关闭窗口</button></div></div>` });
    const steps = $('#deepStreamSteps');
    const tokens = $('#deepStreamTokens');
    let tokenText = '';
    const body = { dwId: id, dw_id: id, itemId: id, item_id: id, employeeId, employee_id: employeeId, recollect, action: recollect ? 'recollect' : 'start' };
    try {
      await streamRequest([
        endpoint('/api/admin/advanced/deep-collect/stream', { body }), endpoint('/api/admin/deep-collect/stream', { body }), endpoint('/admin/api/deep-collect/stream', { body })
      ], (event) => {
        const type = event.type || event.event || 'content';
        if (type === 'token' || type === 'content' || type === 'delta') {
          const content = event.content ?? event.delta ?? event.text ?? '';
          tokenText += typeof content === 'string' ? content : JSON.stringify(content);
          tokens.textContent = tokenText;
          tokens.scrollTop = tokens.scrollHeight;
        } else if (type === 'progress') {
          const task = normalTask(event.task || event.data || event);
          $('#streamDeepStatus').className = `status-pill ${statusClass(task.status)}`;
          $('#streamDeepStatus').textContent = `${statusLabel(task.status)} · ${task.progress}%`;
        } else if (type === 'step' || type === 'log') {
          const stepValue = event.step || event.data || event.content || event;
          const step = typeof stepValue === 'string' ? parseJson(stepValue, { content: stepValue }) : stepValue;
          const line = document.createElement('div');
          line.className = 'step-line';
          line.innerHTML = `<i data-lucide="scan-search" aria-hidden="true"></i><span>${escapeHtml(step.content || step.message || step.detail || '执行采集步骤')}</span><small>${escapeHtml(step.time || '')}</small>`;
          if (steps.textContent === '等待服务端输出…') steps.textContent = '';
          steps.append(line); refreshIcons();
        } else if (type === 'result') {
          const resultData = event.result || event.data || event.content || {};
          tokenText = typeof resultData === 'string' ? resultData : JSON.stringify(resultData, null, 2);
          tokens.textContent = tokenText;
          tokens.scrollTop = tokens.scrollHeight;
        } else if (type === 'done') {
          $('#streamDeepStatus').className = 'status-pill is-completed';
          $('#streamDeepStatus').textContent = '采集已完成';
          if (event.content && !tokenText) tokens.textContent = typeof event.content === 'string' ? event.content : JSON.stringify(event.content, null, 2);
        } else if (type === 'error') {
          $('#streamDeepStatus').className = 'status-pill is-failed';
          $('#streamDeepStatus').textContent = '采集失败';
          tokens.textContent += `\n${event.content || event.message || '服务端返回错误'}`;
        }
      });
      if ($('#streamDeepStatus').textContent === '正在连接…') { $('#streamDeepStatus').className = 'status-pill is-completed'; $('#streamDeepStatus').textContent = '采集完成'; }
      await Promise.all([loadDeepTasks(), loadWarehouse()]);
    } catch (error) {
      closeDialog();
      toast(`实时流不可用，已改用任务轮询：${error.message}`, 'error');
      await startDeepTasks([id], employeeId, recollect);
    }
  }

  async function loadDeepTasks() {
    const target = $('#deepTaskList');
    target.innerHTML = loadingState('正在读取深度采集任务…');
    refreshIcons();
    try {
      const result = await apiRequest([
        endpoint('/api/admin/advanced/deep-collect?limit=100&pageSize=100'), endpoint('/api/admin/deep-collect?limit=100&pageSize=100'), endpoint('/admin/api/deep-collect?action=list&limit=100')
      ]);
      const items = itemList(result.payload, ['tasks', 'items', 'data']).map(normalTask);
      state.deep.tasks = items;
      state.deep.loaded = true;
      renderDeepTasks();
      updateNavCount('navTasksCount', items.filter((item) => ['pending', 'running'].includes(item.status)).length);
      setLastSync();
    } catch (error) {
      target.innerHTML = errorState(error, 'deep-reload');
      refreshIcons();
    }
  }

  function renderDeepTasks() {
    const items = state.deep.tasks;
    const target = $('#deepTaskList');
    const running = items.filter((item) => item.status === 'running').length;
    const completed = items.filter((item) => item.status === 'completed').length;
    const failed = items.filter((item) => item.status === 'failed').length;
    $('#deepOverview').innerHTML = `<div class="deep-stat"><span>任务总数</span><strong>${formatNumber(items.length)}</strong></div><div class="deep-stat is-running"><span>正在运行</span><strong>${formatNumber(running)}</strong></div><div class="deep-stat is-completed"><span>已完成</span><strong>${formatNumber(completed)}</strong></div><div class="deep-stat is-failed"><span>异常任务</span><strong>${formatNumber(failed)}</strong></div>`;
    $('#deepResultNote').textContent = items.length ? `共 ${items.length} 个任务` : '';
    if (!items.length) { target.innerHTML = emptyState('暂无深度采集任务', 'scan-search'); refreshIcons(); return; }
    target.innerHTML = items.map((task) => `<article class="task-row"><span class="task-icon"><i data-lucide="scan-search" aria-hidden="true"></i></span><div class="task-name"><strong title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</strong><span>${escapeHtml(task.employeeName || '默认采集员工')} · ${escapeHtml(dateText(task.createdAt))}</span></div><div class="progress-cell"><div class="progress-track"><b style="width:${task.progress}%"></b></div><span>${task.progress}% · ${escapeHtml(statusLabel(task.status))}</span></div><span class="status-pill ${statusClass(task.status)}">${escapeHtml(statusLabel(task.status))}</span><button class="button button-secondary button-small" type="button" data-action="deep-detail" data-id="${escapeHtml(task.id)}">查看</button></article>`).join('');
    refreshIcons();
  }

  async function taskDetail(id) {
    let task = state.deep.tasks.find((item) => String(item.id) === String(id));
    if (!task || (!task.result && !task.steps.length)) {
      const result = await apiRequest([
        endpoint(`/api/admin/advanced/deep-collect/${id}`), endpoint(`/api/admin/deep-collect/${id}`), endpoint(`/admin/api/deep-collect?task_id=${encodeURIComponent(id)}`)
      ]);
      task = normalTask(objectValue(result.payload, ['task', 'item', 'data']) || result.payload);
    }
    const steps = task.steps.length ? task.steps : [];
    openDialog({ wide: true, kicker: 'DEEP COLLECTION TASK', title: task.title, description: `任务 #${task.id} · ${task.employeeName || '默认采集员工'} · ${dateText(task.createdAt)}`, content: `<div class="deep-detail-layout"><div class="inline-actions"><span class="status-pill ${statusClass(task.status)}">${escapeHtml(statusLabel(task.status))}</span><span class="result-note">进度 ${task.progress}%</span></div><div class="progress-track"><b style="width:${task.progress}%"></b></div><div><p class="section-kicker">执行日志</p><div class="steps-list">${steps.length ? steps.map((step) => `<div class="step-line"><i data-lucide="scan-search" aria-hidden="true"></i><span>${escapeHtml(step.content || step.message || step.detail || JSON.stringify(step))}</span><small>${escapeHtml(step.time || '')}</small></div>`).join('') : '<p class="result-note">暂无执行日志</p>'}</div></div><div><p class="section-kicker">结构化结果</p><pre class="result-json">${escapeHtml(task.result ? JSON.stringify(task.result, null, 2) : (task.error || '任务尚未生成结果'))}</pre></div><div class="dialog-footer"><button class="button button-secondary" type="button" data-action="dialog-close">关闭</button>${task.dwId ? `<button class="button button-primary" type="button" data-action="warehouse-deep" data-id="${escapeHtml(task.dwId)}"><i data-lucide="refresh-cw" aria-hidden="true"></i>重新采集</button>` : ''}</div></div>` });
  }

  async function pollTask(id, attempt = 0) {
    if (state.deep.polling.has(String(id))) return;
    const timer = window.setTimeout(async () => {
      try {
        const result = await apiRequest([
          endpoint(`/api/admin/advanced/deep-collect/${id}`), endpoint(`/api/admin/deep-collect/${id}`), endpoint(`/admin/api/deep-collect?task_id=${encodeURIComponent(id)}`)
        ]);
        const task = normalTask(objectValue(result.payload, ['task', 'item', 'data']) || result.payload);
        const index = state.deep.tasks.findIndex((item) => String(item.id) === String(task.id));
        if (index >= 0) state.deep.tasks[index] = task; else state.deep.tasks.unshift(task);
        if (state.activeTab === 'deep') renderDeepTasks();
        if (['pending', 'running'].includes(task.status) && attempt < 120) {
          state.deep.polling.delete(String(id));
          pollTask(id, attempt + 1);
          return;
        }
        await loadWarehouse().catch(() => {});
      } catch {
        if (attempt < 4) { state.deep.polling.delete(String(id)); pollTask(id, attempt + 1); return; }
      } finally {
        if (state.deep.polling.get(String(id)) === timer) state.deep.polling.delete(String(id));
      }
    }, attempt ? 1800 : 1000);
    state.deep.polling.set(String(id), timer);
  }

  function openDialog({ kicker = '操作确认', title = '管理信息', description = '', content = '', onSubmit = null, wide = false }) {
    const dialog = $('#advancedDialog');
    dialog.classList.toggle('dialog-wide', wide);
    $('#dialogKicker').textContent = kicker;
    $('#dialogTitle').textContent = title;
    $('#dialogDescription').textContent = description;
    $('#dialogContent').innerHTML = content;
    state.dialogSubmit = onSubmit;
    if (!dialog.open) dialog.showModal();
    refreshIcons();
    const form = $('form', $('#dialogContent'));
    if (form && onSubmit) form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = $('[type="submit"]', form);
      if (submit) submit.disabled = true;
      try { await onSubmit(form); } catch (error) { toast(error.message, 'error'); } finally { if (submit && $('#advancedDialog').open) submit.disabled = false; }
    });
  }

  function closeDialog() {
    const dialog = $('#advancedDialog');
    if (dialog.open) dialog.close();
    state.dialogSubmit = null;
  }

  function confirmDialog(title, description, dangerous = false) {
    return new Promise((resolve) => {
      openDialog({ kicker: dangerous ? 'DESTRUCTIVE ACTION' : 'CONFIRM', title, description, content: `<div class="dialog-footer"><button class="button button-secondary" id="confirmCancel" type="button">取消</button><button class="button ${dangerous ? 'button-danger' : 'button-primary'}" id="confirmAccept" type="button">确认</button></div>` });
      $('#confirmCancel').addEventListener('click', () => { closeDialog(); resolve(false); }, { once: true });
      $('#confirmAccept').addEventListener('click', () => { closeDialog(); resolve(true); }, { once: true });
    });
  }

  function setLastSync() {
    $('#lastSync').textContent = `更新于 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
  }

  async function openTab(tab) {
    const target = pageTitles[tab] ? tab : 'models';
    state.activeTab = target;
    $$('.advanced-nav-item').forEach((node) => node.classList.toggle('is-active', node.dataset.tabTarget === target));
    $$('.tab-panel').forEach((node) => {
      const active = node.dataset.tabPanel === target;
      node.hidden = !active;
      node.classList.toggle('is-active', active);
    });
    const [title, eyebrow] = pageTitles[target];
    $('#pageTitle').textContent = title;
    $('#pageEyebrow').textContent = eyebrow;
    if (window.location.hash !== `#${target}`) history.replaceState(null, '', `#${target}`);
    closeMobileNav();
    await loadActiveTab();
  }

  async function loadActiveTab(force = false) {
    if (state.activeTab === 'models' && (force || !state.models.loaded)) return loadModels();
    if (state.activeTab === 'employees' && (force || !state.employees.loaded)) return loadEmployees();
    if (state.activeTab === 'outlook') return loadSources();
    if (state.activeTab === 'warehouse' && (force || !state.warehouse.loaded)) return loadWarehouse();
    if (state.activeTab === 'deep' && (force || !state.deep.loaded)) return loadDeepTasks();
  }

  function closeMobileNav() {
    $('#advancedSidebar').classList.remove('is-open');
    $('#mobileNavOverlay').hidden = true;
    $('#mobileNavToggle').setAttribute('aria-expanded', 'false');
  }

  function toggleMobileNav() {
    const sidebar = $('#advancedSidebar');
    const open = !sidebar.classList.contains('is-open');
    sidebar.classList.toggle('is-open', open);
    $('#mobileNavOverlay').hidden = !open;
    $('#mobileNavToggle').setAttribute('aria-expanded', String(open));
  }

  function debounceSearch(key, action) {
    clearTimeout(state.searchTimers[key]);
    state.searchTimers[key] = setTimeout(action, 260);
  }

  async function handleAction(action, id) {
    switch (action) {
      case 'models-reload': return loadModels();
      case 'employees-reload': return loadEmployees();
      case 'outlook-reload': return loadSources();
      case 'warehouse-reload': return loadWarehouse();
      case 'deep-reload': return loadDeepTasks();
      case 'model-create': return showModelForm();
      case 'model-edit': return showModelForm(id);
      case 'model-default': return setModelDefault(id);
      case 'model-toggle': return toggleModel(id);
      case 'model-test': return testModel(id);
      case 'model-chat': return showModelChat(id);
      case 'model-delete': return deleteModel(id);
      case 'employee-create': return showEmployeeForm();
      case 'employee-edit': return showEmployeeForm(id);
      case 'employee-test': return testEmployee(id);
      case 'employee-toggle': return toggleEmployee(id);
      case 'employee-delete': return deleteEmployee(id);
      case 'source-create': return showSourceForm();
      case 'source-edit': return showSourceForm(id);
      case 'source-toggle': return toggleSource(id);
      case 'source-delete': return deleteSource(id);
      case 'warehouse-detail': return warehouseDetail(id);
      case 'warehouse-deep-view': return warehouseDeepDetail(id);
      case 'warehouse-delete': return deleteWarehouse(id);
      case 'warehouse-deep': {
        const item = state.warehouse.items.find((entry) => String(entry.id) === String(id));
        return showDeepStart([id], Boolean(item?.deepCollected));
      }
      case 'deep-detail': return taskDetail(id);
      case 'dialog-close': return closeDialog();
      default: return undefined;
    }
  }

  function bindEvents() {
    $('#advancedNav').addEventListener('click', (event) => {
      const button = event.target.closest('[data-tab-target]');
      if (button) openTab(button.dataset.tabTarget);
    });
    window.addEventListener('hashchange', () => openTab(window.location.hash.slice(1)));
    $('#refreshAll').addEventListener('click', () => loadActiveTab(true));
    $('#mobileNavToggle').addEventListener('click', toggleMobileNav);
    $('#mobileNavOverlay').addEventListener('click', closeMobileNav);
    $('#screenMenuButton').addEventListener('click', () => {
      const menu = $('#screenMenu');
      const open = menu.hidden;
      menu.hidden = !open;
      $('#screenMenuButton').setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (event) => {
      const actionNode = event.target.closest('[data-action]');
      if (actionNode) handleAction(actionNode.dataset.action, actionNode.dataset.id).catch((error) => toast(error.message, 'error'));
      if (!event.target.closest('.screen-menu-wrap')) { $('#screenMenu').hidden = true; $('#screenMenuButton').setAttribute('aria-expanded', 'false'); }
    });
    $('#dialogClose').addEventListener('click', closeDialog);
    $('#advancedDialog').addEventListener('click', (event) => { if (event.target === $('#advancedDialog')) closeDialog(); });
    $('#advancedDialog').addEventListener('cancel', (event) => { event.preventDefault(); closeDialog(); });

    $('#modelSearch').addEventListener('input', (event) => debounceSearch('model', () => { state.models.query = event.target.value.trim(); state.models.page = 1; loadModels(); }));
    $('#employeeSearch').addEventListener('input', (event) => debounceSearch('employee', () => { state.employees.query = event.target.value.trim(); state.employees.page = 1; loadEmployees(); }));
    $('#sourceSearch').addEventListener('input', (event) => debounceSearch('source', () => { state.outlook.sourceQuery = event.target.value.trim(); state.outlook.sourcePage = 1; loadSources(); }));
    $('#warehouseSearch').addEventListener('input', (event) => debounceSearch('warehouse', () => { state.warehouse.keyword = event.target.value.trim(); state.warehouse.page = 1; loadWarehouse(); }));
    $('#modelStatusFilter').addEventListener('click', (event) => { const node = event.target.closest('[data-value]'); if (!node) return; $$('#modelStatusFilter [data-value]').forEach((button) => button.classList.toggle('is-selected', button === node)); state.models.status = node.dataset.value; state.models.page = 1; loadModels(); });
    $('#modelCategoryFilter').addEventListener('change', (event) => { state.models.category = event.target.value; state.models.page = 1; loadModels(); });
    $('#modelPagination').addEventListener('click', (event) => { const button = event.target.closest('[data-model-page]'); if (!button || button.disabled) return; state.models.page = Number(button.dataset.modelPage); loadModels(); });
    $('#employeeTypeFilter').addEventListener('click', (event) => { const node = event.target.closest('[data-value]'); if (!node) return; $$('#employeeTypeFilter [data-value]').forEach((button) => button.classList.toggle('is-selected', button === node)); state.employees.type = node.dataset.value; state.employees.page = 1; loadEmployees(); });
    $('#employeePagination').addEventListener('click', (event) => { const button = event.target.closest('[data-employee-page]'); if (!button || button.disabled) return; state.employees.page = Number(button.dataset.employeePage); loadEmployees(); });
    $('#sourcePagination').addEventListener('click', (event) => { const button = event.target.closest('[data-source-page]'); if (!button || button.disabled) return; state.outlook.sourcePage = Number(button.dataset.sourcePage); loadSources(); });
    $('#sourcesList').addEventListener('change', (event) => { const input = event.target.closest('[data-source-select]'); if (!input) return; if (input.checked) state.outlook.selectedSources.add(String(input.dataset.sourceSelect)); else state.outlook.selectedSources.delete(String(input.dataset.sourceSelect)); renderSources(); });
    $('#outlookCollectForm').addEventListener('submit', (event) => { event.preventDefault(); collectOutlook(event.currentTarget).catch((error) => { $('#outlookResults').innerHTML = errorState(error); toast(error.message, 'error'); refreshIcons(); }); });
    $('#clearOutlookResults').addEventListener('click', () => { state.outlook.results = []; state.outlook.selectedResults.clear(); state.outlook.resultPage = 1; renderOutlookResults(); });
    $('#outlookResults').addEventListener('change', (event) => { const input = event.target.closest('[data-outlook-result-select]'); if (!input) return; if (input.checked) state.outlook.selectedResults.add(String(input.dataset.outlookResultSelect)); else state.outlook.selectedResults.delete(String(input.dataset.outlookResultSelect)); renderOutlookResults(); });
    $('#outlookSelectAll').addEventListener('change', (event) => { state.outlook.results.forEach((item) => event.target.checked ? state.outlook.selectedResults.add(String(item.id)) : state.outlook.selectedResults.delete(String(item.id))); renderOutlookResults(); });
    $('#outlookPagination').addEventListener('click', (event) => { const button = event.target.closest('[data-outlook-page]'); if (!button || button.disabled) return; state.outlook.resultPage = Number(button.dataset.outlookPage); renderOutlookResults(); });
    $('#saveOutlookResults').addEventListener('click', () => saveOutlookResults().catch((error) => toast(error.message, 'error')));
    $('#warehouseList').addEventListener('change', (event) => { const input = event.target.closest('[data-warehouse-select]'); if (!input) return; if (input.checked) state.warehouse.selected.add(String(input.dataset.warehouseSelect)); else state.warehouse.selected.delete(String(input.dataset.warehouseSelect)); updateWarehouseSelection(); renderWarehouse(); });
    $('#warehouseSelectToggle').addEventListener('change', (event) => { state.warehouse.items.forEach((item) => event.target.checked ? state.warehouse.selected.add(String(item.id)) : state.warehouse.selected.delete(String(item.id))); renderWarehouse(); });
    $('#warehouseSelectAll').addEventListener('click', () => { state.warehouse.items.forEach((item) => state.warehouse.selected.add(String(item.id))); renderWarehouse(); });
    $('#warehouseBatchDeep').addEventListener('click', () => showDeepStart([...state.warehouse.selected], false).catch((error) => toast(error.message, 'error')));
    $('#warehousePagination').addEventListener('click', (event) => { const button = event.target.closest('[data-warehouse-page]'); if (!button || button.disabled) return; state.warehouse.page = Number(button.dataset.warehousePage); loadWarehouse(); });
  }

  async function initialize() {
    refreshIcons();
    bindEvents();
    try { await fetchCsrf(); } catch (error) { toast(error.message, 'error'); }
    const tab = pageTitles[window.location.hash.slice(1)] ? window.location.hash.slice(1) : 'models';
    await openTab(tab);
  }

  initialize().catch((error) => toast(error.message, 'error'));
})();
