// 编排步骤检查点：记录输入摘要、产物路径与摘要、执行器与成本，用于断点恢复与 stale 检测。
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_ARTIFACTS = 50;

export function normalizeArtifactPath(value) {
  const raw = String(value || '').trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.split('/').includes('..')) return '';
  return raw;
}

export function producedPaths(step, extra = []) {
  const declared = [
    ...(Array.isArray(step?.produces) ? step.produces : []),
    ...(step?.acceptance?.kind === 'artifacts' && Array.isArray(step.acceptance.files) ? step.acceptance.files : []),
    ...(Array.isArray(extra) ? extra : [])
  ].map(normalizeArtifactPath).filter(Boolean);
  return [...new Set(declared)].slice(0, MAX_ARTIFACTS);
}

export function inputDigestOf(step) {
  return createHash('sha256').update(JSON.stringify({
    role: step?.role || '',
    prompt: step?.prompt || '',
    need: step?.need || {},
    produces: producedPaths(step)
  })).digest('hex').slice(0, 16);
}

// 只比大小与 mtime：产物通常几 MB，读全文会把恢复变成一次全量 IO。
export async function artifactDigest(file) {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return null;
    return `${stat.size}:${Math.round(stat.mtimeMs)}`;
  } catch {
    return null;
  }
}

export async function artifactDigests(root, paths) {
  if (!root) return [];
  const rows = [];
  for (const relative of producedPaths({ produces: paths })) {
    rows.push({ path: relative, digest: await artifactDigest(path.join(root, relative)) });
  }
  return rows;
}

// 上游产物的 digest 变了或文件没了，就算 producer 变化；下游按 dependsOn 传递。
export async function staleArtifacts(steps = [], root = '') {
  const changed = [];
  if (!root) return { changed: [], affected: [] };
  for (const step of steps) {
    const saved = Array.isArray(step.checkpoint?.artifacts) ? step.checkpoint.artifacts : [];
    if (!saved.length) continue;
    for (const artifact of saved) {
      if (!artifact?.path) continue;
      if (await artifactDigest(path.join(root, artifact.path)) !== artifact.digest) { changed.push(step); break; }
    }
  }
  const affected = new Set();
  const queue = changed.map(step => step.index);
  while (queue.length) {
    const index = queue.pop();
    if (affected.has(index)) continue;
    affected.add(index);
    for (const step of steps) {
      if (!affected.has(step.index) && Array.isArray(step.dependsOn) && step.dependsOn.includes(index)) queue.push(step.index);
    }
  }
  return { changed: changed.map(step => ({ index: step.index, role: step.role })), affected: [...affected].sort((left, right) => left - right) };
}

// 恢复时只重跑中断/失败/被阻塞的步骤，done/skipped 保持已完成。
export function resetForResume(steps = []) {
  const reset = [];
  for (const step of steps) {
    if (['running', 'failed', 'blocked'].includes(step.status)) { step.status = 'pending'; reset.push(step.index); }
  }
  return reset;
}

// 产物依赖：produces 声明产物，consumes 声明输入；匹配到生产者就自动补 dependsOn。
export function applyArtifactDependencies(steps = []) {
  const producers = new Map();
  for (const step of steps) for (const artifact of producedPaths(step)) if (!producers.has(artifact)) producers.set(artifact, step.index);
  for (const step of steps) {
    const consumes = (Array.isArray(step.consumes) ? step.consumes : []).map(normalizeArtifactPath).filter(Boolean);
    for (const artifact of consumes) {
      const producer = producers.get(artifact);
      if (producer === undefined || producer === step.index) continue;
      step.dependsOn = [...new Set([...(Array.isArray(step.dependsOn) ? step.dependsOn : []), producer])];
    }
  }
  return steps;
}
