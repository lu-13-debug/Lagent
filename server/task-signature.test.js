import test from 'node:test';
import assert from 'node:assert/strict';
import { taskSignature, signatureSimilarity, sanitizeSignature } from './work/task-signature.js';

test('任务指纹：字段完整、同义动词归一、纯本地不依赖项目路径', () => {
  const a = taskSignature('修复登录接口 bug 并补测试', { projectId: 'p1', templateId: 'fix-template' });
  const b = taskSignature('修 bug：登录接口测试失败', { projectId: 'p1', templateId: 'fix-template' });
  assert.equal(a.category, 'bugfix');
  assert.ok(a.verbs.includes('fix'));
  assert.ok(b.verbs.includes('fix'));
  assert.ok(Array.isArray(a.scopes));
  assert.equal(a.projectId, 'p1');
  assert.equal(a.templateId, 'fix-template');
  assert.ok(signatureSimilarity(a, b) >= 0.6, '同类修复任务指纹应接近');

  const otherProject = taskSignature('修复登录接口 bug 并补测试', { projectId: 'p2' });
  assert.notDeepEqual(a, otherProject, '不同项目可区分');
  assert.equal(otherProject.projectId, 'p2');

  const docs = taskSignature('撰写发布说明文档', { projectId: 'p1' });
  assert.equal(docs.category, 'docs');
  assert.ok(signatureSimilarity(a, docs) < signatureSimilarity(a, b), '不同任务应更远');
  // 不存在的远程项目路径只作为 projectId 记录，不访问文件系统。
  const remote = taskSignature('修复远程项目 bug', { projectId: 'remote-project-id' });
  assert.equal(remote.projectId, 'remote-project-id');
});

test('任务指纹：敏感值不进入签名且 sanitize 幂等', () => {
  const signature = taskSignature('修复 bug，使用 token sk_live_SECRET_123456 和 key sk_live_SECRET', { projectId: 'p1' });
  const serialized = JSON.stringify(signature);
  assert.equal(serialized.includes('sk_live_SECRET'), false);
  assert.equal(serialized.includes('sk_live_SECRET_123456'), false);
  assert.deepEqual(sanitizeSignature(signature), signature);
});
