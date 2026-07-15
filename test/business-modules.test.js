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
    const requestOptions = { ...options, method, headers };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      requestOptions.body = JSON.stringify(options.body);
    }
    if (!['GET', 'HEAD'].includes(method) && this.csrfToken && !options.skipCsrf) {
      headers['x-csrf-token'] = this.csrfToken;
    }
    delete requestOptions.skipCsrf;
    const response = await fetch(`${this.baseUrl}${urlPath}`, {
      ...requestOptions,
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

  async login(username = 'admin', password = 'admin123') {
    await this.refreshCsrf();
    const result = await this.request('/api/login', { method: 'POST', body: { username, password } });
    if (result.response.ok) await this.refreshCsrf();
    return result;
  }
}

async function startTestApp() {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'observatory-business-'));
  const dbPath = path.join(tempDirectory, 'permissions.db');
  const application = createApp({ dbPath, sessionSecret: 'business-test-secret' });
  const server = application.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    ...application,
    server,
    tempDirectory,
    baseUrl: `http://127.0.0.1:${server.address().port}`
  };
}

test('business module API flow', async (context) => {
  const fixture = await startTestApp();
  context.after(async () => {
    await new Promise((resolve) => fixture.server.close(resolve));
    fixture.database.close();
    fs.rmSync(fixture.tempDirectory, { recursive: true, force: true });
  });

  const admin = new SessionClient(fixture.baseUrl);
  const login = await admin.login();
  assert.equal(login.response.status, 200);

  await context.test('seeds navigation, permissions, samples and overview counts', async () => {
    const user = await admin.request('/api/user');
    assert.equal(user.response.status, 200);
    assert.ok(Object.values(user.body.capabilities).every(Boolean));

    const navigation = await admin.request('/api/navigation');
    const routes = navigation.body.items.map((item) => item.route);
    assert.ok(routes.includes('/admin#sources'));
    assert.ok(routes.includes('/admin#collections'));
    assert.ok(routes.includes('/admin#warehouse'));
    assert.ok(routes.includes('/admin#models'));

    const tree = await admin.request('/api/admin/functions/tree');
    const sourceRoot = tree.body.tree.find((item) => item.route === '/admin#sources');
    const collectionRoot = tree.body.tree.find((item) => item.route === '/admin#collections');
    const modelRoot = tree.body.tree.find((item) => item.route === '/admin#models');
    assert.deepEqual(sourceRoot.children.map((item) => item.route), [
      'permission:source:view',
      'permission:source:edit'
    ]);
    assert.ok(collectionRoot.children.some((item) => item.route === 'permission:collect:run'));
    assert.ok(modelRoot.children.some((item) => item.route === 'permission:model:ops'));

    const overview = await admin.request('/api/admin/overview');
    assert.deepEqual(
      {
        sources: overview.body.counts.sources,
        collections: overview.body.counts.collections,
        datasets: overview.body.counts.datasets,
        models: overview.body.counts.models
      },
      { sources: 3, collections: 2, datasets: 2, models: 2 }
    );
  });

  let sourceId;
  await context.test('validates, searches, creates and updates sources', async () => {
    const search = await admin.request('/api/admin/sources?keyword=weather&page=1&pageSize=1');
    assert.equal(search.response.status, 200);
    assert.equal(search.body.pagination.total, 1);
    assert.equal(search.body.items[0].code, 'weather_api');
    assert.equal(search.body.items[0].status, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(search.body.items[0], 'authConfig'), false);

    const invalidJson = await admin.request('/api/admin/sources', {
      method: 'POST',
      body: { code: 'invalid_json', name: 'Invalid JSON', authConfig: '{oops}' }
    });
    assert.equal(invalidJson.response.status, 422);

    const invalidType = await admin.request('/api/admin/sources', {
      method: 'POST',
      body: { code: 'invalid_type', name: 'Invalid Type', type: 'queue' }
    });
    assert.equal(invalidType.response.status, 422);

    const tooLong = await admin.request('/api/admin/sources', {
      method: 'POST',
      body: { code: 'too_long_name', name: 'x'.repeat(101) }
    });
    assert.equal(tooLong.response.status, 422);

    const create = await admin.request('/api/admin/sources', {
      method: 'POST',
      body: {
        code: 'finance_api',
        name: '财务数据 API',
        type: 'api',
        endpoint: 'https://finance.example.test/v1',
        authType: 'token',
        authConfig: { header: 'Authorization', value: '***' },
        status: 0,
        description: '集成测试瞭源'
      }
    });
    assert.equal(create.response.status, 201);
    sourceId = create.body.source.id;
    assert.equal(create.body.source.status, 0);
    assert.deepEqual(create.body.source.authConfig, { header: 'Authorization', value: '***' });

    const duplicate = await admin.request('/api/admin/sources', {
      method: 'POST',
      body: { code: 'FINANCE_API', name: '重复编号' }
    });
    assert.equal(duplicate.response.status, 409);

    const update = await admin.request(`/api/admin/sources/${sourceId}`, {
      method: 'PATCH',
      body: { status: 'active', desc: '兼容 snake_case 来源字段' }
    });
    assert.equal(update.response.status, 200);
    assert.equal(update.body.source.status, 1);
    assert.equal(update.body.source.description, '兼容 snake_case 来源字段');

    const detail = await admin.request(`/api/admin/sources/${sourceId}`);
    assert.equal(detail.body.source.code, 'finance_api');
    assert.deepEqual(detail.body.source.authConfig, { header: 'Authorization', value: '***' });
    assert.equal(detail.body.source.authConfigRestricted, undefined);
    assert.deepEqual(detail.body.collections, []);
  });

  let collectionId;
  await context.test('validates collection references, runs tasks and exposes history', async () => {
    const missingSource = await admin.request('/api/admin/collections', {
      method: 'POST',
      body: {
        code: 'missing_source',
        name: '无效来源',
        sourceId: 999999,
        fieldsSchema: []
      }
    });
    assert.equal(missingSource.response.status, 422);

    const invalidInterval = await admin.request('/api/admin/collections', {
      method: 'POST',
      body: {
        code: 'invalid_interval',
        name: '无效周期',
        scheduleType: 'interval',
        intervalSec: 0,
        fieldsSchema: []
      }
    });
    assert.equal(invalidInterval.response.status, 422);

    const invalidMapping = await admin.request('/api/admin/collections', {
      method: 'POST',
      body: {
        code: 'invalid_mapping',
        name: '无效字段映射',
        fieldsSchema: [{ source: 'id' }]
      }
    });
    assert.equal(invalidMapping.response.status, 422);

    const create = await admin.request('/api/admin/collections', {
      method: 'POST',
      body: {
        code: 'finance_daily',
        name: '财务数据日采集',
        source_id: sourceId,
        schedule_type: 'cron',
        cron_expr: '0 1 * * *',
        target_table: 'dwd_finance_daily',
        fields_schema: '[{"src":"amount","dst":"amount"}]',
        status: 'running'
      }
    });
    assert.equal(create.response.status, 201);
    collectionId = create.body.collection.id;
    assert.equal(create.body.collection.sourceName, '财务数据 API');
    assert.deepEqual(create.body.collection.fieldsSchema, [{ src: 'amount', dst: 'amount' }]);

    const duplicate = await admin.request('/api/admin/collections', {
      method: 'POST',
      body: { code: 'FINANCE_DAILY', name: '重复任务', fieldsSchema: [] }
    });
    assert.equal(duplicate.response.status, 409);

    const update = await admin.request(`/api/admin/collections/${collectionId}`, {
      method: 'PATCH',
      body: { status: 'paused', scheduleType: 'manual' }
    });
    assert.equal(update.response.status, 200);
    assert.equal(update.body.collection.status, 'paused');

    const restrictedDelete = await admin.request(`/api/admin/sources/${sourceId}`, { method: 'DELETE' });
    assert.equal(restrictedDelete.response.status, 409);

    const withoutCsrf = await admin.request(`/api/admin/collections/${collectionId}/run`, {
      method: 'POST',
      body: {},
      skipCsrf: true
    });
    assert.equal(withoutCsrf.response.status, 403);

    const run = await admin.request(`/api/admin/collections/${collectionId}/run`, {
      method: 'POST',
      body: {}
    });
    assert.equal(run.response.status, 200);
    assert.equal(run.body.run.status, 'success');
    assert.equal(run.body.run.rows, 0);
    assert.equal(run.body.collection.lastStatus, 'success');
    assert.ok(run.body.collection.lastRunAt);

    const history = await admin.request(`/api/admin/collections/${collectionId}/history?pageSize=1`);
    assert.equal(history.body.pagination.total, 1);
    assert.equal(history.body.items[0].collectionId, collectionId);

    const detail = await admin.request(`/api/admin/collections/${collectionId}`);
    assert.equal(detail.body.source.id, sourceId);
    assert.deepEqual(Object.keys(detail.body.source).sort(), ['code', 'id', 'name', 'status']);
    assert.equal(detail.body.history.length, 1);

    const sourceDetail = await admin.request(`/api/admin/sources/${sourceId}`);
    assert.deepEqual(Object.keys(sourceDetail.body.collections[0]).sort(), [
      'code', 'cronExpr', 'id', 'intervalSec', 'name', 'scheduleType', 'status', 'targetTable'
    ]);

    const search = await admin.request('/api/admin/collections?keyword=finance&pageSize=1');
    assert.equal(search.body.pagination.total, 1);
  });

  let datasetId;
  await context.test('validates and manages warehouse datasets', async () => {
    const invalidFields = await admin.request('/api/admin/warehouse', {
      method: 'POST',
      body: { code: 'bad_schema', name: '错误字段', schemaFields: [{ name: 'id' }] }
    });
    assert.equal(invalidFields.response.status, 422);

    const negativeRows = await admin.request('/api/admin/warehouse', {
      method: 'POST',
      body: { code: 'bad_rows', name: '错误行数', rowCount: -1 }
    });
    assert.equal(negativeRows.response.status, 422);

    const invalidStorage = await admin.request('/api/admin/warehouse', {
      method: 'POST',
      body: { code: 'bad_storage', name: '错误存储', storage: 'memory' }
    });
    assert.equal(invalidStorage.response.status, 422);

    const create = await admin.request('/api/admin/warehouse', {
      method: 'POST',
      body: {
        code: 'dwd_finance_daily',
        name: '财务日汇总',
        sourceType: 'derived',
        storage: 'view',
        schemaFields: [{ name: 'amount', type: 'decimal' }],
        rowCount: 31,
        sizeMb: 0.25,
        owner: '财务数据组',
        status: 'inactive',
        description: '集成测试数据集'
      }
    });
    assert.equal(create.response.status, 201);
    datasetId = create.body.dataset.id;
    assert.equal(create.body.dataset.status, 0);
    assert.equal(create.body.dataset.sizeMb, 0.25);

    const duplicate = await admin.request('/api/admin/warehouse', {
      method: 'POST',
      body: { code: 'DWD_FINANCE_DAILY', name: '重复数据集' }
    });
    assert.equal(duplicate.response.status, 409);

    const update = await admin.request(`/api/admin/warehouse/${datasetId}`, {
      method: 'PATCH',
      body: { status: 1, row_count: 32 }
    });
    assert.equal(update.body.dataset.status, 1);
    assert.equal(update.body.dataset.rowCount, 32);

    const search = await admin.request('/api/admin/warehouse?keyword=finance&pageSize=1');
    assert.equal(search.body.pagination.total, 1);
  });

  let modelId;
  await context.test('validates models and supports train, serve and deprecate', async () => {
    const missingDataset = await admin.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'bad_model', name: '无效模型', sourceDatasetId: 999999 }
    });
    assert.equal(missingDataset.response.status, 422);

    const invalidMetrics = await admin.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'bad_metrics', name: '无效指标', metrics: [] }
    });
    assert.equal(invalidMetrics.response.status, 422);

    const invalidAlgo = await admin.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'bad_algo', name: '无效算法', algo: 'linear' }
    });
    assert.equal(invalidAlgo.response.status, 422);

    const tooLongFeature = await admin.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'long_feature', name: '过长特征', features: ['x'.repeat(129)] }
    });
    assert.equal(tooLongFeature.response.status, 422);

    const createTraining = await admin.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'post_training', name: '创建即训练', status: 'training' }
    });
    assert.equal(createTraining.response.status, 201);
    assert.equal(createTraining.body.model.status, 'training');
    assert.ok(createTraining.body.model.trainedAt);

    const createServing = await admin.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'post_serving', name: '创建即上线', status: 'serving' }
    });
    assert.equal(createServing.response.status, 201);
    assert.equal(createServing.body.model.status, 'serving');
    assert.ok(createServing.body.model.servedAt);
    assert.equal((await admin.request(`/api/admin/models/${createTraining.body.model.id}`, { method: 'DELETE' })).response.status, 200);
    assert.equal((await admin.request(`/api/admin/models/${createServing.body.model.id}`, { method: 'DELETE' })).response.status, 200);

    const create = await admin.request('/api/admin/models', {
      method: 'POST',
      body: {
        code: 'finance_forecast_v1',
        name: '财务预测模型',
        algo: 'lightgbm',
        version: 'v1.0.0',
        source_dataset_id: datasetId,
        features: ['amount'],
        target: 'next_amount',
        metrics: { mae: 1.2 },
        status: 'draft',
        desc: '集成测试模型'
      }
    });
    assert.equal(create.response.status, 201);
    modelId = create.body.model.id;
    assert.equal(create.body.model.datasetName, '财务日汇总');
    assert.deepEqual(create.body.model.metrics, { mae: 1.2 });

    const duplicate = await admin.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'FINANCE_FORECAST_V1', name: '重复模型' }
    });
    assert.equal(duplicate.response.status, 409);

    const update = await admin.request(`/api/admin/models/${modelId}`, {
      method: 'PATCH',
      body: { metrics: '{"mae":1.1,"rmse":1.4}', description: '更新后的模型' }
    });
    assert.equal(update.response.status, 200);
    assert.deepEqual(update.body.model.metrics, { mae: 1.1, rmse: 1.4 });

    const patchServing = await admin.request(`/api/admin/models/${modelId}`, {
      method: 'PATCH',
      body: { status: 'serving' }
    });
    assert.equal(patchServing.response.status, 200);
    assert.equal(patchServing.body.model.status, 'serving');
    assert.ok(patchServing.body.model.servedAt);

    const patchTraining = await admin.request(`/api/admin/models/${modelId}`, {
      method: 'PATCH',
      body: { status: 'training' }
    });
    assert.equal(patchTraining.response.status, 200);
    assert.equal(patchTraining.body.model.status, 'training');
    assert.ok(patchTraining.body.model.trainedAt);

    const search = await admin.request('/api/admin/models?keyword=forecast&pageSize=1');
    assert.equal(search.body.pagination.total, 1);

    const datasetDetail = await admin.request(`/api/admin/warehouse/${datasetId}`);
    assert.equal(datasetDetail.body.models.length, 1);
    assert.equal(datasetDetail.body.models[0].id, modelId);
    assert.deepEqual(Object.keys(datasetDetail.body.models[0]).sort(), [
      'algo', 'code', 'id', 'name', 'status', 'version'
    ]);

    const restrictedDelete = await admin.request(`/api/admin/warehouse/${datasetId}`, { method: 'DELETE' });
    assert.equal(restrictedDelete.response.status, 409);

    const invalidAction = await admin.request(`/api/admin/models/${modelId}/transition`, {
      method: 'POST',
      body: { action: 'publish' }
    });
    assert.equal(invalidAction.response.status, 422);

    const train = await admin.request(`/api/admin/models/${modelId}/transition`, {
      method: 'POST',
      body: { action: 'train' }
    });
    assert.equal(train.body.model.status, 'training');
    assert.ok(train.body.model.trainedAt);
    const trainedAt = train.body.model.trainedAt;

    const trainAgain = await admin.request(`/api/admin/models/${modelId}/transition`, {
      method: 'POST',
      body: { action: 'train' }
    });
    assert.equal(trainAgain.body.model.trainedAt, trainedAt);

    const serve = await admin.request(`/api/admin/models/${modelId}/transition`, {
      method: 'POST',
      body: { action: 'serve' }
    });
    assert.equal(serve.body.model.status, 'serving');
    assert.ok(serve.body.model.servedAt);

    const deprecate = await admin.request(`/api/admin/models/${modelId}/transition`, {
      method: 'POST',
      body: { action: 'deprecate' }
    });
    assert.equal(deprecate.body.model.status, 'deprecated');

    const detail = await admin.request(`/api/admin/models/${modelId}`);
    assert.equal(detail.body.dataset.id, datasetId);
    assert.deepEqual(Object.keys(detail.body.dataset).sort(), ['code', 'id', 'name', 'status']);
    assert.deepEqual(detail.body.model.features, ['amount']);
  });

  await context.test('expands business edit and operation permissions with view dependencies', async () => {
    const tree = await admin.request('/api/admin/functions/tree');
    const roots = Object.fromEntries(
      ['sources', 'collections', 'warehouse', 'models'].map((name) => [
        name,
        tree.body.tree.find((item) => item.route === `/admin#${name}`)
      ])
    );
    const byRoute = new Map(
      Object.values(roots).flatMap((root) => root.children).map((item) => [item.route, item])
    );
    const requestedRoutes = [
      'permission:source:edit',
      'permission:collect:edit',
      'permission:collect:run',
      'permission:warehouse:edit',
      'permission:model:edit',
      'permission:model:ops'
    ];
    const requiredViewRoutes = [
      'permission:source:view',
      'permission:collect:view',
      'permission:warehouse:view',
      'permission:model:view'
    ];
    const createRole = await admin.request('/api/admin/roles', {
      method: 'POST',
      body: { roleCode: 'dependency_role', roleName: '依赖展开测试', description: '验证查看权限自动补齐' }
    });
    assert.equal(createRole.response.status, 201);
    const bind = await admin.request(`/api/admin/roles/${createRole.body.id}/functions`, {
      method: 'PUT',
      body: { functionIds: requestedRoutes.map((routeName) => byRoute.get(routeName).id) }
    });
    assert.equal(bind.response.status, 200);
    requestedRoutes.forEach((routeName) => assert.ok(bind.body.functionIds.includes(byRoute.get(routeName).id)));
    requiredViewRoutes.forEach((routeName) => assert.ok(bind.body.functionIds.includes(byRoute.get(routeName).id)));
    Object.values(roots).forEach((root) => assert.ok(bind.body.functionIds.includes(root.id)));
  });

  await context.test('enforces fine-grained business permissions', async () => {
    const tree = await admin.request('/api/admin/functions/tree');
    const sourceRoot = tree.body.tree.find((item) => item.route === '/admin#sources');
    const sourceView = sourceRoot.children.find((item) => item.route === 'permission:source:view');

    const createRole = await admin.request('/api/admin/roles', {
      method: 'POST',
      body: { roleCode: 'source_reader', roleName: '瞭源只读', description: '只允许查看瞭源' }
    });
    assert.equal(createRole.response.status, 201);
    const roleId = createRole.body.id;

    const bind = await admin.request(`/api/admin/roles/${roleId}/functions`, {
      method: 'PUT',
      body: { functionIds: [sourceView.id] }
    });
    assert.ok(bind.body.functionIds.includes(sourceRoot.id));
    const menu = await admin.request(`/api/admin/menus/${roleId}`, {
      method: 'PUT',
      body: { functionIds: [sourceRoot.id] }
    });
    assert.equal(menu.response.status, 200);

    const createUser = await admin.request('/api/admin/users', {
      method: 'POST',
      body: {
        username: 'source_reader',
        password: 'reader123',
        nickname: '瞭源访客',
        roleId
      }
    });
    assert.equal(createUser.response.status, 201);

    const reader = new SessionClient(fixture.baseUrl);
    assert.equal((await reader.login('source_reader', 'reader123')).response.status, 200);
    const readerUser = await reader.request('/api/user');
    assert.equal(readerUser.body.capabilities.sourceView, true);
    assert.equal(readerUser.body.capabilities.sourceEdit, false);
    assert.equal(readerUser.body.capabilities.collectView, false);

    const readerSources = await reader.request('/api/admin/sources');
    assert.equal(readerSources.response.status, 200);
    assert.equal(Object.prototype.hasOwnProperty.call(readerSources.body.items[0], 'authConfig'), false);
    const readerDetail = await reader.request(`/api/admin/sources/${sourceId}`);
    assert.equal(readerDetail.response.status, 200);
    assert.equal(readerDetail.body.source.authConfig, null);
    assert.equal(readerDetail.body.source.authConfigRestricted, true);
    assert.equal((await reader.request('/api/admin/collections')).response.status, 403);
    assert.equal((await reader.request('/api/admin/sources', {
      method: 'POST',
      body: { code: 'forbidden_source', name: '无权创建' }
    })).response.status, 403);

    assert.equal((await admin.request(`/api/admin/functions/${sourceRoot.id}/status`, {
      method: 'PATCH',
      body: { status: 0 }
    })).response.status, 200);
    assert.equal((await reader.request('/api/user')).body.capabilities.sourceView, false);
    assert.equal((await reader.request('/api/admin/sources')).response.status, 403);
    assert.equal((await admin.request(`/api/admin/functions/${sourceRoot.id}/status`, {
      method: 'PATCH',
      body: { status: 1 }
    })).response.status, 200);
  });

  await context.test('provides safe edit options and protects model status changes', async () => {
    const tree = await admin.request('/api/admin/functions/tree');
    const collectionRoot = tree.body.tree.find((item) => item.route === '/admin#collections');
    const modelRoot = tree.body.tree.find((item) => item.route === '/admin#models');
    const collectView = collectionRoot.children.find((item) => item.route === 'permission:collect:view');
    const collectEdit = collectionRoot.children.find((item) => item.route === 'permission:collect:edit');
    const modelView = modelRoot.children.find((item) => item.route === 'permission:model:view');
    const modelEdit = modelRoot.children.find((item) => item.route === 'permission:model:edit');

    const createRole = await admin.request('/api/admin/roles', {
      method: 'POST',
      body: { roleCode: 'business_editor', roleName: '业务编辑', description: '仅有采集和模型编辑权限' }
    });
    assert.equal(createRole.response.status, 201);
    const roleId = createRole.body.id;
    const bind = await admin.request(`/api/admin/roles/${roleId}/functions`, {
      method: 'PUT',
      body: { functionIds: [collectEdit.id, modelEdit.id] }
    });
    assert.equal(bind.response.status, 200);
    assert.ok(bind.body.functionIds.includes(collectView.id));
    assert.ok(bind.body.functionIds.includes(modelView.id));

    assert.equal((await admin.request('/api/admin/users', {
      method: 'POST',
      body: {
        username: 'business_editor',
        password: 'editor123',
        nickname: '业务编辑',
        roleId
      }
    })).response.status, 201);

    const editor = new SessionClient(fixture.baseUrl);
    assert.equal((await editor.login('business_editor', 'editor123')).response.status, 200);
    const editorUser = await editor.request('/api/user');
    assert.equal(editorUser.body.capabilities.collectEdit, true);
    assert.equal(editorUser.body.capabilities.collectView, true);
    assert.equal(editorUser.body.capabilities.modelEdit, true);
    assert.equal(editorUser.body.capabilities.modelView, true);
    assert.equal(editorUser.body.capabilities.modelOps, false);
    assert.equal(editorUser.body.capabilities.sourceView, false);
    assert.equal(editorUser.body.capabilities.warehouseView, false);

    const sourceOptions = await editor.request('/api/admin/collections/options');
    assert.equal(sourceOptions.response.status, 200);
    assert.ok(sourceOptions.body.items.some((item) => item.id === sourceId));
    assert.deepEqual(Object.keys(sourceOptions.body.items[0]).sort(), ['code', 'id', 'name', 'status']);
    assert.equal((await editor.request('/api/admin/sources')).response.status, 403);

    const datasetOptions = await editor.request('/api/admin/models/options');
    assert.equal(datasetOptions.response.status, 200);
    assert.ok(datasetOptions.body.items.some((item) => item.id === datasetId));
    assert.deepEqual(Object.keys(datasetOptions.body.items[0]).sort(), ['code', 'id', 'name', 'status']);
    assert.equal((await editor.request('/api/admin/warehouse')).response.status, 403);

    const forbiddenCreate = await editor.request('/api/admin/models', {
      method: 'POST',
      body: { code: 'editor_serving', name: '越权上线模型', status: 'serving' }
    });
    assert.equal(forbiddenCreate.response.status, 403);

    const draftCreate = await editor.request('/api/admin/models', {
      method: 'POST',
      body: {
        code: 'editor_draft',
        name: '编辑员草稿模型',
        sourceDatasetId: datasetId,
        status: 'draft'
      }
    });
    assert.equal(draftCreate.response.status, 201);
    const editorModelId = draftCreate.body.model.id;
    assert.equal((await editor.request(`/api/admin/models/${editorModelId}`, {
      method: 'PATCH',
      body: { name: '编辑员草稿模型（更新）' }
    })).response.status, 200);
    assert.equal((await editor.request(`/api/admin/models/${editorModelId}`, {
      method: 'PATCH',
      body: { status: 'ready' }
    })).response.status, 403);
    assert.equal((await editor.request(`/api/admin/models/${editorModelId}`, { method: 'DELETE' })).response.status, 200);
  });

  await context.test('deletes dependent records in a safe order', async () => {
    assert.equal((await admin.request(`/api/admin/models/${modelId}`, { method: 'DELETE' })).response.status, 200);
    assert.equal((await admin.request(`/api/admin/warehouse/${datasetId}`, { method: 'DELETE' })).response.status, 200);
    assert.equal((await admin.request(`/api/admin/collections/${collectionId}`, { method: 'DELETE' })).response.status, 200);
    assert.equal(
      fixture.database.db.prepare('SELECT COUNT(*) AS count FROM biz_collection_history WHERE collection_id = ?').get(collectionId).count,
      0
    );
    assert.equal((await admin.request(`/api/admin/sources/${sourceId}`, { method: 'DELETE' })).response.status, 200);
    assert.equal((await admin.request(`/api/admin/sources/${sourceId}`)).response.status, 404);
  });
});

test('business migration is idempotent and does not restore deleted samples', () => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'observatory-migration-'));
  const dbPath = path.join(tempDirectory, 'permissions.db');
  let application;
  try {
    application = createApp({ dbPath, sessionSecret: 'migration-test-secret' });
    const db = application.database.db;
    assert.equal(db.prepare("SELECT value FROM app_meta WHERE key = 'business_modules_version'").get().value, '1');
    db.prepare("DELETE FROM biz_source WHERE code = 'log_stream'").run();
    db.prepare(`
      INSERT INTO biz_source (code, name, type, auth_type, auth_config, status)
      VALUES ('custom_source', '用户自建瞭源', 'file', 'none', '{}', 'active')
    `).run();
    const userCount = db.prepare('SELECT COUNT(*) AS count FROM sys_user').get().count;
    application.database.close();

    application = createApp({ dbPath, sessionSecret: 'migration-test-secret' });
    const reopened = application.database.db;
    assert.equal(reopened.prepare("SELECT COUNT(*) AS count FROM biz_source WHERE code = 'log_stream'").get().count, 0);
    assert.equal(reopened.prepare("SELECT COUNT(*) AS count FROM biz_source WHERE code = 'custom_source'").get().count, 1);
    assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM sys_user').get().count, userCount);
  } finally {
    application?.database.close();
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test('business migration upgrades a legacy permission database without data loss', () => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'observatory-legacy-'));
  const dbPath = path.join(tempDirectory, 'permissions.db');
  let application;
  try {
    application = createApp({ dbPath, sessionSecret: 'legacy-migration-secret' });
    const legacy = application.database.db;
    legacy.prepare(`
      INSERT INTO sys_role (role_code, role_name, description, status, is_default)
      VALUES ('legacy_ops', '原有运营角色', '迁移时必须保留', 1, 0)
    `).run();
    legacy.prepare("DELETE FROM app_meta WHERE key = 'business_modules_version'").run();
    legacy.prepare(`
      DELETE FROM sys_function
      WHERE route IN ('/admin#sources', '/admin#collections', '/admin#warehouse', '/admin#models')
    `).run();
    legacy.exec(`
      DROP TABLE biz_model;
      DROP TABLE biz_warehouse_dataset;
      DROP TABLE biz_collection_history;
      DROP TABLE biz_collection;
      DROP TABLE biz_source;
    `);
    application.database.close();

    application = createApp({ dbPath, sessionSecret: 'legacy-migration-secret' });
    const migrated = application.database.db;
    assert.equal(migrated.prepare("SELECT COUNT(*) AS count FROM sys_role WHERE role_code = 'legacy_ops'").get().count, 1);
    assert.equal(migrated.prepare("SELECT COUNT(*) AS count FROM sys_function WHERE route = '/admin#sources'").get().count, 1);
    assert.equal(migrated.prepare("SELECT COUNT(*) AS count FROM sys_function WHERE route = 'permission:model:ops'").get().count, 1);
    assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM biz_source').get().count, 3);
    assert.equal(migrated.prepare("SELECT value FROM app_meta WHERE key = 'business_modules_version'").get().value, '1');
  } finally {
    application?.database.close();
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});
