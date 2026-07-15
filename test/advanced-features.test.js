const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { once } = require('node:events');
const { createApp } = require('../src/app');

class SessionClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
    this.csrfToken = '';
  }

  async request(urlPath, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { Accept: options.accept || 'application/json', ...(options.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    const requestOptions = { ...options, method, headers, redirect: options.redirect || 'manual' };
    delete requestOptions.accept;
    if (options.body !== undefined) {
      if (options.body instanceof FormData) {
        requestOptions.body = options.body;
      } else {
        headers['Content-Type'] = 'application/json';
        requestOptions.body = JSON.stringify(options.body);
      }
    }
    if (!['GET', 'HEAD'].includes(method) && this.csrfToken) headers['x-csrf-token'] = this.csrfToken;
    const response = await fetch(`${this.baseUrl}${urlPath}`, requestOptions);
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const contentType = response.headers.get('content-type') || '';
    const body = contentType.includes('application/json') ? await response.json() : await response.text();
    return { response, body };
  }

  async refreshCsrf() {
    const result = await this.request('/api/csrf');
    assert.equal(result.response.status, 200);
    this.csrfToken = result.body.token;
  }

  async login(username, password) {
    await this.refreshCsrf();
    const result = await this.request('/api/login', { method: 'POST', body: { username, password } });
    if (result.response.ok) await this.refreshCsrf();
    return result;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('advanced v0.3 feature flow', async (context) => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'observatory-advanced-'));
  const dbPath = path.join(tempDirectory, 'permissions.db');
  const advancedDataRoot = path.join(tempDirectory, 'dgUser');
  const { app, database } = createApp({ dbPath, advancedDataRoot, sessionSecret: 'advanced-test-secret' });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    database.close();
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  });

  await context.test('registers a user and persists a streamed conversation', async () => {
    const user = new SessionClient(baseUrl);
    await user.refreshCsrf();
    const registration = await user.request('/api/register', {
      method: 'POST',
      body: { username: 'chat_user', password: 'chat1234', confirmPassword: 'chat1234' }
    });
    assert.equal(registration.response.status, 201);
    assert.equal(registration.body.success, true);

    const login = await user.login('chat_user', 'chat1234');
    assert.equal(login.response.status, 200);
    assert.equal((await user.request('/chat')).response.status, 200);
    assert.equal((await user.request('/admin')).response.status, 403);

    const models = await user.request('/api/chat/models');
    const employees = await user.request('/api/chat/employees');
    assert.equal(models.response.status, 200);
    assert.ok(models.body.data.length >= 1);
    assert.ok(employees.body.data.length >= 5);

    const conversation = await user.request('/api/chat/conversations', {
      method: 'POST',
      body: { action: 'create', title: '新增功能验证' }
    });
    assert.equal(conversation.response.status, 201);
    const conversationId = conversation.body.id;

    const stream = await user.request('/api/chat/stream', {
      method: 'POST',
      accept: 'text/event-stream',
      body: { conversationId, message: '请概览今天的数据采集情况' }
    });
    assert.equal(stream.response.status, 200);
    assert.match(stream.body, /"type":"meta"/);
    assert.match(stream.body, /"type":"chart"/);
    assert.match(stream.body, /"type":"done"/);

    const employeeStream = await user.request('/api/chat/stream', {
      method: 'POST',
      accept: 'text/event-stream',
      body: { conversationId, message: '@新闻 请整理热点' }
    });
    assert.equal(employeeStream.response.status, 200);
    assert.match(employeeStream.body, /"employeeName":"新闻速递员"/);

    const messages = await user.request(`/api/chat/messages?conversationId=${conversationId}`);
    assert.equal(messages.response.status, 200);
    assert.equal(messages.body.data.length, 4);
    assert.deepEqual(messages.body.data.map((item) => item.role), ['user', 'assistant', 'user', 'assistant']);

    const reportSummary = await user.request('/api/report/summary');
    assert.equal(reportSummary.response.status, 200);
    assert.equal(reportSummary.body.data.conversations7d, 1);
    assert.ok(reportSummary.body.data.activeEmployees >= 5);
    assert.ok(Array.isArray(reportSummary.body.data.conversationTrend));
    assert.equal(Object.hasOwn(reportSummary.body.data, 'warehouseTotal'), true);
  });

  await context.test('manages engines, employees, warehouse items and deep collection', async () => {
    const admin = new SessionClient(baseUrl);
    assert.equal((await admin.login('admin', 'admin123')).response.status, 200);

    const models = await admin.request('/api/admin/advanced/models');
    assert.equal(models.response.status, 200);
    assert.ok(models.body.items.length >= 1);
    assert.equal(Object.hasOwn(models.body.items[0], 'apiKey'), false);

    const employees = await admin.request('/api/admin/advanced/employees');
    const sources = await admin.request('/api/admin/advanced/outlook/sources');
    assert.ok(employees.body.items.length >= 5);
    assert.ok(sources.body.items.length >= 1);

    const markdown = new FormData();
    markdown.append('employee_name', '智能问答助手');
    markdown.append('md_files', new Blob(['# 约束\n回答必须准确、简洁。'], { type: 'text/markdown' }), 'constraint.md');
    const upload = await admin.request('/api/admin/advanced/employees/upload-md', { method: 'POST', body: markdown });
    assert.equal(upload.response.status, 200);
    assert.equal(upload.body.files[0], 'constraint.md');
    assert.equal(fs.existsSync(path.join(advancedDataRoot, '智能问答助手', 'constraint.md')), true);

    const warehouse = await admin.request('/api/admin/advanced/warehouse', {
      method: 'POST',
      body: {
        title: '人工智能产业观察样本',
        sourceName: '测试瞭望源',
        brief: '人工智能产业持续增长，企业加速布局大模型与数据基础设施。',
        keyword: '人工智能'
      }
    });
    assert.equal(warehouse.response.status, 201);
    const warehouseItemId = warehouse.body.id;

    const started = await admin.request('/api/admin/advanced/deep-collect', {
      method: 'POST',
      body: { action: 'start', warehouseItemId }
    });
    assert.equal(started.response.status, 202);
    const taskId = started.body.taskId;

    let task;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await delay(30);
      const status = await admin.request(`/api/admin/advanced/deep-collect/${taskId}`);
      assert.equal(status.response.status, 200);
      task = status.body.task;
      if (['completed', 'failed'].includes(task.status)) break;
    }
    assert.equal(task.status, 'completed');
    assert.equal(task.progress, 100);
    assert.equal(task.result.topic, '人工智能产业观察样本');

    const item = await admin.request(`/api/admin/advanced/warehouse/${warehouseItemId}`);
    assert.equal(item.response.status, 200);
    assert.equal(item.body.item.deepCollected, true);
  });
});
