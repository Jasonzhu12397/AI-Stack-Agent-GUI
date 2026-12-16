import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchDifyHubCatalog,
  fetchDifyHubTemplateYaml,
  isValidDifyRepoPath,
  parseDifyDslToWorkflow,
  exportWorkflowToDifyDsl,
} from './difyWorkflowHub';
import {
  UserAuthService,
  normalizeEmail,
  normalizePhone,
  hashPassword,
  verifyPassword,
} from './userAuth';
import { Principal } from '../contracts/types';

const TEST_PRINCIPAL: Principal = {
  actor_id: 'usr_app_dev',
  actor_name: 'Alex Chen',
  actor_type: 'USER',
  role: 'APP_DEVELOPER',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme Enterprise Global',
  active_project_id: 'proj_infra_ops',
  grants: ['WORKFLOW_DRAFT', 'RUN_EXECUTE'],
  project_ids: ['proj_infra_ops'],
  auth_context: {
    authenticated_at: '2026-11-30T00:00:00.000Z',
    auth_method: 'LOCAL_DEV_IDENTITY',
    ip_address: '127.0.0.1',
    session_id: 'sess_test',
  },
};

test('DifyWorkflowHub: path safety, catalog, Dify DSL YAML parsing (skipping custom-note) & roundtrip export', async () => {
  assert.equal(isValidDifyRepoPath('data-analysis/smart-chart-generator-cn/workflow.yml'), true);
  assert.equal(isValidDifyRepoPath('../etc/passwd'), false);
  assert.equal(isValidDifyRepoPath('/absolute/path.yml'), false);

  const catalog = await fetchDifyHubCatalog({ liveSync: false });
  assert.ok(catalog.templates.length >= 11);

  const sampleDsl = `
app:
  name: 智能图表生成测试流
  description: DifyHub DSL parse test
  mode: workflow
kind: app
version: 0.4.0
workflow:
  graph:
    nodes:
      - id: n_start
        position: { x: 100, y: 100 }
        data:
          type: start
          title: 上传表格
          variables:
            - variable: file_input
              type: string
      - id: n_note
        position: { x: 100, y: 300 }
        data:
          type: custom-note
          title: 注释便签
      - id: n_extract
        position: { x: 350, y: 100 }
        data:
          type: document-extractor
          title: 抽取 CSV 数据
      - id: n_llm
        position: { x: 600, y: 100 }
        data:
          type: llm
          title: DeepSeek 图表生成
          model:
            provider: deepseek
            name: deepseek-chat
      - id: n_end
        position: { x: 850, y: 100 }
        data:
          type: end
          title: 返回图表
    edges:
      - id: e1
        source: n_start
        target: n_extract
      - id: e2
        source: n_extract
        target: n_llm
      - id: e3
        source: n_llm
        target: n_end
`;

  const parsed = parseDifyDslToWorkflow(sampleDsl, TEST_PRINCIPAL, {
    sourcePath: 'data-analysis/smart-chart-generator-cn/workflow.yml',
  });
  assert.equal(parsed.validation.is_valid, true);
  assert.equal(parsed.workflow.current_draft.nodes.length, 4); // custom-note excluded
  assert.equal(parsed.workflow.current_draft.edges.length, 3);
  assert.equal(parsed.metadata.original_node_types.n_extract, 'document-extractor');

  const exportedYaml = exportWorkflowToDifyDsl(parsed.workflow);
  assert.ok(exportedYaml.includes('kind: app'));
  assert.ok(exportedYaml.includes('document-extractor'));

  // Offline mirror fallback works even if network fetch fails
  const failingFetch = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;
  const fallback = await fetchDifyHubTemplateYaml('data-analysis/text-to-sql-cn/workflow.yml', {
    fetchImpl: failingFetch,
  });
  assert.equal(fallback.source, 'offline_mirror');
  assert.ok(fallback.yamlText.includes('kind: app'));
});

test('UserAuthService: normalizes phone & email, hashes passwords with scrypt, supports OTP & Bearer sessions', async () => {
  assert.equal(normalizeEmail('  User.Name@Example.COM '), 'user.name@example.com');
  assert.equal(normalizeEmail('invalid-email'), null);
  assert.equal(normalizePhone('138-0013-8000'), '+8613800138000');
  assert.equal(normalizePhone('+14155552671'), '+14155552671');
  assert.equal(normalizePhone('123'), null);

  const hash = hashPassword('Passw0rd123');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(verifyPassword('Passw0rd123', hash), true);
  assert.equal(verifyPassword('WrongPass123', hash), false);

  const auth = new UserAuthService();

  // Weak password rejected
  const weakReg = auth.registerWithPassword({ phone: '13800138000', password: 'short' });
  assert.equal(weakReg.ok, false);

  // Phone registration succeeds
  const phoneReg = auth.registerWithPassword({
    phone: '13800138000',
    name: '张工程师',
    password: 'StrongPass123',
  });
  assert.equal(phoneReg.ok, true);
  if (!phoneReg.ok) throw new Error('expected phoneReg ok');
  assert.equal(phoneReg.user.phone, '+8613800138000');
  assert.equal('password_hash' in phoneReg.user, false);

  // Duplicate phone rejected
  const dupPhone = auth.registerWithPassword({
    phone: '+86 13800138000',
    password: 'StrongPass123',
  });
  assert.equal(dupPhone.ok, false);
  if (!dupPhone.ok) assert.equal(dupPhone.status, 409);

  // Email registration succeeds
  const emailReg = auth.registerWithPassword({
    email: 'jason.test@example.com',
    password: 'EmailPass999',
  });
  assert.equal(emailReg.ok, true);
  if (!emailReg.ok) throw new Error('expected emailReg ok');
  assert.equal(emailReg.user.email, 'jason.test@example.com');

  // Verify Bearer token
  const verified = auth.verifyBearerToken(emailReg.token);
  assert.ok(verified);
  assert.equal(verified?.principal.actor_id, emailReg.user.id);

  // Login with phone password
  const loginOk = auth.loginWithPassword({ identifier: '13800138000', password: 'StrongPass123' });
  assert.equal(loginOk.ok, true);

  // Production hides OTP preview_code; dev preview returns it
  const prodOtp = await auth.sendOtp('newuser@example.com', { env: { NODE_ENV: 'production' } });
  assert.equal(prodOtp.ok, true);
  if (prodOtp.ok) assert.equal(prodOtp.preview_code, undefined);

  const devOtp = await auth.sendOtp('13900139000', { env: { NODE_ENV: 'development' } });
  assert.equal(devOtp.ok, true);
  if (!devOtp.ok || !devOtp.preview_code) throw new Error('expected dev preview_code');

  const otpLogin = auth.loginOrRegisterWithOtp({
    identifier: '13900139000',
    code: devOtp.preview_code,
    name: '手机号验证码新用户',
  });
  assert.equal(otpLogin.ok, true);
  if (!otpLogin.ok) throw new Error('expected otpLogin ok');
  assert.equal(otpLogin.is_new_user, true);
  assert.equal(otpLogin.user.phone_verified, true);

  // Revoking account immediately invalidates Bearer session
  auth.revokeAccount(otpLogin.user.id);
  assert.equal(auth.verifyBearerToken(otpLogin.token), null);

  // Built-in demo/demo1234 admin login works out of the box
  const demoLogin = auth.loginWithPassword({ identifier: 'demo', password: 'demo1234' });
  assert.equal(demoLogin.ok, true);
  if (!demoLogin.ok) throw new Error('expected demoLogin ok');
  assert.equal(demoLogin.user.name, 'demo');
  assert.equal(demoLogin.user.role, 'PLATFORM_ADMIN');
  assert.equal(auth.verifyBearerToken(demoLogin.token)?.principal.actor_id, 'usr_demo_admin');

  const demoWrongPw = auth.loginWithPassword({ identifier: 'demo', password: 'wrong' });
  assert.equal(demoWrongPw.ok, false);
});
