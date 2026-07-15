const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { once } = require('events');
const { createApp } = require('../src/app');

class SessionClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
    this.csrfToken = '';
  }

  async request(urlPath, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    const method = (options.method || 'GET').toUpperCase();
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    if (!['GET', 'HEAD'].includes(method) && this.csrfToken) headers['x-csrf-token'] = this.csrfToken;
    const response = await fetch(`${this.baseUrl}${urlPath}`, {
      ...options,
      method,
      headers,
      redirect: options.redirect || 'manual'
    });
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

test('RBAC management flow', async (context) => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'observatory-rbac-'));
  const dbPath = path.join(tempDirectory, 'permissions.db');
  const { app, database } = createApp({ dbPath, sessionSecret: 'test-session-secret' });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    database.close();
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  });

  const anonymous = new SessionClient(baseUrl);
  await context.test('protects authenticated pages and validates credentials', async () => {
    const dashboard = await anonymous.request('/dashboard');
    assert.equal(dashboard.response.status, 302);
    assert.equal(dashboard.response.headers.get('location'), '/login');

    const missingCsrf = await anonymous.request('/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin123' }
    });
    assert.equal(missingCsrf.response.status, 403);

    const wrongLogin = await anonymous.login('admin', 'wrong-password');
    assert.equal(wrongLogin.response.status, 401);
    assert.equal(wrongLogin.body.success, false);
  });

  const admin = new SessionClient(baseUrl);
  await context.test('logs in the seeded administrator and exposes complete navigation', async () => {
    const login = await admin.login('admin', 'admin123');
    assert.equal(login.response.status, 200);
    const user = await admin.request('/api/user');
    assert.equal(user.body.username, 'admin');
    assert.equal(user.body.isSuper, true);

    const navigation = await admin.request('/api/navigation');
    assert.equal(navigation.response.status, 200);
    assert.equal(navigation.body.items.length, 12);
    assert.ok(navigation.body.items.some((item) => item.route === '/admin#users'));
    assert.ok(navigation.body.items.some((item) => item.route === '/admin#models'));
  });

  let roleId;
  let userId;
  let userFunctionId;
  await context.test('creates roles, binds functions, configures menus and creates users', async () => {
    const tree = await admin.request('/api/admin/functions/tree');
    const userFunction = tree.body.tree.find((item) => item.route === '/admin#users');
    assert.ok(userFunction);
    userFunctionId = userFunction.id;

    const createRole = await admin.request('/api/admin/roles', {
      method: 'POST',
      body: { roleCode: 'auditor', roleName: '审计员', description: '仅管理用户' }
    });
    assert.equal(createRole.response.status, 201);
    roleId = createRole.body.id;

    const bind = await admin.request(`/api/admin/roles/${roleId}/functions`, {
      method: 'PUT',
      body: { functionIds: [userFunctionId, userFunction.children[0].id] }
    });
    assert.equal(bind.response.status, 200);
    assert.ok(bind.body.functionIds.includes(userFunctionId));

    const menu = await admin.request(`/api/admin/menus/${roleId}`, {
      method: 'PUT',
      body: { functionIds: [userFunctionId] }
    });
    assert.equal(menu.response.status, 200);
    assert.equal(menu.body.preview.length, 1);

    const createUser = await admin.request('/api/admin/users', {
      method: 'POST',
      body: {
        username: 'audit_user',
        password: 'audit123',
        nickname: '审计用户',
        phone: '13800000000',
        email: 'audit@example.com',
        roleId
      }
    });
    assert.equal(createUser.response.status, 201);
    userId = createUser.body.id;
  });

  await context.test('enforces role permissions and dynamic navigation', async () => {
    const auditor = new SessionClient(baseUrl);
    const login = await auditor.login('audit_user', 'audit123');
    assert.equal(login.response.status, 200);

    const navigation = await auditor.request('/api/navigation');
    assert.deepEqual(navigation.body.items.map((item) => item.route), ['/admin#users']);

    const users = await auditor.request('/api/admin/users');
    assert.equal(users.response.status, 200);
    const roles = await auditor.request('/api/admin/roles');
    assert.equal(roles.response.status, 403);

    const disable = await admin.request(`/api/admin/users/${userId}/status`, { method: 'PATCH', body: {} });
    assert.equal(disable.response.status, 200);
    const afterDisable = await auditor.request('/api/user');
    assert.equal(afterDisable.body.loggedIn, false);
  });

  await context.test('supports hierarchical function CRUD and cascade deletion', async () => {
    const root = await admin.request('/api/admin/functions', {
      method: 'POST',
      body: {
        parentId: 0,
        icon: 'file-text',
        name: '测试功能',
        route: '/dashboard#test',
        sortOrder: 900,
        functionGroup: 'workspace'
      }
    });
    assert.equal(root.response.status, 201);

    const child = await admin.request('/api/admin/functions', {
      method: 'POST',
      body: {
        parentId: root.body.id,
        icon: 'circle',
        name: '测试子功能',
        route: 'permission:test:view',
        sortOrder: 10,
        functionGroup: 'management'
      }
    });
    assert.equal(child.response.status, 201);

    const update = await admin.request(`/api/admin/functions/${child.body.id}`, {
      method: 'PATCH',
      body: {
        parentId: root.body.id,
        icon: 'circle',
        name: '测试子功能（更新）',
        route: 'permission:test:view',
        sortOrder: 20,
        functionGroup: 'management'
      }
    });
    assert.equal(update.response.status, 200);

    const remove = await admin.request(`/api/admin/functions/${root.body.id}`, { method: 'DELETE' });
    assert.equal(remove.response.status, 200);
    const missingChild = await admin.request(`/api/admin/functions/${child.body.id}`);
    assert.equal(missingChild.response.status, 404);
  });

  await context.test('protects seeded administrator and default roles', async () => {
    const users = await admin.request('/api/admin/users');
    const seededAdmin = users.body.items.find((item) => item.username === 'admin');
    const deleteAdmin = await admin.request(`/api/admin/users/${seededAdmin.id}`, { method: 'DELETE' });
    assert.equal(deleteAdmin.response.status, 403);

    const roles = await admin.request('/api/admin/roles');
    const defaultRole = roles.body.items.find((item) => item.roleCode === 'admin');
    const deleteRole = await admin.request(`/api/admin/roles/${defaultRole.id}`, { method: 'DELETE' });
    assert.equal(deleteRole.response.status, 403);
  });
});
