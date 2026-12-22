// 移动离线队列 HTTP 路由（挂在 /api/mobile/offline*，复用设备令牌认证；默认关闭，写/同步 403）。
export function registerMobileOfflineRoutes(app, { gateway, ownerId, offline } = {}) {
  if (!gateway || !offline) throw new TypeError('移动离线路由需要 gateway 与 offline 服务');
  const auth = req => {
    if (req.mobileAuthenticated === true && req.mobileDevice) {
      if (req.mobileDevice.ownerId !== ownerId) {
        throw Object.assign(new Error('设备认证失败，请重新配对'), { status: 401, code: 'MOBILE_AUTH_INVALID' });
      }
      return req.mobileDevice;
    }
    return gateway.authenticateRequest(req, { ownerId });
  };
  const handle = fn => (req, res) => {
    try { fn(req, res); }
    catch (error) { res.status(error?.status || 500).json({ error: error?.message || '离线队列处理失败', code: error?.code || 'MOBILE_OFFLINE_ERROR' }); }
  };
  app.get('/api/mobile/offline', handle((req, res) => {
    const device = auth(req);
    res.json(offline.status(device.ownerId));
  }));
  app.get('/api/mobile/offline/queue', handle((req, res) => {
    const device = auth(req);
    res.json(offline.list(device.ownerId, { status: req.query?.status || 'pending', limit: Number(req.query?.limit) || 100 }));
  }));
  app.post('/api/mobile/offline/queue', handle((req, res) => {
    const device = auth(req);
    res.status(201).json(offline.enqueue(device.ownerId, { ...(req.body || {}), deviceId: device.id }));
  }));
  app.post('/api/mobile/offline/sync', handle((req, res) => {
    const device = auth(req);
    res.json(offline.sync(device.ownerId, { items: req.body?.items, deviceId: device.id }));
  }));
  app.post('/api/mobile/offline/apply', handle((req, res) => {
    const device = auth(req);
    res.json(offline.apply(device.ownerId, req.body || {}));
  }));
}
