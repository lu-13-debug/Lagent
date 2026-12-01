// 项目文件读取：本机项目直接用文件服务；远程项目的文件在那台电脑上，交给绑定节点只读回传。
export function createProjectFileAccess({ getProject, localFiles, nodeHub }) {
  const liveNode = project => {
    const hub = typeof nodeHub === 'function' ? nodeHub() : nodeHub;
    const node = typeof hub?.listNodes === 'function' ? hub.listNodes().find(item => item?.nodeId === project.nodeId) : null;
    if (!node) throw Object.assign(new Error('那台电脑上的节点不在线，请先在那台电脑上打开 Lagent'), { status: 503, code: 'NODE_OFFLINE' });
    return { hub, node };
  };
  // 只转发相对路径，越界与敏感文件仍由节点按项目根目录校验。
  const request = (project, payload) => {
    const { hub, node } = liveNode(project);
    return hub.requestFile(node.nodeId, { ...payload, workspace: project.path });
  };
  return {
    list(id, path = '') {
      const project = getProject(id);
      return project?.remote ? request(project, { op: 'list', path }) : localFiles.list(id, path);
    },
    search(id, query = '') {
      const project = getProject(id);
      return project?.remote ? request(project, { op: 'search', query }) : localFiles.search(id, query);
    },
    preview(id, file) {
      const project = getProject(id);
      return project?.remote ? request(project, { op: 'preview', path: file }) : localFiles.preview(id, file);
    }
  };
}
